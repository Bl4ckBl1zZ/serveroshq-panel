/** tests/Feature/LogsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { LogLevel } from '@/server/support/Logs/LogLevel';
import { LogQuota } from '@/server/support/Logs/LogQuota';
import { LogVolume } from '@/server/support/Logs/LogVolume';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, postJson, travel, travelTo } from '@tests/harness';
import { withQueryLog } from '@tests/Support/logs/queryLog';

beforeEach(() => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function logsMachine(plan: Plan = Plan.Pro): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:aaa', name: 'umami-umami-1', kind: 'app', manager: 'docker', status: 'running', ports: [] },
                    { key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web', manager: 'systemd', status: 'running', ports: [] },
                ],
            },
        })
        .save();

    return [workspace, machine];
}

async function shipLogs(machine: Machine, lines: Record<string, unknown>[], extra: Record<string, unknown>[] = []): Promise<void> {
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'logs', payload: { lines, dropped: 0 } }, ...extra] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

function logLine(line: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { service: 'docker:aaa', name: 'umami-umami-1', ts: now().getTimestampMs(), stream: 'stdout', line, ...overrides };
}

function logsUrl(workspace: Workspace, path = '/logs'): string {
    return workspace.url() + path;
}

async function countsByLevel(where: { machine_id?: number; minute?: number }): Promise<Record<string, number>> {
    let query = db().selectFrom('log_counts').select(['level', 'n']);
    if (where.machine_id !== undefined) query = query.where('machine_id', '=', where.machine_id);
    if (where.minute !== undefined) query = query.where('minute', '=', where.minute);
    const rows = (await query.execute()) as { level: string; n: number }[];

    return Object.fromEntries(rows.map((row) => [row.level, Number(row.n)]));
}

const messages = async () => LogEntry.query().pluck<string>('message');

test('shipped lines are stored with a level and a stable service name', async () => {
    const [, machine] = await logsMachine();

    await shipLogs(machine, [
        logLine('GET / 200'),
        logLine('[ERROR] connect ECONNREFUSED 127.0.0.1:5432', { stream: 'stderr' }),
        { service: 'systemd:nginx.service', ts: now().getTimestampMs(), stream: 'journal', priority: 4, line: 'upstream slow' },
        { service: 'docker:aaa', line: ['not a string'] },
        logLine('   '),
    ]);

    const lines = await LogEntry.query().orderBy('id').get();

    expect(lines).toHaveLength(3);
    expect(lines[0].only(['service', 'service_key', 'level', 'stream'])).toEqual({ service: 'umami-umami-1', service_key: 'docker:aaa', level: 'info', stream: 'stdout' });
    expect(lines[1].level).toBe('error');
    expect(lines[2].only(['service', 'level'])).toEqual({ service: 'nginx.service', level: 'warn' });
});

test('an unknown envelope kind is skipped, not the whole batch', async () => {
    const [, machine] = await logsMachine();

    await shipLogs(machine, [logLine('hello')], [{ v: 1, kind: 'something_new', payload: { x: 1 } }]);

    expect(await LogEntry.query().count()).toBe(1);
});

pestTest(
    'levels are read the way people read them',
    [
        ['plain line', null, 'info'],
        ['2026-10-05 12:00:00 ERROR boom', null, 'error'],
        ['level=warn msg="slow query"', null, 'warn'],
        ['{"level":50,"msg":"fail"}', null, 'error'],
        ['{"level":"debug","msg":"x"}', null, 'debug'],
        ['request finished with no error', null, 'info'],
        ['[warn] disk at 91%', null, 'warn'],
        ['error: could not bind :80', null, 'error'],
        ['GET /errors 200', null, 'info'],
        ['Traceback (most recent call last):', null, 'error'],
        ['anything', 2, 'error'],
        ['anything', 6, 'info'],
        ['time="2026-10-11T00:45:22Z" level=error msg="collecting stats for container"', 6, 'error'],
        ['level=info msg="ok"', 3, 'error'],
        ['debug: noisy', 5, 'debug'],
    ] as [string, number | null, string][],
    (line: string, priority: number | null, level: string) => {
        expect(LogLevel.detect(line, priority)).toBe(level);
    },
);

test('the logs page filters by service, level and text', async () => {
    const [workspace, machine] = await logsMachine();
    await shipLogs(machine, [
        logLine('GET /health 200'),
        logLine('ERROR payment failed for order 42'),
        logLine('WARN retrying payment'),
        { service: 'systemd:nginx.service', name: 'nginx.service', ts: now().getTimestampMs(), stream: 'journal', priority: 3, line: 'payment upstream down' },
    ]);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(logsUrl(workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Logs')
                .has('lines', 4)
                .where('lines.0.message', 'GET /health 200')
                .where('retentionDays', 14)
                .where('services', (services: { label: string }[]) => JSON.stringify(services.map((s) => s.label)) === JSON.stringify(['Nginx', 'Umami'])),
        );

    (await actingAs(owner).get(logsUrl(workspace, '/logs?service=umami-umami-1&q=PAYMENT'))).assertInertia((page) => page.has('lines', 2));
    (await actingAs(owner).get(logsUrl(workspace, '/logs?level=error'))).assertInertia((page) => page.has('lines', 2));
    (await actingAs(owner).get(logsUrl(workspace, '/logs?level=warn&service=umami-umami-1'))).assertInertia((page) => page.has('lines', 2));
    (await actingAs(owner).get(logsUrl(workspace, '/logs?q=%25'))).assertInertia((page) => page.has('lines', 0));
});

test('the feed follows new lines, pages back, and shows a line in context', async () => {
    const [workspace, machine] = await logsMachine();
    await shipLogs(machine, [1, 2, 3, 4, 5].map((i) => logLine(`line ${i}`)));
    const ids = await LogEntry.query().orderBy('id').pluck<number>('id');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).getJson(logsUrl(workspace, `/logs/feed?after=${ids[2]}`)))
        .assertOk()
        .assertJsonPath('lines.0.message', 'line 4')
        .assertJsonCount(2, 'lines');

    (await actingAs(owner).getJson(logsUrl(workspace, `/logs/feed?before=${ids[2]}`))).assertJsonCount(2, 'lines').assertJsonPath('hasOlder', false);

    (await actingAs(owner).getJson(logsUrl(workspace, `/logs/feed?around=${ids[2]}&q=nothing-matches`))).assertJsonCount(5, 'lines');
});

test('logs stay inside their workspace', async () => {
    const [workspace, machine] = await logsMachine();
    const [other] = await logsMachine();
    await shipLogs(machine, [logLine('secret-ish')]);
    const id = await LogEntry.query().value<number>('id');
    const otherOwner = await ownerOf(other);

    (await actingAs(otherOwner).get(logsUrl(other))).assertInertia((page) => page.has('lines', 0));
    (await actingAs(otherOwner).getJson(logsUrl(other, `/logs/feed?around=${id}`))).assertNotFound();
    (await actingAs(otherOwner).get(logsUrl(other, `/logs?machine=${machine.id}`))).assertSessionHasErrors('machine');

    const stranger = await UserFactory.new().create();
    (await actingAs(stranger).get(logsUrl(workspace))).assertForbidden();
});

test("old lines are pruned by the plan's retention", async () => {
    const [, machine] = await logsMachine(Plan.Essential);
    await shipLogs(machine, [logLine('fresh')]);
    await LogEntry.query().insert({
        machine_id: machine.id,
        service_key: 'docker:aaa',
        service: 'umami-umami-1',
        logged_at: now().subDays(4).getTimestampMs(),
        level: 'info',
        stream: 'stdout',
        message: 'stale',
    });

    await artisan('logs:prune').assertSuccessful();

    expect(await messages()).toEqual(['fresh']);
});

test('with several machines the newest lines come back in order, across machines', async () => {
    const [workspace, web] = await logsMachine();
    const dbMachine = await MachineFactory.new().for(workspace).create({ name: 'DB', uid: crypto.randomUUID(), last_seen_at: now() });
    for (const i of [1, 2, 3, 4, 5, 6]) await shipLogs(i % 2 ? web : dbMachine, [logLine(`line ${i}`)]);
    const ids = await LogEntry.query().orderBy('id').pluck<number>('id');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(logsUrl(workspace))).assertInertia((page) => page.where('lines.0.message', 'line 1').where('lines.5.message', 'line 6'));

    (await actingAs(owner).getJson(logsUrl(workspace, `/logs/feed?before=${ids[4]}`)))
        .assertJsonPath('lines.0.message', 'line 1')
        .assertJsonPath('lines.3.message', 'line 4')
        .assertJsonCount(4, 'lines');
});

test('the workspace keeps the last 500 matching lines and bounds historical services per machine', async () => {
    const [workspace, web] = await logsMachine();
    const dbMachine = await MachineFactory.new().for(workspace).create();
    const [, neighbor] = await logsMachine();
    const owner = await ownerOf(workspace);
    const line = (machine: Machine, service: string) => ({
        machine_id: machine.id, service_key: 'docker:' + service, service,
        logged_at: now().getTimestampMs(), level: 'info', stream: 'stdout', message: service,
    });
    const batch = Array.from({ length: 501 }, (_, i) => line(web, 'worker-' + String(i).padStart(3, '0')));
    await LogEntry.query().insert([...batch, line(dbMachine, 'worker-500'), line(neighbor, 'outside')]);

    const { result: feed, queries } = await withQueryLog(() => actingAs(owner).getJson(logsUrl(workspace, '/logs/feed?after=0')));
    feed.assertOk().assertJsonCount(500, 'lines').assertJsonPath('skipped', true)
        .assertJsonPath('lines.0.message', 'worker-002').assertJsonPath('lines.499.machineId', dbMachine.id);
    expect(queries.filter((q) => /from "log_entries".*order by/i.test(q))).toHaveLength(1);

    const visit = await withQueryLog(() => actingAs(owner).get(logsUrl(workspace)));
    visit.result.assertInertia((page) => page.has('lines', 200).where('hasOlder', true)
        .where('services', (services: { machineId: number; name: string }[]) => {
            const workers = services.filter((s) => s.name.startsWith('worker-'));
            return workers.length === 501 && workers.filter((s) => s.name === 'worker-500').length === 1 &&
                workers.some((s) => s.name === 'worker-500' && s.machineId === dbMachine.id) &&
                services.every((s) => s.machineId !== neighbor.id);
        }));
    expect(visit.queries.filter((q) => /with recursive/i.test(q))).toHaveLength(1);
});

test('literal log search agrees with the service view and deletion preview', async () => {
    const [workspace, machine] = await logsMachine();
    const owner = await ownerOf(workspace);
    const match = '50%_off\\today';
    await shipLogs(machine, [logLine(match), logLine('50xxoff\\today'), logLine('50%_offtoday')]);
    const q = '?q=' + encodeURIComponent(match);
    (await actingAs(owner).get(logsUrl(workspace, '/logs' + q))).assertOk().assertInertia((page) => page
        .where('filters.q', match).where('filters.literalSearch', true).has('lines', 1).where('lines.0.message', match));
    (await actingAs(owner).getJson(logsUrl(workspace, '/logs/feed' + q))).assertOk().assertJsonCount(1, 'lines').assertJsonPath('lines.0.message', match);
    // The original service viewer uses an unmarked request even on its first page.
    (await actingAs(owner).getJson(logsUrl(workspace, `/machines/${machine.id}/services/docker:aaa/log-lines` + q))).assertOk().assertJsonCount(0, 'lines');
    for (const cursor of ['', '&after=0']) {
        (await actingAs(owner).getJson(logsUrl(workspace, `/machines/${machine.id}/services/docker:aaa/log-lines` + q + '&literal=1' + cursor)))
            .assertOk().assertJsonPath('literal', true).assertJsonCount(1, 'lines').assertJsonPath('lines.0.message', match);
    }
    for (const cursor of ['after=0', 'before=9999']) {
        (await actingAs(owner).getJson(logsUrl(workspace, '/logs/feed' + q + '&literal=1&' + cursor)))
            .assertOk().assertJsonPath('literal', true).assertJsonCount(1, 'lines').assertJsonPath('lines.0.message', match);
    }
    (await actingAs(owner).getJson(logsUrl(workspace, '/logs/deletion' + q + '&service=umami-umami-1&literal=1'))).assertOk().assertJsonPath('count', 1);
});

test('the service filter offers every service a machine has logged under', async () => {
    const [workspace, machine] = await logsMachine();
    await shipLogs(machine, [
        logLine('a', { service: 'docker:old', name: 'old-worker-1' }),
        logLine('b'),
        logLine('c', { service: 'systemd:cron.service', name: 'cron.service' }),
        logLine('d'),
    ]);

    (await actingAs(await ownerOf(workspace)).get(logsUrl(workspace))).assertInertia((page) =>
        page.where('services', (services: { name: string }[]) => services.some((s) => s.name === 'old-worker-1') && services.some((s) => s.name === 'cron.service')),
    );
});

test('a chart reload skips lines, service discovery and quota reads', async ({ onTestFinished }) => {
    const [workspace, machine] = await logsMachine();
    await shipLogs(machine, [logLine('new line')]);
    const owner = await ownerOf(workspace);
    const url = logsUrl(workspace);
    const version = (await actingAs(owner).get(url)).inertiaPage().version;
    const quota = vi.spyOn(LogQuota, 'today');
    onTestFinished(() => { quota.mockRestore(); });

    const { result, queries } = await withQueryLog(() => actingAs(owner).withHeaders({
        'X-Inertia': 'true', 'X-Inertia-Version': String(version ?? ''),
        'X-Inertia-Partial-Component': 'workspace/Logs', 'X-Inertia-Partial-Data': 'histogram',
    }).get(url));
    result.assertOk().assertJsonCount(60, 'props.histogram.buckets').assertJsonMissingPath('props.lines');
    expect(queries.some((q) => /log_entries/i.test(q))).toBe(false);
    expect(quota).not.toHaveBeenCalled();
});

test('the chart counts lines per minute as they arrive, by level', async () => {
    travelTo(now().startOfMinute().addSeconds(30));
    const [workspace, machine] = await logsMachine();

    await shipLogs(machine, [logLine('GET / 200'), logLine('GET /a 200'), logLine('[ERROR] boom')]);
    await shipLogs(machine, [logLine('GET /b 200'), logLine('[WARN] slow')]);

    expect(await countsByLevel({ machine_id: machine.id })).toEqual({ info: 3, error: 1, warn: 1 });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(logsUrl(workspace))).assertInertia((page) =>
        page
            .where('histogram.bucketMinutes', 1)
            .has('histogram.buckets', 60)
            .where('histogram.buckets.59.lines', 5)
            .where('histogram.buckets.59.warn', 1)
            .where('histogram.buckets.59.error', 1),
    );

    (await actingAs(owner).get(logsUrl(workspace, '/logs?level=error&range=7d'))).assertInertia((page) =>
        page
            .where('histogram.bucketMinutes', 120)
            .where('histogram.buckets', (buckets: { lines: number }[]) => buckets.reduce((t, b) => t + b.lines, 0) === 1),
    );
});

test('counting the lines stored before the chart replaces counts rather than adding to them', async () => {
    const [, machine] = await logsMachine();
    const at = now().subHours(3).startOfMinute().getTimestampMs();
    for (const message of ['one', 'two', '[ERROR] three']) {
        await LogEntry.query().insert({
            machine_id: machine.id,
            service_key: 'docker:aaa',
            service: 'umami-umami-1',
            logged_at: at + 1000,
            level: LogLevel.detect(message, null),
            stream: 'stdout',
            message,
        });
    }

    await artisan('logs:backfill-counts').assertSuccessful();
    await artisan('logs:backfill-counts').assertSuccessful();

    expect(await countsByLevel({ minute: at })).toEqual({ info: 2, error: 1 });
});

test('pruning old lines prunes their counts too', async () => {
    const [, machine] = await logsMachine(Plan.Essential);
    await shipLogs(machine, [logLine('fresh')]);
    await db()
        .insertInto('log_counts')
        .values({ machine_id: machine.id, minute: now().subDays(4).startOfMinute().getTimestampMs(), service: 'umami-umami-1', level: 'info', n: 9 } as never)
        .execute();

    await artisan('logs:prune').assertSuccessful();

    const row = (await db().selectFrom('log_counts').select((eb) => eb.fn.sum('n').as('n')).executeTakeFirst()) as { n: unknown };
    expect(Number(row.n)).toEqual(1);
});

test("lines past the plan's daily allowance are dropped and shown on the logs page", async () => {
    const [workspace, machine] = await logsMachine(Plan.Essential);
    await Cache.put(`log-quota:${workspace.id}:${now().format('Ymd')}:kept`, Plan.logLinesPerDay(Plan.Essential) - 2, now().addDay());

    await shipLogs(machine, [logLine('one'), logLine('two'), logLine('three'), logLine('four')]);

    expect(await messages()).toEqual(['one', 'two']);
    expect(await LogQuota.today(workspace)).toMatchObject({ kept: Plan.logLinesPerDay(Plan.Essential), dropped: 2 });

    (await actingAs(await ownerOf(workspace)).get(logsUrl(workspace))).assertInertia((page) =>
        page.where('quota.dropped', 2).where('quota.limit', Plan.logLinesPerDay(Plan.Essential)).whereNot('quota.fullAt', null),
    );

    travel(1).days();
    await shipLogs(machine, [logLine('five')]);
    expect(await LogEntry.query().where('message', 'five').exists()).toBe(true);
    expect((await LogQuota.today(workspace)).dropped).toBe(0);
});

test("a service whose logs are muted has its lines dropped, and they don't count", async () => {
    const [workspace, machine] = await logsMachine();
    const url = workspace.url() + '/machines/' + machine.id + '/services/docker:aaa/logs';

    (await actingAs(await ownerOf(workspace)).put(url, { muted: true })).assertRedirect();
    expect((await machine.fresh())!.log_muted_services).toEqual(['container:umami-umami-1']);
    expect((await Activity.query().latest('id').first())!.action).toBe('service.logs_mute');

    await shipLogs((await machine.fresh())!, [logLine('muted'), logLine('kept', { service: 'systemd:nginx.service', name: 'nginx.service' })]);
    expect(await messages()).toEqual(['kept']);
    expect((await LogQuota.today(workspace)).kept).toBe(1);

    (await actingAs(await ownerOf(workspace)).put(url, { muted: false })).assertRedirect();
    await shipLogs((await machine.fresh())!, [logLine('back')]);
    expect(await LogEntry.query().where('message', 'back').exists()).toBe(true);
    expect((await machine.fresh())!.log_muted_services).toBeNull();
});

test("only people who manage machines can mute a service's logs", async () => {
    const [workspace, machine] = await logsMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).put(workspace.url() + '/machines/' + machine.id + '/services/docker:aaa/logs', { muted: true })).assertForbidden();
    expect((await machine.fresh())!.log_muted_services).toBeNull();
});

test('admin stats list the workspaces sending the most log lines', async () => {
    const [workspace, machine] = await logsMachine();
    await shipLogs(machine, [logLine('a'), logLine('b'), logLine('c', { service: 'systemd:nginx.service', name: 'nginx.service' })]);

    expect((await LogVolume.summary()).rows).toEqual([
        {
            id: workspace.id,
            name: workspace.name,
            plan: 'pro',
            lines: 3,
            top: 'umami-umami-1',
            topLines: 2,
            limit: Plan.logLinesPerDay(Plan.Pro),
            kept: 3,
            dropped: 0,
        },
    ]);
});

test('admin stats rank workspaces by their lines, name each one’s busiest service, and use no word MySQL reserves', async () => {
    const [quiet, quietMachine] = await logsMachine();
    const [busy, busyMachine] = await logsMachine();
    await shipLogs(quietMachine, [logLine('a')]);
    await shipLogs(busyMachine, [
        logLine('a', { service: 'systemd:nginx.service', name: 'nginx.service' }),
        logLine('b', { service: 'systemd:nginx.service', name: 'nginx.service' }),
        logLine('c', { service: 'systemd:nginx.service', name: 'nginx.service' }),
        logLine('d'),
    ]);

    const { result, queries } = await withQueryLog(() => LogVolume.summary());
    const sqlText = queries.join('\n');

    expect(result.rows.map((row) => [row.id, row.lines, row.top, row.topLines])).toEqual([
        [busy.id, 4, 'nginx.service', 3],
        [quiet.id, 1, 'umami-umami-1', 1],
    ]);
    expect(sqlText).toContain('log_counts');
    expect(/\bas\s+[`"]?lines\b/i.test(sqlText)).toBe(false);
});

test('logs:relevel moves journald lines stored as info to the level they show', async () => {
    const [, machine] = await logsMachine();
    const at = now().startOfMinute().getTimestampMs();
    const line = (message: string) => ({ machine_id: machine.id, service_key: 'systemd:docker.service', service: 'docker.service', logged_at: at, level: 'info', stream: 'journal', message });
    await LogEntry.query().insert([line('time="x" level=error msg="no metrics"'), line('started fine')]);
    await db().insertInto('log_counts').values({ machine_id: machine.id, minute: at, service: 'docker.service', level: 'info', n: 2 } as never).execute();

    await artisan('logs:relevel').assertSuccessful();

    expect(await LogEntry.query().orderBy('id').pluck('level')).toEqual(['error', 'info']);
    expect(await countsByLevel({ minute: at })).toEqual({ info: 1, error: 1 });
});

test('original SQLite service windows use the same matcher when following from an empty page', async () => {
    const [workspace, machine] = await logsMachine();
    const owner = await ownerOf(workspace);
    await shipLogs(machine, [logLine('50% off'), logLine('legacy\\path')]);
    const url = logsUrl(workspace, `/machines/${machine.id}/services/docker:aaa/log-lines?q=%25`);
    for (const window of ['', '&lines=300', '&lines=1000&after=0']) {
        (await actingAs(owner).getJson(url + window)).assertOk().assertJsonCount(1, 'lines')
            .assertJsonPath('lines.0.message', 'legacy\\path').assertJsonMissingPath('literal');
    }
});

test('current SQLite service windows select only literal matches on initial load and follow', async () => {
    const [workspace, machine] = await logsMachine();
    const owner = await ownerOf(workspace);
    await shipLogs(machine, [logLine('50% off'), logLine('legacy\\path')]);
    const url = logsUrl(workspace, `/machines/${machine.id}/services/docker:aaa/log-lines?q=%25&literal=1`);
    for (const window of ['', '&lines=300', '&lines=1000&after=0']) {
        (await actingAs(owner).getJson(url + window)).assertOk().assertJsonCount(1, 'lines')
            .assertJsonPath('lines.0.message', '50% off').assertJsonPath('literal', true);
    }
});
