/** tests/Feature/LogStoreReadTest.php */
import crypto from 'node:crypto';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { connectionDb, openedConnections, purgeConnection } from '@/server/db/connections';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { DeleteLogLines } from '@/server/jobs/DeleteLogLines';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogCounts } from '@/server/support/Logs/LogCounts';
import { LogStore } from '@/server/support/Logs/LogStore';
import { LogVolume } from '@/server/support/Logs/LogVolume';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, mcpCall, mcpKey, ownLogStore } from '@tests/harness';
import { reloadOnly } from './Projects.helpers';

beforeEach(async () => {
    for (const name of openedConnections()) {
        if (name.startsWith('logs_ws_')) await purgeConnection(name);
    }
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function lsrSetup(store: Record<string, unknown> = {}): Promise<[Workspace, Machine, WorkspaceLogStore]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, await ownLogStore(workspace, store)];
}

async function lsrLine(connection: string, machine: Machine, message: string, overrides: Record<string, unknown> = {}): Promise<void> {
    const row = {
        machine_id: machine.id,
        service_key: 'docker:aaa',
        service: 'umami-umami-1',
        logged_at: now().getTimestampMs(),
        level: 'info',
        stream: 'stdout',
        message,
        ...overrides,
    } as { machine_id: number; service: string; logged_at: number; level: string };
    await connectionDb(connection).insertInto('log_entries').values(row).execute();
    await LogCounts.add([{ machine_id: row.machine_id, service: row.service, logged_at: row.logged_at, level: row.level }], connection);
}

function lsrUrl(workspace: Workspace, path = '/logs'): string {
    return workspace.url() + path;
}

async function lsrBreak(store: WorkspaceLogStore): Promise<void> {
    await store.forceFill({ database: `${tmpdir()}/serveros-missing-${Str.random(8)}/logs.sqlite` }).save();
    await purgeConnection(`logs_ws_${store.workspace_id}`);
    await LogStore.flush();
}

const countIn = async (workspace: Workspace): Promise<number> =>
    Number(((await (await LogStore.counts(workspace)).selectFrom('log_counts').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()) as { n: unknown }).n);

