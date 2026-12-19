/** tests/Feature/LogsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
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
import { LogCounts } from '@/server/support/Logs/LogCounts';
import { LogQuota } from '@/server/support/Logs/LogQuota';
import { LogVolume } from '@/server/support/Logs/LogVolume';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, pestTest, postJson, travel, travelTo } from '@tests/harness';
import { reloadOnly } from './Projects.helpers';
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

test('a time-limited search resumes from the oldest checked id in the dashboard and MCP', async () => {
    const [workspace, machine] = await logsMachine();
    const owner = await ownerOf(workspace);
    for (const [id, message, minutes] of [[5, 'payment failed', 125], [200_000, 'success', 1]] as const) {
        await LogEntry.query().insert({
            id, message, machine_id: machine.id, service_key: 'docker:aaa', service: 'umami-umami-1',
            logged_at: now().subMinutes(minutes).getTimestampMs(), level: 'info', stream: 'stdout',
        });
    }
    const key = await mcpKey(workspace);
    config({ 'serveros.log_search_budget_ms': 0 });
    (await actingAs(owner).get(logsUrl(workspace, '/logs?q=payment'))).assertInertia((page) =>
        page.has('lines', 0).where('hasOlder', true).where('searchedTo', 150_001),
    );
    const stopped = await mcpCall(workspace, key, 'search_logs', { q: 'payment' });
    expect(stopped.data).toMatchObject({ count: 0, more: true, olderCursor: 150_001, note: expect.stringContaining('olderCursor') });

    config({ 'serveros.log_search_budget_ms': 60_000 });
    (await actingAs(owner).getJson(logsUrl(workspace, '/logs/feed?q=payment&before=150001')))
        .assertOk().assertJsonPath('lines.0.message', 'payment failed').assertJsonPath('hasOlder', false).assertJsonPath('searchedTo', null);
    expect((await mcpCall(workspace, key, 'search_logs', { q: 'payment', before: 150_001 })).data).toMatchObject({ count: 1, more: false, olderCursor: 5 });
    (await actingAs(owner).get(logsUrl(workspace, '/logs?q=payment&range=1h'))).assertInertia((page) => page.has('lines', 0).where('searchedTo', null));
});

test('finished hours and the minutes on each side give the same charts and daily volumes', async () => {
    travelTo(now().startOfHour().addMinutes(20));
    const [, machine] = await logsMachine();
    const rows = [30, 24, 20, 0].map((hours) => ({
        machine_id: machine.id, service: hours === 20 ? 'db' : 'web', logged_at: now().subHours(hours).addMinutes(5).getTimestampMs(), level: 'info',
    }));
    await LogCounts.add(rows);
    const chart = () => LogCounts.histogram([machine.id], 7 * 1440);
    const week = await chart();
    const volume = (await LogVolume.summary()).rows;
    expect(volume[0]).toMatchObject({ lines: 3, top: 'web', topLines: 2 });
    await artisan('logs:roll-up-counts').assertSuccessful();
    expect(await db().selectFrom('log_count_hours').selectAll().execute()).toHaveLength(3);
    expect(await chart()).toEqual(week);
    expect((await LogVolume.summary()).rows).toEqual(volume);
    await db().updateTable('log_counts').set({ n: 100 }).where('minute', '<', now().subDay().getTimestampMs()).execute();
    expect(await chart()).toEqual(week);
});

test('late arrivals, deletions, pruning and service clearing keep hourly sums in step', async () => {
    const [, machine] = await logsMachine();
    const line = { machine_id: machine.id, service: 'web', logged_at: now().subHours(10).getTimestampMs(), level: 'info' };
    const old = { ...line, logged_at: now().subHours(50).getTimestampMs() };
    const count = async () => (await db().selectFrom('log_count_hours').selectAll().execute()).reduce((sum, row) => sum + row.n, 0);
    await LogCounts.add([line, old]);
    await LogCounts.rollUpHours();
    await LogCounts.add([line, line]);
    expect(await count()).toBe(4);
    await LogCounts.subtract([line]);
    expect(await count()).toBe(3);
    await LogCounts.prune([machine.id], now().subDay().getTimestampMs());
    expect(await count()).toBe(2);
    await LogCounts.forgetHours(machine.id, ['web']);
    expect(await count()).toBe(0);
    expect(await LogCounts.keepsHours('their-logs')).toBe(false);
});

test('the chart counts lines per minute as they arrive, by level', async () => {
    travelTo(now().startOfMinute().addSeconds(30));
    const [workspace, machine] = await logsMachine();

    await shipLogs(machine, [logLine('GET / 200'), logLine('GET /a 200'), logLine('[ERROR] boom')]);
    await shipLogs(machine, [logLine('GET /b 200'), logLine('[WARN] slow')]);

    expect(await countsByLevel({ machine_id: machine.id })).toEqual({ info: 3, error: 1, warn: 1 });
    const owner = await ownerOf(workspace);

    const first = await actingAs(owner).get(logsUrl(workspace));
    first.assertInertia((page) => page.has('lines', 5).missing('histogram'));
    expect(first.inertiaPage()).toMatchObject({ deferredProps: { default: ['histogram'] } });
    (await reloadOnly(owner, logsUrl(workspace), 'workspace/Logs', 'histogram')).assertInertia((page) =>
        page.where('histogram.bucketMinutes', 1)
            .has('histogram.buckets', 60)
            .where('histogram.buckets.59.lines', 5)
            .where('histogram.buckets.59.warn', 1)
            .where('histogram.buckets.59.error', 1),
    );

    (await reloadOnly(owner, logsUrl(workspace, '/logs?level=error&range=7d'), 'workspace/Logs', 'histogram')).assertInertia((page) =>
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
    expect(await LogQuota.todayFor([workspace.id, 999])).toEqual({
        [workspace.id]: { kept: Plan.logLinesPerDay(Plan.Essential), dropped: 2 },
        999: { kept: 0, dropped: 0 },
    });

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
