/** tests/Feature/LogDeletionTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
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
