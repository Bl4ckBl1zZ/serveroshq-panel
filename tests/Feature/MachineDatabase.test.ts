/** tests/Feature/MachineDatabaseTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DatabaseConsole } from '@/server/support/Databases/DatabaseConsole';
import { FixEvidence } from '@/server/support/Fixes/FixEvidence';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withHeaders } from '@tests/harness';

type Bag = Record<string, unknown>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const escapeshellarg = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

async function databaseMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const filter = (details: Bag): Bag => Object.fromEntries(Object.entries(details).filter(([, v]) => v !== null));
    const container = (key: string, name: string, image: string, backup: string | null, managed = true) => ({
        key, name, kind: 'database', manager: 'compose', status: 'running', ports: [],
        confidence: 90, origin: 'created', details: filter({ managed: managed ? 'true' : null, image, backup }),
    });
    const host = (key: string, name: string, backup: string | null, managed = true) => ({
        key, name, kind: 'database', manager: 'systemd', status: 'running', ports: [],
        confidence: 95, origin: 'discovered', details: filter({ managed: managed ? 'true' : null, backup }),
    });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            container('docker:aaa111aaa111', 'shop-db-1', 'postgres:17-alpine', 'pg_dumpall'),
            container('docker:bbb222bbb222', 'blog-db-1', 'mariadb:11', 'mysqldump'),
            // Older daemons marked tools named after a database as one.
            container('docker:ccc333ccc333', 'shop-rest-1', 'postgrest/postgrest:v12', 'pg_dumpall'),
            container('docker:ddd444ddd444', 'cache-1', 'redis:7-alpine', null),
            container('docker:eee555eee555', 'old-db-1', 'postgres:16', 'pg_dumpall', false),
            // Databases the machine runs itself, from the distribution.
            host('systemd:postgresql@16-main.service', 'postgresql', 'pg_dumpall'),
            host('systemd:mariadb.service', 'mariadb', 'mysqldump'),
            host('systemd:redis-server.service', 'redis', 'redis rdb'),
            host('systemd:postgresql@15-main.service', 'postgresql', 'pg_dumpall', false),
        ] },
    }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/services/`];
}

function lastDatabaseJob(): Bag {
    const requests = Http.recorded().map(([r]) => r).filter((r) => r.url().endsWith('/commands'));

    return (JSON.parse(requests[requests.length - 1].body()) as { command: { job: Bag } }).command.job;
}

async function unlockDatabases(user: User, workspace: Workspace): Promise<void> {
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);

    (await actingAs(user).postJson(`${workspace.url()}/console/unlock`, { code: '123456' })).assertOk();
}

const specOf = (job: DaemonJob): Bag => (job.command as { job: Bag }).job;
const nonceOf = (job: DaemonJob): string => /^echo '([0-9a-f]{32}) result'$/m.exec(String(specOf(job).command))![1];

/**
 * What the job's command prints, base64 like the command does, sealed as the panel keeps it.
 * `output` is what the client wrote, line by line (or exactly, as text or raw bytes); `counts`
 * stands in for the whole output's size when it was cut.
 */
async function answerDatabaseJob(job: DaemonJob, output: string[] | string | Buffer, code = 0, error = '', database = 'shop', counts: [number, number] | null = null): Promise<void> {
    const sent = specOf(job);
    const nonce = (sent.type ?? null) !== 'database_query' ? nonceOf(job) : String(sent.nonce);
    const bytes = Buffer.isBuffer(output)
        ? output
        : Buffer.from(typeof output === 'string' ? output : output.length === 0 ? '' : output.join('\n') + '\n', 'utf8');
    const encode = (b: Buffer): string[] => {
        if (b.length === 0) return [''];
        const text = b.toString('base64').replace(/=+$/, '');
        const chunks: string[] = [];
        for (let i = 0; i < text.length; i += 3000) chunks.push(text.slice(i, i + 3000));
        return [...chunks, ''];
    };
    const [size, lines] = counts ?? [bytes.length, bytes.toString('latin1').split('\n').length - 1];
    await job.forceFill({
        state: 'succeeded',
        finished_at: now(),
        log: [DatabaseConsole.seal([
            `${nonce} database ${database}`,
            `${nonce} result`,
            ...encode(bytes),
            `${nonce} error`,
            ...encode(Buffer.from(error, 'utf8')),
            `${nonce} end ${code} ${size} ${lines}`,
        ])],
    }).save();
}

