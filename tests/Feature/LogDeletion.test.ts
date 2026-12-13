/** tests/Feature/LogDeletionTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import * as connections from '@/server/db/connections';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { DeleteLogLines } from '@/server/jobs/DeleteLogLines';
import { Activity } from '@/server/models/Activity';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { serializeObject, unserializeObject } from '@/server/queue/serialize';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { LogDeletion } from '@/server/support/Logs/LogDeletion';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function delMachine(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine];
}

async function delShip(machine: Machine, lines: Record<string, unknown>[]): Promise<void> {
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'logs', payload: { lines, dropped: 0 } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

function delLine(line: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { service: 'docker:aaa', name: 'umami-umami-1', ts: now().getTimestampMs(), stream: 'stdout', line, ...overrides };
}

function delUrl(workspace: Workspace, path = '/logs'): string {
    return workspace.url() + path;
}

const query = (filters: Record<string, string>) => new URLSearchParams(filters).toString();

beforeEach(() => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
});

test('the count matches what the filters show, and the delete takes exactly those', async () => {
    const [workspace, machine] = await delMachine();
    const minute = now().startOfMinute().getTimestampMs();
    await delShip(machine, [
        delLine('token=hunter2 leaked', { ts: minute + 1000 }),
        delLine('error: token=hunter2 again', { ts: minute + 2000 }),
        delLine('all fine', { ts: minute + 3000 }),
        delLine('old token=hunter2', { ts: now().subHours(3).getTimestampMs() }),
        delLine('nginx token=hunter2', { service: 'systemd:nginx.service', name: 'nginx.service', ts: minute + 4000 }),
    ]);
    const filters = { service: 'umami-umami-1', range: '1h', q: 'hunter2' };
    const owner = await ownerOf(workspace);

    const count = (await actingAs(owner).getJson(delUrl(workspace, `/logs/deletion?${query(filters)}`))).assertOk().assertJsonPath('count', 2).json() as {
        upTo: number;
        since: number;
    };

    await delShip(machine, [delLine('new token=hunter2', { ts: minute + 5000 })]);

    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, up_to: count.upTo, since: count.since })).assertOk().assertJson({ deleted: 2, queued: false });

    expect((await LogEntry.query().pluck<string>('message')).sort()).toEqual(['all fine', 'new token=hunter2', 'nginx token=hunter2', 'old token=hunter2']);

    const rows = (await db()
        .selectFrom('log_counts')
        .select(['level', 'n'])
        .where('machine_id', '=', machine.id)
        .where('minute', '=', minute)
        .where('service', '=', 'umami-umami-1')
        .execute()) as { level: string; n: number }[];
    expect(Object.fromEntries(rows.map((r) => [r.level, Number(r.n)]))).toEqual({ info: 2 });

    const activity = await Activity.query().where('action', 'service.logs_delete').sole();
    expect(activity.meta).toEqual({ count: 2, service: 'umami-umami-1', range: '1h', search: true });
    expect(Object.keys(activity.meta!)).toEqual(['count', 'service', 'range', 'search']);
    expect(JSON.stringify(activity.meta)).not.toContain('hunter2');
    expect(await ActivityLine.sentence(activity)).toContain('deleted log lines from Web One');
});

test('a queued SQLite deletion keeps the matching rules used when it was confirmed', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('one\\slash'), delLine('two\\\\slashes'), delLine('keep')]);
    const filters = { service: 'umami-umami-1', q: '\\' };
    const upTo = Number(await LogEntry.query().max('id'));

    // A worker can load an older job with no matching version in its scope.
    await new DeleteLogLines(workspace.id, [machine.id], { ...filters, ids: null, level: null, since: null }, upTo).handle();
    expect((await LogEntry.query().pluck<string>('message')).sort()).toEqual(['keep', 'one\\slash']);

    const owner = await ownerOf(workspace);
    (await actingAs(owner).getJson(delUrl(workspace, '/logs/deletion?' + query(filters) + '&literal=1'))).assertJsonPath('count', 1);
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, literal_up_to: upTo, literal: true })).assertJson({ deleted: 1 });
    expect(await LogEntry.query().pluck('message')).toEqual(['keep']);
});

test('old and new SQLite deletion dialogs confirm the exact text predicate they previewed', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('legacy\\path'), delLine('50% off'), delLine('keep')]);
    const filters = { service: 'umami-umami-1', q: '%' };
    const owner = await ownerOf(workspace);
    const preview = delUrl(workspace, '/logs/deletion?' + query(filters));
    const legacy = { upTo: Number(await LogEntry.query().max('id')) };
    expect(await LogDeletion.count([machine.id], { ...filters, ids: null, level: null, since: null }, legacy.upTo)).toBe(1);

    // A standalone search uses literal text. Unversioned confirmation requests cannot assume that.
    (await actingAs(owner).getJson(delUrl(workspace, '/logs/feed?' + query(filters)))).assertJsonCount(1, 'lines').assertJsonPath('lines.0.message', '50% off');
    for (const q of ['%', '_', '\\']) {
        (await actingAs(owner).getJson(delUrl(workspace, '/logs/deletion?' + query({ ...filters, q })))).assertConflict();
    }
    (await actingAs(owner).getJson(preview + '&ids[]=' + legacy.upTo)).assertOk().assertJsonPath('count', 1);
    const current = (await actingAs(owner).getJson(preview + '&literal=1')).assertOk()
        .assertJsonPath('count', 1).assertJsonPath('literal', true).json() as { upTo: number; literal: boolean };
    expect(current.upTo).toBe(legacy.upTo);

    // A literal confirmation cannot also be understood as an unversioned one.
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, up_to: current.upTo, literal: true })).assertUnprocessable().assertJsonValidationErrors('literal_up_to');
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, literal_up_to: current.upTo })).assertUnprocessable().assertJsonValidationErrors('up_to');

    // Both dialogs have the same count and cursor, but refer to different rows.
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, up_to: legacy.upTo })).assertJson({ deleted: 1 });
    expect((await LogEntry.query().pluck<string>('message')).sort()).toEqual(['50% off', 'keep']);
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, literal_up_to: current.upTo, literal: current.literal })).assertJson({ deleted: 1 });
    expect(await LogEntry.query().pluck('message')).toEqual(['keep']);
});

test('picked lines go, and a minute left empty leaves the chart', async () => {
    const [workspace, machine] = await delMachine();
    const minute = now().subMinutes(5).startOfMinute().getTimestampMs();
    await delShip(machine, [delLine('secret one', { ts: minute + 1000 }), delLine('panic: secret two', { ts: minute + 2000 }), delLine('keep me', { ts: now().getTimestampMs() })]);
    const ids = await LogEntry.query().where('message', 'like', '%secret%').pluck<number>('id');
    const owner = await ownerOf(workspace);

    const params = new URLSearchParams();
    for (const id of ids) params.append('ids[]', String(id));
    const count = (await actingAs(owner).getJson(delUrl(workspace, `/logs/deletion?${params.toString()}`))).assertJsonPath('count', 2).json() as { upTo: number };
    (await actingAs(owner).deleteJson(delUrl(workspace), { ids, up_to: count.upTo })).assertJson({ deleted: 2 });

    expect(await LogEntry.query().pluck('message')).toEqual(['keep me']);
    const left = (await db().selectFrom('log_counts').select((eb) => eb.fn.countAll().as('n')).where('minute', '=', minute).executeTakeFirst()) as { n: unknown };
    expect(Number(left.n)).toBe(0);
    expect((await Activity.query().where('action', 'service.logs_delete').sole()).meta).toEqual({ count: 2, selected: 2 });
});

test('another workspace’s lines can’t be picked', async () => {
    const [workspace] = await delMachine();
    const [, theirs] = await delMachine();
    await delShip(theirs, [delLine('not yours')]);
    const id = (await LogEntry.query().sole()).id;

    (await actingAs(await ownerOf(workspace)).deleteJson(delUrl(workspace), { ids: [id], up_to: id })).assertJson({ deleted: 0 });
    expect(await LogEntry.query().count()).toBe(1);
});

test('filters alone must narrow by time or service', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('a line')]);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).getJson(delUrl(workspace, '/logs/deletion?level=error'))).assertUnprocessable().assertJsonValidationErrors('scope');
    (await actingAs(owner).deleteJson(delUrl(workspace), { up_to: 999 })).assertUnprocessable().assertJsonValidationErrors('scope');
    (await actingAs(owner).deleteJson(delUrl(workspace), { range: '1h', up_to: 999 })).assertJsonValidationErrors('since');
    expect(await LogEntry.query().count()).toBe(1);
});

test('only people who manage machines can delete, or see the button', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('a line')]);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const owner = await ownerOf(workspace);

    (await actingAs(viewer).get(delUrl(workspace))).assertInertia((page) => page.where('canDelete', false));
    (await actingAs(owner).get(delUrl(workspace))).assertInertia((page) => page.where('canDelete', true));
    const literal = delUrl(workspace, '/logs?q=%25');
    (await actingAs(viewer).get(literal)).assertInertia((page) => page.where('canDelete', false).where('canDeleteLiteral', false));
    (await actingAs(owner).get(literal)).assertInertia((page) => page.where('canDelete', false).where('canDeleteLiteral', true));
    (await actingAs(viewer).getJson(delUrl(workspace, '/logs/deletion?range=1h'))).assertForbidden();
    (await actingAs(viewer).deleteJson(delUrl(workspace), { range: '1h', since: 0, up_to: 999 })).assertForbidden();
    expect(await LogEntry.query().count()).toBe(1);
});

test('a big delete runs in the background, in chunks', async () => {
    const [workspace, machine] = await delMachine();
    const nowMs = now().getTimestampMs();
    const rows = Array.from({ length: LogDeletion.SYNC_LIMIT + 1 }, (_, index) => {
        const i = index + 1;
        return { machine_id: machine.id, service_key: 'docker:aaa', service: 'umami-umami-1', logged_at: nowMs - i, level: 'info', stream: 'stdout', message: `line ${i}` };
    });
    for (let i = 0; i < rows.length; i += 1000) await LogEntry.query().insert(rows.slice(i, i + 1000));
    Queue.fake();

    const upTo = Math.trunc(Number(await LogEntry.query().max('id')));
    (await actingAs(await ownerOf(workspace)).deleteJson(delUrl(workspace), { service: 'umami-umami-1', up_to: upTo })).assertJson({
        deleted: LogDeletion.SYNC_LIMIT + 1,
        queued: true,
    });
    expect(await LogEntry.query().count()).toBe(LogDeletion.SYNC_LIMIT + 1);

    Queue.assertPushed(DeleteLogLines);
    for (const job of Queue.pushed(DeleteLogLines)) await job.handle();
    expect(await LogEntry.query().count()).toBe(0);
});

test('a literal SQLite job cannot be mistaken for an older delete by a previous worker', async () => {
    const [workspace, machine] = await delMachine();
    const filters = { service: 'umami-umami-1', q: '%' };
    const row = { machine_id: machine.id, service_key: 'docker:aaa', service: filters.service, logged_at: now().getTimestampMs(), level: 'info', stream: 'stdout' };
    const count = LogDeletion.SYNC_LIMIT + 1;
    const matches = Array.from({ length: count }, (_, i) => ({ ...row, message: '50% off ' + i }));
    for (let i = 0; i < count; i += 1000) await LogEntry.query().insert(matches.slice(i, i + 1000));
    await LogEntry.query().insert({ ...row, message: 'legacy\\path' });
    Queue.fake();
    const owner = await ownerOf(workspace);
    const preview = (await actingAs(owner).getJson(delUrl(workspace, '/logs/deletion?' + query(filters) + '&literal=1')))
        .assertJsonPath('count', count).json() as { upTo: number };
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, literal: true, literal_up_to: preview.upTo })).assertJson({ deleted: count, queued: true });

    Queue.assertNotPushed(DeleteLogLines);
    const name = 'App\\Jobs\\DeleteLiteralLogLines';
    Queue.assertPushed(name, 1);
    const queued = serializeObject(Queue.pushed(name)[0]);
    expect(queued.class).toBe(name);
    await (await unserializeObject<DeleteLogLines>(queued)).handle();
    expect(await LogEntry.query().pluck('message')).toEqual(['legacy\\path']);
});

test('an original tab cannot switch its SQLite cursor predicate between upgrade and rollback', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('50% off'), delLine('legacy\\path')]);
    const owner = await ownerOf(workspace);
    const filters = { service: 'umami-umami-1', q: '%' };
    const feed = delUrl(workspace, '/logs/feed?' + query(filters));
    for (const cursor of ['after=0', 'before=99999']) {
        (await actingAs(owner).getJson(feed + '&' + cursor)).assertOk().assertJsonCount(1, 'lines')
            .assertJsonPath('lines.0.message', 'legacy\\path').assertJsonMissingPath('literal');
        (await actingAs(owner).getJson(feed + '&' + cursor + '&literal=1')).assertOk().assertJsonCount(1, 'lines')
            .assertJsonPath('lines.0.message', '50% off').assertJsonPath('literal', true);
    }
    const upTo = Number(await LogEntry.query().max('id'));
    // The old release can only execute an unversioned confirmation.
    (await actingAs(owner).deleteJson(delUrl(workspace), { ...filters, up_to: upTo })).assertJson({ deleted: 1 });
    expect(await LogEntry.query().pluck('message')).toEqual(['50% off']);
});

test('unmarked Inertia visits with an ambiguous search reload the matching assets', async () => {
    const [workspace, machine] = await delMachine();
    await delShip(machine, [delLine('50% off'), delLine('legacy\\path')]);
    const owner = await ownerOf(workspace);
    const url = delUrl(workspace, '/logs?q=%25');
    const version = (await actingAs(owner).get(url)).inertiaPage().version;
    const headers = { 'X-Inertia': 'true', 'X-Inertia-Version': String(version ?? '') };
    for (const partial of [{}, { 'X-Inertia-Partial-Component': 'workspace/Logs', 'X-Inertia-Partial-Data': 'lines,filters' }] as Record<string, string>[]) {
        (await actingAs(owner).get(url, { ...headers, ...partial })).assertConflict().assertHeader('X-Inertia-Location');
        (await actingAs(owner).get(url, { ...headers, ...partial, 'X-Log-Literal': '1' })).assertOk()
            .assertJsonCount(1, 'props.lines').assertJsonPath('props.lines.0.message', '50% off').assertJsonPath('props.filters.literalSearch', true)
            .assertJsonPath('props.canDelete', false);
    }
});

test.each(['pgsql', 'mysql'] as const)('original %s tabs keep deletion on compatible filters', async (driver) => {
    const [workspace] = await delMachine();
    const owner = await ownerOf(workspace);
    const url = delUrl(workspace, '/logs?q=request_id');
    const version = (await actingAs(owner).get(url)).inertiaPage().version;
    // Only request the flags. No log SQL should run against the simulated driver.
    const active = vi.spyOn(connections, 'connectionDriver').mockReturnValue(driver);
    try {
        (await actingAs(owner).get(url, {
            'X-Inertia': 'true', 'X-Inertia-Version': String(version ?? ''),
            'X-Inertia-Partial-Component': 'workspace/Logs', 'X-Inertia-Partial-Data': 'canDelete,canDeleteLiteral',
        })).assertOk().assertJsonPath('props.canDelete', true).assertJsonPath('props.canDeleteLiteral', true).assertJsonMissingPath('props.lines');
    } finally {
        active.mockRestore();
    }
});
