/** tests/Feature/LogStoreIngestTest.php */
import crypto from 'node:crypto';
import { tmpdir } from 'node:os';
import { beforeEach, expect, test } from 'vitest';
import { purgeConnection } from '@/server/db/connections';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogBuffer } from '@/server/support/Logs/LogBuffer';
import type { LogRow } from '@/server/support/Logs/LogIngest';
import { LogQuota } from '@/server/support/Logs/LogQuota';
import { LogStore } from '@/server/support/Logs/LogStore';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { artisan } from '@/server/console/kernel';
import { config, ownLogStore, postJson } from '@tests/harness';

beforeEach(() => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
});

async function lsiMachine(): Promise<[Workspace, Machine, WorkspaceLogStore]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, await ownLogStore(workspace)];
}

async function lsiShip(machine: Machine, messages: string[]): Promise<void> {
    const lines = messages.map((message) => ({ service: 'docker:aaa', name: 'web', ts: now().getTimestampMs(), stream: 'stdout', line: message }));

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'logs', payload: { lines, dropped: 0 } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

async function lsiBreak(store: WorkspaceLogStore): Promise<string> {
    const path = store.database;
    await lsiMove(store, `${tmpdir()}/serveros-missing-${Str.random(8)}/logs.sqlite`);

    return path;
}

async function lsiMove(store: WorkspaceLogStore, path: string): Promise<void> {
    await store.forceFill({ database: path }).save();
    await purgeConnection(`logs_ws_${store.workspace_id}`);
    await LogStore.flush();
}

function lsiRow(machineId: number, message: string): LogRow {
    return { machine_id: machineId, service_key: 'docker:aaa', service: 'web', logged_at: 1, level: 'info', stream: 'stdout', message };
}

const sumN = async (workspace: Workspace): Promise<number> =>
    Math.trunc(Number(((await (await LogStore.counts(workspace)).selectFrom('log_counts').select((eb) => eb.fn.sum('n').as('n')).executeTakeFirst()) as { n: unknown }).n ?? 0));
const ourCounts = async (): Promise<number> => Number(((await db().selectFrom('log_counts').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()) as { n: unknown }).n);

test("lines and their counts land in the workspace's own store, not ours", async () => {
    const [workspace, machine, store] = await lsiMachine();

    await lsiShip(machine, ['one', 'two']);

    expect(await (await LogStore.entries(workspace)).pluck('message')).toEqual(['one', 'two']);
    expect(await sumN(workspace)).toBe(2);
    expect(await LogEntry.query().count()).toBe(0);
    expect(await ourCounts()).toBe(0);
    expect((await store.fresh())!.status).toBe('ok');
    expect((await store.fresh())!.last_ok_at).not.toBeNull();
});

test("the daily allowance doesn't apply to a workspace with its own store", async () => {
    const [workspace, machine] = await lsiMachine();
    await Cache.put(`log-quota:${workspace.id}:${now().format('Ymd')}:kept`, workspace.logLinesPerDay(), now().addDay());

    await lsiShip(machine, ['one', 'two', 'three']);

    expect(await (await LogStore.entries(workspace)).count()).toBe(3);
    expect(await LogQuota.today(workspace)).toMatchObject({ exempt: true, dropped: 0, kept: workspace.logLinesPerDay() });
});

test('an unreachable store gets its lines buffered, never written to ours', async () => {
    const [workspace, machine, store] = await lsiMachine();
    await lsiBreak(store);

    await lsiShip(machine, ['one', 'two']);
    await lsiShip(machine, ['three']);

    expect(await LogBuffer.size(workspace.id)).toBe(3);
    expect(await LogEntry.query().count()).toBe(0);
    expect(await ourCounts()).toBe(0);
    expect((await store.fresh())!.status).toBe('unreachable');
    expect((await store.fresh())!.last_error).not.toBeNull();
});

test('buffered lines are delivered once the store works again', async () => {
    const [workspace, machine, store] = await lsiMachine();
    const path = await lsiBreak(store);
    await lsiShip(machine, ['one', 'two']);

    await artisan('logs:flush-buffers').assertSuccessful();
    expect(await LogBuffer.size(workspace.id)).toBe(2);

    await lsiMove(store, path);
    await artisan('logs:flush-buffers').assertSuccessful();

    expect(await LogBuffer.size(workspace.id)).toBe(0);
    expect(await (await LogStore.entries(workspace)).pluck('message')).toEqual(['one', 'two']);
    expect(await sumN(workspace)).toBe(2);
    expect((await store.fresh())!.status).toBe('ok');
    expect((await store.fresh())!.last_error).toBeNull();

    await lsiShip(machine, ['three']);
    expect(await (await LogStore.entries(workspace)).count()).toBe(3);
});

test('the buffer drops its oldest lines past the cap, and counts them', async () => {
    const rows = Array.from({ length: LogBuffer.CAP }, (_, i) => lsiRow(1, `line ${i + 1}`));
    for (let i = 0; i < rows.length; i += 700) await LogBuffer.push(99, rows.slice(i, i + 700));
    await LogBuffer.push(99, [lsiRow(1, 'newest one'), lsiRow(1, 'newest two')]);

    expect(await LogBuffer.size(99)).toBe(LogBuffer.CAP);
    expect(await LogBuffer.dropped(99)).toBe(2);
    expect((await LogBuffer.take(99, 2)).map((row) => row.message)).toEqual(['line 3', 'line 4']);

    await LogBuffer.restore(99, [lsiRow(1, 'back')]);
    expect((await LogBuffer.take(99, 1))[0].message).toBe('back');

    const rest = await LogBuffer.take(99, LogBuffer.CAP);
    expect(rest).toHaveLength(LogBuffer.CAP - 2);
    expect(rest[rest.length - 1].message).toBe('newest two');
    expect(await LogBuffer.size(99)).toBe(0);
});
