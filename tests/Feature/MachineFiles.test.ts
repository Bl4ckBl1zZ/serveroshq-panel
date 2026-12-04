/** tests/Feature/MachineFilesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, viewAsUrl, withHeaders, type AssertableInertia } from '@tests/harness';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ImpersonationView } from '@/server/models/ImpersonationView';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { rawDb } from '@/server/orm/db';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { FileJobs } from '@/server/support/Files/FileJobs';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const b64 = (s: string) => Buffer.from(s).toString('base64');

async function filesMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:aaa111', name: 'serveros-blog-0123456789ab', kind: 'web', manager: 'docker', status: 'running', ports: [], confidence: 90, origin: 'created', details: { managed: 'true' } },
                    { key: 'systemd:bot.service', name: 'bot', kind: 'app', manager: 'systemd', status: 'running', ports: [], confidence: 90, origin: 'discovered', working_dir: '/srv/bot/', data_dir: '/var/lib/bot', details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd', status: 'running', ports: [80], confidence: 90, origin: 'discovered', working_dir: '/etc/nginx', details: {} },
                ],
            },
        })
        .save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'blog', state: 'succeeded',
        command: { job: { repo: 'https://github.com/acme/blog', commit: '0123456789abcdef' } }, finished_at: now(),
    });

    return [workspace, machine, workspace.url() + '/machines/' + machine.id + '/files'];
}

function lastFileJob(): Record<string, unknown> {
    const requests = Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'));

    return (JSON.parse(requests[requests.length - 1].body()) as { command: { job: Record<string, unknown> } }).command.job;
}

function fakeTwoFactor(): void {
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);
}

async function unlockFiles(user: User, workspace: Workspace): Promise<void> {
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    fakeTwoFactor();

    (await actingAs(user).postJson(workspace.url() + '/console/unlock', { code: '123456' })).assertOk();
}

async function finishFileJob(machine: Machine, id: string, state: string, result: Record<string, unknown> | null = null, error: Record<string, unknown> | null = null): Promise<void> {
    const payload = Object.fromEntries(Object.entries({ job_id: id, state, result, error }).filter(([, v]) => v !== null));
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'job_update', payload }] })).assertOk();
}

test('the machine and service pages know where each service’s files are', async () => {
    const [workspace, machine] = await filesMachine();
    const host = workspace.url();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${host}/machines/${machine.id}`)).assertInertia((page: AssertableInertia) =>
        page
            .where('files.places', [
                { label: 'blog', path: '/var/lib/serveros/apps/blog' },
                { label: 'bot', path: '/srv/bot' },
                { label: 'bot · data', path: '/var/lib/bot' },
            ])
            .where('files.maxWrite', FileJobs.MAX_WRITE_BYTES)
            .has('consoleLock')
            .etc(),
    );

    (await actingAs(owner).get(`${host}/machines/${machine.id}/services/app:blog`)).assertInertia((page: AssertableInertia) =>
        page.where('files.places', [{ label: 'blog', path: '/var/lib/serveros/apps/blog' }]).etc(),
    );
    (await actingAs(owner).get(`${host}/machines/${machine.id}/services/systemd:nginx.service`)).assertInertia((page: AssertableInertia) => page.where('files.places', []).etc());
});

test('listing a folder needs manage machines, but not the unlock', async () => {
    const [workspace, machine, url] = await filesMachine();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).postJson(url, { op: 'list', path: '/srv/bot' })).assertForbidden();

    const jobId = (await actingAs(owner).postJson(url, { op: 'list', path: '/srv/bot/' })).assertAccepted().json('jobId') as string;
    expect(JSON.stringify(lastFileJob())).toBe(JSON.stringify({ type: 'list_dir', path: '/srv/bot' }));

    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertOk().assertJson({ state: 'queued', result: null });
    await finishFileJob(machine, jobId, 'succeeded', { entries: [{ name: 'config.yml', kind: 'file', size: 12, mode: 420, modified_ts: 1 }] });
    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertOk().assertJson({ state: 'succeeded', result: { entries: [{ name: 'config.yml' }] } });

    expect(await Activity.query().count()).toBe(0);
    (await actingAs(owner).get(workspace.url() + `/machines/${machine.id}`)).assertInertia((page: AssertableInertia) =>
        page.where('jobs', (jobs: { kind: string }[]) => jobs.every((j) => !j.kind.startsWith('file_'))).etc(),
    );
});

test('paths must be full, without . or .. in them', async () => {
    const [workspace, , url] = await filesMachine();
    const owner = await ownerOf(workspace);

    for (const path of ['srv/bot', '/srv/../etc', '/srv/./bot', '/srv/bot/..', '/srv/bot\nx']) {
        (await actingAs(owner).postJson(url, { op: 'list', path })).assertUnprocessable();
    }
    (await actingAs(owner).postJson(url, { op: 'list', path: '/srv/bot/.env' })).assertAccepted();
});

test('opening a file needs two-factor and the unlock, and its content is handed over once and never kept', async () => {
    const [workspace, machine, url] = await filesMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { op: 'read', path: '/srv/bot/.env' })).assertForbidden().assertJson({ code: 'two_factor_required' });
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    (await actingAs(owner).postJson(url, { op: 'read', path: '/srv/bot/.env' })).assertStatus(423).assertJson({ code: 'console_locked' });

    await unlockFiles(owner, workspace);
    const jobId = (await actingAs(owner).postJson(url, { op: 'read', path: '/srv/bot/.env' })).assertAccepted().json('jobId') as string;
    expect(JSON.stringify(lastFileJob())).toBe(JSON.stringify({ type: 'read_file', path: '/srv/bot/.env' }));

    await finishFileJob(machine, jobId, 'succeeded', { size: 13, content_b64: b64('TOKEN=hunter2') });
    const raw = String((await rawDb().selectFrom('daemon_jobs').select('result').where('id', '=', jobId).executeTakeFirst())?.result);
    expect(raw).not.toContain(b64('TOKEN=hunter2'));
    expect(raw).not.toContain('hunter2');

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin.id, { role: 'admin' });
    (await actingAs(admin).getJson(`${url}/${jobId}`)).assertNotFound();

    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertOk().assertJson({ state: 'succeeded', result: { size: 13, content_b64: b64('TOKEN=hunter2') } });
    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertOk().assertJsonMissingPath('result.content_b64');
    expect(JSON.stringify((await DaemonJob.query().find(jobId))!.result)).toBe(JSON.stringify({ size: 13, delivered: true }));
});

test('saving a file goes in the activity, and its content goes once the daemon has it', async () => {
    const [workspace, machine, url] = await filesMachine();
    const owner = await ownerOf(workspace);
    await unlockFiles(owner, workspace);

    const jobId = (await actingAs(owner).postJson(url, { op: 'write', path: '/srv/bot/config.yml', content: b64('debug: true\n') })).assertAccepted().json('jobId') as string;
    expect(JSON.stringify(lastFileJob())).toBe(JSON.stringify({ type: 'write_file', path: '/srv/bot/config.yml', content_b64: b64('debug: true\n') }));

    const activity = (await Activity.query().latest('id').first())!;
    expect(activity.action).toBe('file.write');
    expect(activity.subject).toBe('/srv/bot/config.yml');
    expect(activity.meta).toStrictEqual({ bytes: 12 });
    expect(await ActivityLine.sentence(activity)).toBe(`${owner.name} saved /srv/bot/config.yml on ${machine.name}`);

    await finishFileJob(machine, jobId, 'succeeded', { backup: '/srv/bot/config.yml.serveros-backup-1', bytes: 12 });
    expect(((await DaemonJob.query().find(jobId))!.command as { job: Record<string, unknown> }).job).not.toHaveProperty('content_b64');
    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertJson({ result: { backup: '/srv/bot/config.yml.serveros-backup-1' } });
});

test('uploads over the limit, or that aren’t base64, are turned away', async () => {
    const [workspace, , url] = await filesMachine();
    const owner = await ownerOf(workspace);
    await unlockFiles(owner, workspace);

    (await actingAs(owner).postJson(url, { op: 'write', path: '/srv/bot/big.bin', content: b64('x'.repeat(FileJobs.MAX_WRITE_BYTES + 1)) }))
        .assertUnprocessable()
        .assertJsonValidationErrors('content');
    (await actingAs(owner).postJson(url, { op: 'write', path: '/srv/bot/a.txt', content: 'not base64!' })).assertUnprocessable().assertJsonValidationErrors('content');
    expect(await DaemonJob.query().where('kind', 'file_write').count()).toBe(0);
});

test('deleting goes in the activity, and a path outside the daemon’s folders is explained', async () => {
    const [workspace, machine, url] = await filesMachine();
    const owner = await ownerOf(workspace);
    await unlockFiles(owner, workspace);

    const jobId = (await actingAs(owner).postJson(url, { op: 'delete', path: '/etc/passwd' })).assertAccepted().json('jobId') as string;
    expect(JSON.stringify(lastFileJob())).toBe(JSON.stringify({ type: 'delete_file', path: '/etc/passwd' }));
    expect((await Activity.query().latest('id').first())!.action).toBe('file.delete');

    await finishFileJob(machine, jobId, 'failed', null, { phase: 'files', message: '/etc/passwd is outside the directories ServerOS may reach' });
    (await actingAs(owner).getJson(`${url}/${jobId}`)).assertJson({
        state: 'failed',
        result: null,
        error: { message: 'ServerOS can’t reach /etc/passwd. It can only open the folders of services it runs or has adopted.' },
    });
});

test('an offline machine can’t take file jobs', async () => {
    const [workspace, machine, url] = await filesMachine();
    await machine.forceFill({ last_seen_at: now().subMinutes(5) }).save();

    (await actingAs(await ownerOf(workspace)).postJson(url, { op: 'list', path: '/srv/bot' })).assertStatus(409);
});

test('containers ServerOS manages offer the folders mounted into them, and templates their compose files, never system folders', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const service = (s: Record<string, unknown>) => ({ kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90, ...s });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                services: [
                    service({ key: 'docker:bbb222', name: '8f2c-wings', origin: 'discovered', details: { managed: 'true', mounts: '/var/lib/serveros/volumes/8f2c:/home/container, /run/wings/machine-id/8f2c:/etc/machine-id, /var/run/docker.sock:/var/run/docker.sock, /etc:/host-etc' } }),
                    service({ key: 'docker:ccc333', name: 'serveros-pg-postgres-1', origin: 'created', working_dir: '/var/lib/serveros/jobs/abc', details: { managed: 'true', mounts: '/var/lib/docker/volumes/pg_data/_data:/var/lib/postgresql/data' } }),
                    service({ key: 'docker:ddd444', name: 'stranger', origin: 'discovered', details: { mounts: '/srv/stranger:/data' } }),
                ],
            },
        })
        .save();

    expect(await FileJobs.places(machine)).toStrictEqual([
        { label: '8f2c-wings · /home/container', path: '/var/lib/serveros/volumes/8f2c' },
        { label: 'serveros-pg-postgres-1 · /var/lib/postgresql/data', path: '/var/lib/docker/volumes/pg_data/_data' },
        { label: 'serveros-pg-postgres-1 · compose files', path: '/var/lib/serveros/jobs/abc' },
    ]);
});

test('unlocking the console is recorded, and files staff open while viewing as someone are noted by path', async () => {
    const [workspace, machine, url] = await filesMachine();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ name: 'Sam', two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    fakeTwoFactor();

    const boss = await UserFactory.new().admin().create();
    await actingAs(boss).post(viewAsUrl(owner), { reason: 'Config is wrong' });
    (await postJson(workspace.url() + '/console/unlock', { code: '123456' })).assertOk();
    (await postJson(url, { op: 'read', path: '/srv/bot/.env' })).assertAccepted();

    expect(await ActivityLine.sentence(await Activity.query().sole())).toBe('ServerOS Support unlocked the console');
    expect((await ImpersonationView.query().where('route', 'workspace.machines.files').sole()).parameters).toStrictEqual({ machine: String(machine.id), path: '/srv/bot/.env' });
});