const jobId = async (response: Promise<{ json(key?: string): unknown }>): Promise<string> => String((await response).json('jobId'));

test('the Database tab is offered for database containers ServerOS manages, and nothing else', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    const tab = (key: string) => actingAs(owner).get(url + key);

    (await tab('docker:aaa111aaa111')).assertInertia((page) => page.where('database', { engine: 'postgres' }).etc());
    (await tab('docker:bbb222bbb222')).assertInertia((page) => page.where('database', { engine: 'mysql' }).etc());
    for (const key of ['docker:ccc333ccc333', 'docker:ddd444ddd444', 'docker:eee555eee555']) {
        (await tab(key)).assertInertia((page) => page.where('database', null).etc());
    }

    (await actingAs(owner).postJson(`${url}docker:ddd444ddd444/database`, { action: 'tables' })).assertStatus(409);
    (await actingAs(owner).postJson(`${url}docker:eee555eee555/database`, { action: 'tables' }))
        .assertStatus(409).assertJson({ error: 'Adopt this service first so ServerOS can control it.' });
});

test('opening a database needs machine access, two-factor and an unlock', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    const ask = (user: User) => actingAs(user).postJson(`${url}docker:aaa111aaa111/database`, { action: 'tables' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    (await ask(viewer)).assertForbidden();

    (await ask(owner)).assertForbidden().assertJson({ code: 'two_factor_required' });
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    (await ask(owner)).assertStatus(423).assertJson({ code: 'console_locked' });

    await unlockDatabases(owner, workspace);
    (await ask(owner)).assertAccepted().assertJsonStructure(['jobId']);
    expect(await DaemonJob.query().where('kind', 'database_query').count()).toBe(1);
});

test('a query runs read-only in the container unless changes are allowed, and goes in the activity with its SQL', async () => {
    const [workspace, machine, url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const sql = "SELECT * FROM users WHERE name = 'o''brien'; -- $(rm -rf /)";

    (await actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'query', database: 'shop', query: sql })).assertAccepted();

    const job = lastDatabaseJob();
    const command = String(job.command);
    expect(job.type).toBe('service_exec');
    expect(job.service).toBe('docker:aaa111aaa111');
    expect(job).not.toHaveProperty('env');
    // The query and the name go in as quoted words, never through the shell.
    expect(command).toContain(escapeshellarg(sql));
    expect(command).toContain("D='shop'");
    expect(command).toContain('default_transaction_read_only=on');
    // Stopped by the database, then the client, before the daemon gives up.
    expect(command).toContain('statement_timeout=50s');
    expect(command).toContain('timeout 55');
    // What it prints comes back as base64, safe to read line by line.
    expect(command).toContain("| base64 | tr -d '=\\n' | fold -w 3000");

    const record = await DaemonJob.query().sole();
    expect(record.kind).toBe('database_query');
    expect(record.service).toBe('docker:aaa111aaa111');

    const queries = () => Activity.query().where('action', 'console.command');
    const activity = await queries().sole();
    expect(activity.action).toBe('console.command');
    expect(activity.meta).toEqual({ command: sql, database: 'shop', write: false });
    expect(Object.keys(activity.meta as Bag)).toEqual(['command', 'database', 'write']);
    expect(await ActivityLine.sentence(activity)).toContain('ran a query in shop-db-1 (read-only mode)');

    (await actingAs(owner).postJson(`${url}docker:bbb222bbb222/database`, { action: 'query', query: 'DELETE FROM posts', write: true })).assertAccepted();
    const mysql = String(lastDatabaseJob().command);
    expect(mysql).not.toContain('READ ONLY');
    // The client's own commands (system, \!) are off, and the server stops a slow statement.
    expect(mysql).toContain('--binary-mode');
    expect(mysql).toContain('max_statement_time=50');
    expect(mysql).toContain('max_execution_time=50000');
    expect(await ActivityLine.sentence((await queries().latest('id').first())!)).toContain('ran a query that can change data in blog-db-1');

    // Looking at the list of tables isn't worth an entry.
    (await actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'tables' })).assertAccepted();
    expect(await queries().count()).toBe(2);

    // Nor do database jobs crowd the machine's own job list.
    (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}`)).assertInertia((page) => page.has('jobs', 0).etc());
});

test('the rows go to the person who ran the query, once', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);

    const id = await jobId(actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'query', query: 'SELECT * FROM users' }));
    const poll = (user: User) => actingAs(user).getJson(`${url}docker:aaa111aaa111/database/${id}`);

    (await poll(owner)).assertOk().assertJson({ state: 'queued', result: null });

    await answerDatabaseJob(await DaemonJob.query().findOrFail(id), ['id,name,bio', '1,"Lee, Ann","said ""hi""', 'twice"', '2,Bo,NULL']);

    const other = await UserFactory.new().create();
    await workspace.members().attach(other.id, { role: WorkspaceRole.Admin });
    (await poll(other)).assertNotFound();

    (await poll(owner)).assertOk().assertJson({ state: 'succeeded', error: null, result: {
        database: 'shop',
        columns: ['id', 'name', 'bio'],
        rows: [['1', 'Lee, Ann', 'said "hi"\ntwice'], ['2', 'Bo', null]],
        truncated: false,
        changed: null,
        error: null,
    } });

    expect((await DaemonJob.query().findOrFail(id)).log).toEqual([]);
    (await poll(owner)).assertJson({ result: null, error: { message: 'The database’s answer couldn’t be read.' } });
});

test('the result says how many rows changed, what went wrong, and when it was cut short', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const run = async (service: string, output: string[], code = 0, error = ''): Promise<Bag> => {
        const id = await jobId(actingAs(owner).postJson(`${url}${service}/database`, { action: 'query', query: 'UPDATE t SET a = 1', write: true }));
        const job = await DaemonJob.query().findOrFail(id);
        const nonce = nonceOf(job);
        await answerDatabaseJob(job, output.map((line) => line.replace('NONCE', nonce)), code, error);

        return (await actingAs(owner).getJson(`${url}${service}/database/${id}`)).json('result') as Bag;
    };

    // Postgres: psql echoes the count after the query.
    expect(await run('docker:aaa111aaa111', ['NONCE 3'])).toMatchObject({ columns: [], rows: [], changed: 3 });

    // MySQL: tab-separated with escapes, then the count as a result of its own.
    expect(await run('docker:bbb222bbb222', ['id\tnote', '1\ta\\tb\\nc\\\\d', '2\tNULL', 'NONCE', 'NONCE -1']))
        .toMatchObject({ columns: ['id', 'note'], rows: [['1', 'a\tb\nc\\d'], ['2', null]], changed: null });
    expect(await run('docker:bbb222bbb222', ['NONCE', 'NONCE 0'])).toMatchObject({ columns: [], changed: 0 });

    expect(await run('docker:aaa111aaa111', [], 1, 'ERROR:  cannot execute UPDATE in a read-only transaction'))
        .toMatchObject({ error: 'ERROR:  cannot execute UPDATE in a read-only transaction', changed: null });

    const many = ['n', ...Array.from({ length: 399 }, (_, i) => String(i + 1))];
    const id = await jobId(actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'query', query: 'SELECT n FROM big' }));
    await answerDatabaseJob(await DaemonJob.query().findOrFail(id), many, 0, '', 'shop', [900000, 5000]);

    const result = (await actingAs(owner).getJson(`${url}docker:aaa111aaa111/database/${id}`)).json('result') as { truncated: boolean; rows: unknown[] };
    expect(result.truncated).toBe(true);
    expect(result.rows).toHaveLength(DatabaseConsole.MAX_ROWS);
});

test('a database name or query the panel won’t send is turned away', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const ask = (data: Bag) => actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, data);

    (await ask({ action: 'drop' })).assertJsonValidationErrors('action');
    (await ask({ action: 'query' })).assertJsonValidationErrors('query');
    (await ask({ action: 'tables', database: 'shop\nrm -rf /' })).assertJsonValidationErrors('database');
    (await ask({ action: 'query', query: 'x'.repeat(DatabaseConsole.MAX_QUERY + 1) })).assertJsonValidationErrors('query');
    // psql runs a query that starts with \ as its own command, and \! is a shell.
    (await ask({ action: 'query', query: '  \\! id' })).assertJsonValidationErrors({ query: 'Backslash commands' });
    // A connection string would send the container's password elsewhere.
    (await ask({ action: 'tables', database: 'host=elsewhere user=x' })).assertJsonValidationErrors('database');
    (await ask({ action: 'tables', database: 'postgresql://elsewhere/db' })).assertJsonValidationErrors('database');

    expect(await DaemonJob.query().count()).toBe(0);
});

test('results that aren’t plain text still read: cut mid-character, other alphabets, binary columns and token-like values', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const run = async (service: string, output: string | Buffer, counts: [number, number] | null = null): Promise<Bag> => {
        const id = await jobId(actingAs(owner).postJson(`${url}${service}/database`, { action: 'query', query: 'SELECT * FROM t' }));
        await answerDatabaseJob(await DaemonJob.query().findOrFail(id), output, 0, '', 'shop', counts);

        return (await actingAs(owner).getJson(`${url}${service}/database/${id}`)).assertOk().json('result') as Bag;
    };

    // Cut off inside a three-byte character: the partial last line is dropped, not the reply.
    const full = Buffer.from('name\nZoë\n日本語\n東京', 'utf8');
    const cut = full.subarray(0, full.length - 2);
    expect(await run('docker:aaa111aaa111', cut, [900000, 3]))
        .toMatchObject({ columns: ['name'], rows: [['Zoë']], truncated: true });
    // MySQL keeps one row per line, so every whole line before the cut stays.
    expect(await run('docker:bbb222bbb222', cut, [900000, 3]))
        .toMatchObject({ columns: ['name'], rows: [['Zoë'], ['日本語']], truncated: true });

    // MySQL --batch prints a BINARY(4) id as its raw bytes (with \0 escaped).
    expect(await run('docker:bbb222bbb222', Buffer.from('id\tname\n\\0\x01\xff\xfe\tAnn\nAB\\0\\0\tBo\n', 'latin1')))
        .toMatchObject({ columns: ['id', 'name'], rows: [['0x0001FFFE', 'Ann'], ['0x41420000', 'Bo']] });

    // The daemon scrubs `token=…` from what it reads; the rows are base64 by then, so nothing is lost.
    expect(await run('docker:aaa111aaa111', 'a,b,c\n1,token=abc,foo\n'))
        .toMatchObject({ columns: ['a', 'b', 'c'], rows: [['1', 'token=abc', 'foo']] });
});

test('an answer that was changed on the way, or a query that ran too long, says so', async () => {
    const [workspace, , url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const ask = () => jobId(actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'query', query: 'SELECT 1' }));

    let id = await ask();
    await answerDatabaseJob(await DaemonJob.query().findOrFail(id), [], 124);
    expect((await actingAs(owner).getJson(`${url}docker:aaa111aaa111/database/${id}`)).json('result.error'))
        .toBe('The query ran for over 50 seconds, so it was stopped.');

    id = await ask();
    const job = await DaemonJob.query().findOrFail(id);
    const nonce = nonceOf(job);
    await job.forceFill({ state: 'succeeded', finished_at: now(), log: [
        `${nonce} database shop`, `${nonce} result`, 'YSxi[redacted]', `${nonce} error`, '', `${nonce} end 0 9 2`,
    ] }).save();
    (await actingAs(owner).getJson(`${url}docker:aaa111aaa111/database/${id}`))
        .assertJson({ result: null, error: { message: 'The database’s answer couldn’t be read.' } });
});

test('what the machine sends back is encrypted as it arrives, and kept out of Fixes', async () => {
    const [workspace, machine, url] = await databaseMachine();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const id = await jobId(actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'query', query: 'SELECT email FROM users' }));

    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'job_update', payload: {
        job_id: id, state: 'failed', log: ["$ psql -c 'SELECT email FROM users'", 'ann@example.com'],
        error: { message: 'the command was still running after 60s' },
    } }] })).assertOk();

    const log = (await DaemonJob.query().findOrFail(id)).log as string[];
    expect(log).toHaveLength(1);
    expect(log[0].startsWith('sealed:')).toBe(true);
    expect(log.join('\n')).not.toContain('ann@example.com');
    expect(log.join('\n')).not.toContain('SELECT email');

    expect((await FixEvidence.gather(machine, null)).jobs).toEqual([]);
});

test('a database the machine runs itself gets the Database tab, and its query goes to the daemon on its own', async () => {
    const [workspace, machine, url] = await databaseMachine();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.39' }).save();
    const owner = await ownerOf(workspace);
    const tab = (key: string) => actingAs(owner).get(url + key);

    (await tab('systemd:postgresql@16-main.service')).assertInertia((page) => page.where('database', { engine: 'postgres' }).etc());
    (await tab('systemd:mariadb.service')).assertInertia((page) => page.where('database', { engine: 'mysql' }).etc());
    for (const key of ['systemd:redis-server.service', 'systemd:postgresql@15-main.service']) {
        (await tab(key)).assertInertia((page) => page.where('database', null).etc());
    }

    await unlockDatabases(owner, workspace);
    const sql = "SELECT * FROM users WHERE name = 'o''brien'; -- $(rm -rf /)";
    (await actingAs(owner).postJson(`${url}systemd:postgresql@16-main.service/database`, { action: 'query', database: 'shop', query: sql })).assertAccepted();

    // Only the query goes over: no command for the daemon to run on the machine.
    const job = lastDatabaseJob();
    expect(job).toMatchObject({
        type: 'database_query',
        service: 'systemd:postgresql@16-main.service',
        engine: 'postgres',
        database: 'shop',
        sql,
        read_only: true,
        count: true,
    });
    expect(job).not.toHaveProperty('command');
    expect(String(job.nonce)).toMatch(/^[0-9a-f]{32}$/);

    expect((await DaemonJob.query().sole()).kind).toBe('database_query');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'console.command').sole())).toContain('ran a query in postgresql (read-only mode)');

    (await actingAs(owner).postJson(`${url}systemd:mariadb.service/database`, { action: 'query', query: 'DELETE FROM posts', write: true })).assertAccepted();
    expect(lastDatabaseJob()).toMatchObject({ engine: 'mysql', database: null, read_only: false, count: true });

    (await actingAs(owner).postJson(`${url}systemd:postgresql@16-main.service/database`, { action: 'databases' })).assertAccepted();
    expect(lastDatabaseJob()).toMatchObject({ sql: DatabaseConsole.sql('postgres', 'databases', null), count: false });

    (await actingAs(owner).postJson(`${url}systemd:postgresql@16-main.service/database`, { action: 'query', query: '\\! id' })).assertUnprocessable();
});

test('a daemon too old for databases on the machine itself is asked to update, while containers still open', async () => {
    const [workspace, machine, url] = await databaseMachine();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.38' }).save();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);

    (await actingAs(owner).postJson(`${url}systemd:postgresql@16-main.service/database`, { action: 'tables' }))
        .assertStatus(409)
        .assertJsonPath('error', `Update the ServerOS daemon on ${machine.name} to open databases installed on the machine itself. Containers work on any version.`);
    (await actingAs(owner).postJson(`${url}docker:aaa111aaa111/database`, { action: 'tables' })).assertAccepted();
});

test('the answer from a database on the machine itself reads like a container’s', async () => {
    const [workspace, machine, url] = await databaseMachine();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.39' }).save();
    const owner = await ownerOf(workspace);
    await unlockDatabases(owner, workspace);
    const key = 'systemd:postgresql@16-main.service';

    const id = await jobId(actingAs(owner).postJson(`${url}${key}/database`, { action: 'query', query: 'SELECT datname FROM pg_database' }));
    const job = await DaemonJob.query().findOrFail(id);
    const nonce = String(specOf(job).nonce);
    await answerDatabaseJob(job, ['name,size', 'postgres,7503 kB', 'serveros,31 GB', `${nonce} 2`], 0, '', 'postgres');

    (await actingAs(owner).getJson(`${url}${key}/database/${id}`)).assertOk().assertJson({ state: 'succeeded', error: null, result: {
        database: 'postgres',
        columns: ['name', 'size'],
        rows: [['postgres', '7503 kB'], ['serveros', '31 GB']],
        truncated: false,
        error: null,
    } });

    // A job whose nonce isn't hex never reads as a result.
    const bad = await DaemonJob.query().findOrFail(await jobId(actingAs(owner).postJson(`${url}${key}/database`, { action: 'tables' })));
    const command = bad.command as Bag & { job: Bag };
    await bad.forceFill({ command: { ...command, job: { ...command.job, nonce: 'not-hex' } } }).save();
    expect(DatabaseConsole.result(bad)).toBeNull();
});