test("the Logs page reads lines, services and the chart from the workspace's own store", async () => {
    const [workspace, machine] = await lsrSetup();
    const theirs = await LogStore.connection(workspace);
    await lsrLine(theirs, machine, 'from their database');
    await lsrLine(theirs, machine, 'their nginx failed', { service: 'nginx.service', service_key: 'systemd:nginx.service', level: 'error' });
    await lsrLine(LogStore.ours(), machine, 'left in ours', { service: 'old-service' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(lsrUrl(workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Logs')
                .where('logStore', { external: true, status: 'ok', error: null })
                .where('shipping', true)
                .has('lines', 2)
                .where('lines.0.message', 'from their database')
                .where('lines.1.message', 'their nginx failed')
                .where('services', (services: { name: string }[]) => JSON.stringify(services.map((s) => s.name).sort()) === JSON.stringify(['nginx.service', 'umami-umami-1']))
                .missing('histogram'),
        );
    (await reloadOnly(owner, lsrUrl(workspace), 'workspace/Logs', 'histogram')).assertInertia((page) =>
        page.where('histogram.buckets.59.lines', 2).where('histogram.buckets.59.error', 1),
    );

    (await actingAs(owner).get(`${lsrUrl(workspace)}?q=nginx`)).assertInertia((page) => page.has('lines', 1).where('lines.0.message', 'their nginx failed'));
});

test('a workspace on ours says so, and its page reads ours', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create();
    await lsrLine(LogStore.ours(), machine, 'ours');

    (await actingAs(await ownerOf(workspace)).get(lsrUrl(workspace))).assertInertia((page) =>
        page.where('logStore', { external: false, status: 'ok', error: null }).has('lines', 1),
    );
});

test('following, scrolling back and context read the own store', async () => {
    const [workspace, machine] = await lsrSetup();
    const theirs = await LogStore.connection(workspace);
    await lsrLine(theirs, machine, 'first');
    await lsrLine(theirs, machine, 'second');
    await lsrLine(LogStore.ours(), machine, 'ours');
    const first = Math.trunc(Number(await (await LogStore.entries(workspace)).where('message', 'first').value('id')));
    const owner = await ownerOf(workspace);

    (await actingAs(owner).getJson(lsrUrl(workspace, `/logs/feed?after=${first}`))).assertOk().assertJsonPath('lines.0.message', 'second').assertJsonCount(1, 'lines');
    (await actingAs(owner).getJson(lsrUrl(workspace, '/logs/feed?after=0'))).assertJsonCount(2, 'lines');
    (await actingAs(owner).getJson(lsrUrl(workspace, `/logs/feed?around=${first}`))).assertOk().assertJsonCount(2, 'lines');
});

test('deleting lines takes them, and their counts, from the own store only', async () => {
    const [workspace, machine] = await lsrSetup();
    const theirs = await LogStore.connection(workspace);
    await lsrLine(theirs, machine, 'a');
    await lsrLine(theirs, machine, 'b');
    await lsrLine(LogStore.ours(), machine, 'ours');
    const owner = await ownerOf(workspace);

    const count = (await actingAs(owner).getJson(lsrUrl(workspace, '/logs/deletion?service=umami-umami-1'))).assertOk().assertJsonPath('count', 2).json() as { upTo: number };

    (await actingAs(owner).deleteJson(lsrUrl(workspace), { service: 'umami-umami-1', up_to: count.upTo })).assertOk().assertJson({ deleted: 2, queued: false });

    expect(await (await LogStore.entries(workspace)).count()).toBe(0);
    expect(await countIn(workspace)).toBe(0);
    expect(await LogEntry.query().pluck('message')).toEqual(['ours']);
    const ours = (await db().selectFrom('log_counts').select((eb) => eb.fn.sum('n').as('n')).executeTakeFirst()) as { n: unknown };
    expect(Number(ours.n)).toEqual(1);
});

test('a background delete carries the workspace and runs on its store', async () => {
    const [workspace, machine] = await lsrSetup();
    await lsrLine(await LogStore.connection(workspace), machine, 'a');
    await lsrLine(LogStore.ours(), machine, 'ours');
    const upTo = Math.trunc(Number(await (await LogStore.entries(workspace)).max('id')));
    await LogStore.flush();

    await new DeleteLogLines(workspace.id, [machine.id], { service: 'umami-umami-1', level: null, q: null, since: null, ids: null }, upTo).handle();

    expect(await (await LogStore.entries(workspace)).count()).toBe(0);
    expect(await LogEntry.query().count()).toBe(1);
});

test("an own store that doesn't answer still opens the page, empty, and says why", async () => {
    const [workspace, machine, store] = await lsrSetup();
    await lsrLine(LogStore.ours(), machine, 'ours');
    await lsrBreak(store);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(lsrUrl(workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('logStore.external', true)
                .where('logStore.status', 'unreachable')
                .where('logStore.error', (error: string | null) => error !== null && error !== '')
                .has('lines', 0)
                .missing('histogram'),
        );
    (await reloadOnly(owner, lsrUrl(workspace), 'workspace/Logs', 'histogram')).assertInertia((page) =>
        page.where('histogram.buckets', (buckets: { lines: number }[]) => buckets.reduce((t, b) => t + b.lines, 0) === 0),
    );

    expect((await store.fresh())!.status).toBe('unreachable');
    expect((await store.fresh())!.last_error).not.toBeNull();

    (await actingAs(owner).getJson(lsrUrl(workspace, '/logs/feed?after=0'))).assertStatus(503).assertJsonPath('message', 'Can’t reach your log database right now. Try again in a minute.');
    (await actingAs(owner).getJson(lsrUrl(workspace, '/logs/deletion?service=umami-umami-1'))).assertStatus(503);
    (await actingAs(owner).deleteJson(lsrUrl(workspace), { service: 'umami-umami-1', up_to: 10 })).assertStatus(503);
    expect(await LogEntry.query().count()).toBe(1);
});

test('the page clears an old unreachable once the store answers', async () => {
    const [workspace, , store] = await lsrSetup();
    await store.forceFill({ status: 'unreachable', last_error: 'timed out' }).save();

    (await actingAs(await ownerOf(workspace)).get(lsrUrl(workspace))).assertInertia((page) => page.where('logStore.status', 'ok'));
    expect((await store.fresh())!.status).toBe('ok');
    expect((await store.fresh())!.last_error).toBeNull();
});

test("logs:prune prunes own stores that want it, skips those that don't, and gets past one that's down", async () => {
    const [pruned, prunedMachine] = await lsrSetup({ prune: true });
    const [kept, keptMachine] = await lsrSetup({ prune: false });
    const [, , downStore] = await lsrSetup({ prune: true });
    const old = now().subDays(400).getTimestampMs();
    await lsrLine(await LogStore.connection(pruned), prunedMachine, 'old', { logged_at: old });
    await lsrLine(await LogStore.connection(pruned), prunedMachine, 'new');
    await lsrLine(await LogStore.connection(kept), keptMachine, 'old', { logged_at: old });
    await lsrBreak(downStore);

    await artisan('logs:prune').assertSuccessful();
    await LogStore.flush();

    expect(await (await LogStore.entries(pruned)).pluck('message')).toEqual(['new']);
    expect(await countIn(pruned)).toBe(1);
    expect(await (await LogStore.entries(kept)).pluck('message')).toEqual(['old']);
    expect((await downStore.fresh())!.status).toBe('unreachable');
});

test('admin log volume never reads own stores, it counts them', async () => {
    const [, machine] = await lsrSetup();
    await lsrLine(LogStore.ours(), machine, 'ours');

    const summary = await LogVolume.summary();
    expect(summary.rows).toEqual([]);
    expect(summary.ownStorage).toBe(1);
});

test("search_logs reads the own store, and says so when it can't be reached", async () => {
    const [workspace, machine, store] = await lsrSetup();
    const key = await mcpKey(workspace);
    await lsrLine(await LogStore.connection(workspace), machine, 'ERROR from their database', { level: 'error' });
    await lsrLine(LogStore.ours(), machine, 'left in ours');

    const all = await mcpCall(workspace, key, 'search_logs');
    expect(all.error).toBe(false);
    expect((all.data as { entries: { message: string }[] }).entries.map((e) => e.message)).toEqual(['ERROR from their database']);
    expect(((await mcpCall(workspace, key, 'search_logs', { service: 'Umami' })).data as { entries: { message: string }[] }).entries.map((e) => e.message)).toEqual([
        'ERROR from their database',
    ]);

    await lsrBreak(store);
    const down = await mcpCall(workspace, key, 'search_logs');
    expect(down.error).toBe(true);
    expect(down.text).toContain('log database');
});
