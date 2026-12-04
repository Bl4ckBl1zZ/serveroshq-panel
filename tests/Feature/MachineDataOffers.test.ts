/** tests/Feature/MachineDataOffersTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, ownLogStore, matchArray } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { ClearMachineData } from '@/server/jobs/ClearMachineData';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { LogBuffer } from '@/server/support/Logs/LogBuffer';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { LogStore } from '@/server/support/Logs/LogStore';
import { MachineDataEraser } from '@/server/support/Machines/MachineDataEraser';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });
});

async function offerMachine(workspace: Workspace, name = 'web-1'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({ uid: crypto.randomUUID(), certificate_serial: 'serial-' + name, daemon_version: 'v0.1.1-pre.22', connected_at: now().subDay(), last_seen_at: now() })
        .save();

    return (await machine.fresh())!;
}

async function offerLogs(machine: Machine, service: string, lines: number): Promise<void> {
    const ms = now().getTimestampMs();
    const all = Array.from({ length: lines }, (_, i) => i + 1);
    for (let at = 0; at < all.length; at += 500) {
        await (await LogStore.entries(machine.workspace_id)).insert(
            all.slice(at, at + 500).map((i) => ({
                machine_id: machine.id,
                service_key: 'docker:' + service,
                service,
                logged_at: ms - i * 1000,
                level: 'info',
                stream: 'stdout',
                message: `${service} ${i}`,
            })),
        );
    }
    const minute = ms - (ms % 60_000);
    await (await LogStore.counts(machine.workspace_id))
        .insertInto('log_counts')
        .values([
            { machine_id: machine.id, minute, service, level: 'info', n: lines - 1 },
            { machine_id: machine.id, minute: minute - 2 * 86_400_000, service, level: 'info', n: 1 },
        ])
        .execute();
}

function offerUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url() + '/machines/' + machine.id + '/' + path;
}

async function offerLines(machine: Machine, service: string | null = null): Promise<number> {
    const query = (await LogStore.entries(machine.workspace_id)).where('machine_id', machine.id);
    if (service !== null) query.where('service', service);
    return query.count();
}

async function countRows(workspace: Workspace, machineId: number, service: string | null = null): Promise<{ service: string }[]> {
    let query = (await LogStore.counts(workspace)).selectFrom('log_counts').where('machine_id', '=', machineId);
    if (service !== null) query = query.where('service', '=', service);
    return (await query.select('service').execute()) as { service: string }[];
}

async function connectionOf(machine: Machine): Promise<string> {
    return JSON.stringify((await machine.fresh())!.only(['uid', 'certificate_serial', 'connected_at', 'last_seen_at']));
}

const skip = (machine: Machine, services: string[]) => machine.forceFill({ log_skip: { services, patterns: [] } }).save();

test('skip globs match service names the way the daemon does', () => {
    expect(LogSkipRules.matchesService('ptero-*', 'ptero-abc')).toBe(true);
    expect(LogSkipRules.matchesService('Wings', '/wings')).toBe(true);
    expect(LogSkipRules.matchesService('nginx', 'nginx.service')).toBe(true);
    expect(LogSkipRules.matchesService('*b*', 'abc')).toBe(true);
    expect(LogSkipRules.matchesService('a*c', 'ab')).toBe(false);
    expect(LogSkipRules.matchesService('abc', 'abcd')).toBe(false);
    expect(LogSkipRules.matchesService('*', '')).toBe(true);
});

test('adding service skip rules offers the matching services and their line counts', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await offerLogs(machine, 'ptero-1', 30);
    await offerLogs(machine, 'ptero-2', 10);
    await offerLogs(machine, 'wings', 8);
    await offerLogs(machine, 'nginx', 5);

    (await actingAs(await ownerOf(workspace)).put(offerUrl(workspace, machine, 'log-skip'), { services: ['ptero-*', 'wings', 'redis'], patterns: [] }))
        .assertSessionHasNoErrors()
        .assertInertiaFlash('logSkipOffer', {
            services: [
                { service: 'ptero-1', lines: 30 },
                { service: 'ptero-2', lines: 10 },
                { service: 'wings', lines: 8 },
            ],
            lines: 48,
            patterns: false,
        });
});

test('only newly added globs count, and unchanged or removed rules offer nothing', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await skip(machine, ['wings']);
    await offerLogs(machine, 'wings', 8);
    await offerLogs(machine, 'ptero-1', 4);
    const url = offerUrl(workspace, machine, 'log-skip');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).flushSession().put(url, { services: ['wings', 'ptero-*'], patterns: [] })).assertInertiaFlash('logSkipOffer.services', [{ service: 'ptero-1', lines: 4 }]);

    (await actingAs(owner).flushSession().put(url, { services: ['wings', 'ptero-*'], patterns: [] })).assertInertiaFlashMissing('logSkipOffer');
    (await actingAs(owner).flushSession().put(url, { services: ['wings'], patterns: [] })).assertInertiaFlashMissing('logSkipOffer');
    (await actingAs(owner).flushSession().put(url, { services: ['WINGS'], patterns: [] })).assertInertiaFlashMissing('logSkipOffer');
});

test('a new line pattern only says past matches stay', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await offerLogs(machine, 'shop', 5);

    (await actingAs(await ownerOf(workspace)).put(offerUrl(workspace, machine, 'log-skip'), { services: [], patterns: [{ service: null, pattern: 'password=\\S+' }] })).assertInertiaFlash(
        'logSkipOffer',
        { services: [], lines: 0, patterns: true },
    );

    expect(await offerLines(machine)).toBe(5);
});

test('deleting skipped services removes only their lines and counts on that machine', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const web = await offerMachine(workspace, 'web-1');
    const db = await offerMachine(workspace, 'db-1');
    await skip(web, ['ptero-*', 'wings']);
    for (const machine of [web, db]) {
        await offerLogs(machine, 'ptero-1', 30);
        await offerLogs(machine, 'wings', 8);
        await offerLogs(machine, 'nginx', 5);
    }
    const connection = await connectionOf(web);
    Http.fake({ '*': Http.response({ ok: true }) });

    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, web, 'collected-data/skipped-services'), { services: ['ptero-1', 'wings', 'nginx'] })).assertRedirect().assertSessionHasNoErrors();

    expect(await offerLines(web, 'ptero-1')).toBe(0);
    expect(await offerLines(web, 'wings')).toBe(0);
    expect(await offerLines(web, 'nginx')).toBe(5);
    expect([...new Set((await countRows(workspace, web.id)).map((row) => row.service))]).toStrictEqual(['nginx']);
    expect(await offerLines(db)).toBe(43);
    expect(await countRows(workspace, db.id)).toHaveLength(6);
    expect(await connectionOf(web)).toEqual(connection);
    Http.assertNothingSent();

    const activity = await Activity.query().where('action', 'machine.data_clear').sole();
    expect(activity.machine_id).toBe(web.id);
    expect(activity.meta).toStrictEqual({ logs: 38, skipped_services: 2 });
    const line = ActivityLine.describe(activity, false);
    expect(line.verb).toBe('deleted logs from 2 skipped services on');
    expect(line.subject).toBe('web-1');
    expect(line.after).toBe('38 log lines');
    matchArray(await MachineDataEraser.status(web), { state: 'done', kinds: ['logs'], counts: { logs: 38 }, services: ['ptero-1', 'wings'] });
});

test('deleting one skipped service log line uses a singular toast', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await skip(machine, ['wings']);
    await offerLogs(machine, 'wings', 1);

    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, machine, 'collected-data/skipped-services'), { services: ['wings'] }))
        .assertRedirect()
        .assertSessionHasNoErrors()
        .assertInertiaFlash('toast.message', 'Deleted 1 line from skipped services on web-1.');
});

test('services the machine doesn’t skip can’t be deleted this way', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await offerLogs(machine, 'nginx', 5);

    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, machine, 'collected-data/skipped-services'), { services: ['nginx'] })).assertSessionHasErrors('services');

    expect(await offerLines(machine)).toBe(5);
    expect(await Activity.query().where('action', 'machine.data_clear').exists()).toBe(false);
});

test('a workspace with its own log store has skipped services deleted there, buffered lines too', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await ownLogStore(workspace);
    const machine = await offerMachine(workspace);
    const other = await offerMachine(workspace, 'db-1');
    await skip(machine, ['wings']);
    await offerLogs(machine, 'wings', 6);
    await offerLogs(machine, 'shop', 3);
    await offerLogs(other, 'wings', 2);
    const row = (m: Machine, service: string) => ({ machine_id: m.id, service_key: 'docker:' + service, service, logged_at: 1, level: 'info', stream: 'stdout', message: 'waiting' });
    await LogBuffer.push(workspace.id, [row(machine, 'wings'), row(machine, 'shop'), row(other, 'wings')] as never);

    expect(await LogStore.isExternal(workspace)).toBe(true);

    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, machine, 'collected-data/skipped-services'), { services: ['wings'] })).assertSessionHasNoErrors();

    expect(await offerLines(machine, 'wings')).toBe(0);
    expect(await offerLines(machine, 'shop')).toBe(3);
    expect(await offerLines(other, 'wings')).toBe(2);
    expect(await countRows(workspace, machine.id, 'wings')).toHaveLength(0);
    expect(await LogBuffer.size(workspace.id)).toBe(2);
    expect((await Activity.query().where('action', 'machine.data_clear').sole()).meta).toStrictEqual({ logs: 7, skipped_services: 1 });
});

test('deleting skipped services past the limit runs in the background', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await skip(machine, ['wings']);
    await offerLogs(machine, 'wings', 10);
    await (await LogStore.counts(workspace))
        .updateTable('log_counts')
        .set({ n: MachineDataEraser.SYNC_LIMIT })
        .where('machine_id', '=', machine.id)
        .where('service', '=', 'wings')
        .where('n', '=', 9)
        .execute();

    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, machine, 'collected-data/skipped-services'), { services: ['wings'] })).assertSessionHasNoErrors();

    Queue.assertPushed(
        ClearMachineData,
        (job: ClearMachineData) => job.machineId === machine.id && JSON.stringify(job.services) === '["wings"]' && JSON.stringify(job.kinds) === '["logs"]' && !job.rescan,
    );
    expect(await offerLines(machine)).toBe(10);
    expect((await MachineDataEraser.status(machine))!.state).toBe('queued');
    expect((await Activity.query().where('action', 'machine.data_clear').sole()).meta).toStrictEqual({ logs: MachineDataEraser.SYNC_LIMIT + 1, queued: true, skipped_services: 1 });

    const [job] = Queue.pushed<ClearMachineData>(ClearMachineData);
    await job.handle(MachineDataEraser.make());
    expect(await offerLines(machine)).toBe(0);
    matchArray(await MachineDataEraser.status(machine), { state: 'done', counts: { logs: 10 }, services: ['wings'] });
});

test('turning logs off in a policy can delete what its machines already sent, when asked', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await offerLogs(machine, 'shop', 12);
    const policy = await MachinePolicies.defaultFor(workspace);
    const url = workspace.url() + '/settings/machine-policies/' + policy.id;
    const settings = { name: 'Default', ...policy.settings() };
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(url, { ...settings, logs: false })).assertSessionHasNoErrors();
    Queue.assertNotPushed(ClearMachineData);

    await actingAs(owner).put(url, { ...settings, logs: true });
    (await actingAs(owner).put(url, { ...settings, logs: false, clear_logs: true })).assertSessionHasNoErrors();
    Queue.assertPushed(ClearMachineData, (job: ClearMachineData) => job.machineId === machine.id && JSON.stringify(job.kinds) === '["logs"]' && !job.rescan);

    await Queue.pushed<ClearMachineData>(ClearMachineData)[0].handle(MachineDataEraser.make());
    expect(await offerLines(machine)).toBe(0);

    await actingAs(owner).put(url, { ...settings, logs: true, log_ip_masking: 'partial', clear_logs: true });
    expect(Queue.pushed(ClearMachineData)).toHaveLength(2);
    await actingAs(owner).put(url, { ...settings, logs: true, log_ip_masking: 'hash', clear_logs: true });
    expect(Queue.pushed(ClearMachineData)).toHaveLength(2);
});

test('only people who manage machines can delete skipped services’ logs', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await offerMachine(workspace);
    await skip(machine, ['wings']);
    await offerLogs(machine, 'wings', 4);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const theirs = await offerMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create(), 'theirs');
    await skip(theirs, ['wings']);
    await offerLogs(theirs, 'wings', 4);

    (await actingAs(viewer).post(offerUrl(workspace, machine, 'collected-data/skipped-services'), { services: ['wings'] })).assertForbidden();
    (await actingAs(viewer).put(offerUrl(workspace, machine, 'log-skip'), { services: ['wings', 'x'], patterns: [] })).assertForbidden();
    (await actingAs(await ownerOf(workspace)).post(offerUrl(workspace, theirs, 'collected-data/skipped-services'), { services: ['wings'] })).assertNotFound();

    expect(await offerLines(machine)).toBe(4);
    expect(await offerLines(theirs)).toBe(4);
});

test('forFeature knows what the log switches offer', () => {
    expect(MachineDataEraser.forFeature('log_skip')).toStrictEqual(['logs']);
    expect(MachineDataEraser.forFeature('ip_masking')).toStrictEqual(['logs']);
});
