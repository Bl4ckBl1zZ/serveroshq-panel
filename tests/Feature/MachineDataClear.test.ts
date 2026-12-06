/** tests/Feature/MachineDataClearTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, ownLogStore, matchArray } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { withQueryLog } from '@tests/Support/logs/queryLog';
import { Plan } from '@/server/enums/Plan';
import { ClearMachineData } from '@/server/jobs/ClearMachineData';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import { Monitor } from '@/server/models/Monitor';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { LogBuffer } from '@/server/support/Logs/LogBuffer';
import { LogStore } from '@/server/support/Logs/LogStore';
import { MachineDataEraser } from '@/server/support/Machines/MachineDataEraser';

type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function clearDataUrl(workspace: Workspace, machine: Machine | null = null): string {
    return workspace.url() + '/machines/' + (machine === null ? '' : machine.id + '/') + 'collected-data';
}

async function clearDataLogs(machine: Machine, lines: number): Promise<void> {
    const ms = now().getTimestampMs();
    const all = Array.from({ length: lines }, (_, i) => i + 1);
    for (let at = 0; at < all.length; at += 500) {
        await (await LogStore.entries(machine.workspace_id)).insert(
            all.slice(at, at + 500).map((i) => ({
                machine_id: machine.id,
                service_key: 'docker:aaa',
                service: 'shop',
                logged_at: ms - i * 60_000,
                level: 'info',
                stream: 'stdout',
                message: `line ${i}`,
            })),
        );
    }
    for (const daysAgo of [0, 1, 3]) {
        await (await LogStore.counts(machine.workspace_id))
            .insertInto('log_counts')
            .values({ machine_id: machine.id, minute: ms - (ms % 60_000) - daysAgo * 86_400_000, service: 'shop', level: 'info', n: daysAgo === 0 ? lines : 1 })
            .execute();
    }
}

async function clearDataMachine(workspace: Workspace, name = 'web-1', lines = 5): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            certificate_serial: 'serial-' + name,
            daemon_version: 'v0.2.0',
            connected_at: now().subDay(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().subMinutes(5).getTimestamp(),
                complete: true,
                listeners: [{ port: 80 }, { port: 5432 }],
                firewall: { active: true },
                services: [
                    { key: 'docker:aaa', name: 'shop', kind: 'app', status: 'running', details: { managed: 'true' } },
                    { key: 'docker:bbb', name: 'postgres', kind: 'database', status: 'running', details: [] },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', status: 'running', details: [] },
                ],
            },
            inventory_scanned_at: now().subMinutes(5),
            services_count: 3,
            service_stats: { 'docker:aaa': { cpu: 1 }, 'docker:bbb': { cpu: 2 } },
            service_labels: { 'docker:bbb': 'Main database' },
            hidden_services: ['systemd:nginx.service'],
            app_settings: { shop: { snapshot_before: false } },
        })
        .save();

    await clearDataLogs(machine, lines);
    await MachineSample.query().insert([
        { machine_id: machine.id, ts: now().subHour().getTimestamp(), samples: 1, cpu: 10 },
        { machine_id: machine.id, ts: now().subMinutes(30).getTimestamp(), samples: 1, cpu: 20 },
    ]);
    await ServiceSample.query().insert({ machine_id: machine.id, service: 'docker:aaa', ts: now().getTimestamp(), cpu: 1 });

    return (await machine.fresh())!;
}

async function clearDataConnection(machine: Machine): Promise<string> {
    return JSON.stringify((await machine.fresh())!.only(['uid', 'certificate_serial', 'daemon_version', 'connected_at', 'disconnected_at', 'last_seen_at']));
}

const entries = async (workspace: Workspace | number, machineId: number) => (await LogStore.entries(workspace)).where('machine_id', machineId).count();
const counts = async (workspace: Workspace | number, machineId: number) =>
    Number(
        (
            (await (await LogStore.counts(workspace))
                .selectFrom('log_counts')
                .where('machine_id', '=', machineId)
                .select((eb) => eb.fn.countAll().as('n'))
                .executeTakeFirst()) as { n: unknown }
        ).n,
    );
const services = (machine: Machine): Bag[] => ((machine.inventory as Bag).services ?? []) as Bag[];
const sole = (action: string) => Activity.query().where('action', action).sole();

test('clearing logs deletes only that machine’s lines and counts, and records it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await clearDataMachine(workspace, 'web-1');
    const db = await clearDataMachine(workspace, 'db-1');
    const connection = await clearDataConnection(web);

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, web), { kinds: ['logs'] })).assertRedirect();

    expect(await entries(workspace, web.id)).toBe(0);
    expect(await counts(workspace, web.id)).toBe(0);
    expect(await entries(workspace, db.id)).toBe(5);
    expect(await counts(workspace, db.id)).toBe(3);
    expect(await MachineSample.query().where('machine_id', web.id).count()).toBe(2);
    expect(services((await web.fresh())!)).toHaveLength(3);
    expect(await clearDataConnection(web)).toEqual(connection);

    const activity = await sole('machine.data_clear');
    expect(activity.machine_id).toBe(web.id);
    expect(activity.subject).toBe('web-1');
    expect(activity.meta).toStrictEqual({ logs: 5 });
    matchArray(await MachineDataEraser.status(web), { state: 'done', kinds: ['logs'], counts: { logs: 5 } });
});

test('clearing usage history deletes that machine’s machine and service samples only', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await clearDataMachine(workspace, 'web-1');
    const db = await clearDataMachine(workspace, 'db-1');

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, web), { kinds: ['metrics'] })).assertRedirect();

    expect(await MachineSample.query().where('machine_id', web.id).count()).toBe(0);
    expect(await ServiceSample.query().where('machine_id', web.id).count()).toBe(0);
    expect(await MachineSample.query().where('machine_id', db.id).count()).toBe(2);
    expect(await ServiceSample.query().where('machine_id', db.id).count()).toBe(1);
    expect(await entries(workspace, web.id)).toBe(5);
    expect((await sole('machine.data_clear')).meta).toStrictEqual({ metrics: 3 });
});

test('clearing services forgets what discovery found but keeps what people set up', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await clearDataMachine(workspace, 'web-1');
    const db = await clearDataMachine(workspace, 'db-1');
    const group = await ServiceGroup.query().forceCreate({ workspace_id: workspace.id, name: 'Data', services: [ServiceGroup.serviceRef(web.id, 'docker:bbb')] });
    const monitor = await Monitor.query().forceCreate({ workspace_id: workspace.id, machine_id: web.id, name: 'site', type: 'http', url: 'https://example.com', interval_seconds: 60, timeout_seconds: 10 });
    const backup = await Backup.query().forceCreate({ machine_id: web.id, service: 'docker:aaa', service_name: 'shop', trigger: 'manual', state: 'succeeded' });
    const deploy = await DaemonJob.query().forceCreate({ id: crypto.randomUUID(), machine_id: web.id, kind: 'deploy', state: 'succeeded' });
    const connection = await clearDataConnection(web);

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, web), { kinds: ['services'] })).assertRedirect();

    await web.refresh();
    const inventory = web.inventory as Bag;
    expect(services(web).map((s) => s.key)).toStrictEqual(['docker:aaa']);
    expect(inventory.listeners).toStrictEqual([]);
    expect(inventory).not.toHaveProperty('firewall');
    expect(web.inventory_scanned_at).toBeNull();
    expect(web.services_count).toBe(1);
    expect(web.service_stats).toStrictEqual({ 'docker:aaa': { cpu: 1 } });
    expect(web.service_labels).toStrictEqual({ 'docker:bbb': 'Main database' });
    expect(web.hidden_services).toStrictEqual(['systemd:nginx.service']);
    expect(web.app_settings).toStrictEqual({ shop: { snapshot_before: false } });
    expect(await group.fresh()).not.toBeNull();
    expect(await monitor.fresh()).not.toBeNull();
    expect(await backup.fresh()).not.toBeNull();
    expect(await deploy.fresh()).not.toBeNull();
    expect(web.rescan_wanted_at).not.toBeNull();
    expect(await clearDataConnection(web)).toEqual(connection);
    expect(services((await db.fresh())!)).toHaveLength(3);
    expect((await sole('machine.data_clear')).meta).toStrictEqual({ services: 2 });
});

test('a version of an app ServerOS deployed counts as set up, even without the managed label', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    await DaemonJob.query().forceCreate({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        state: 'succeeded',
        service: 'blog',
        command: { job: { repo: 'https://github.com/acme/blog', commit: 'aaaaaaaaaaaa1111' } },
    });
    await machine
        .forceFill({
            inventory: {
                ...(machine.inventory as Bag),
                services: [...services(machine), { key: 'docker:ccc', name: 'serveros-blog-aaaaaaaaaaaa', kind: 'app', status: 'running', details: [] }],
            },
        })
        .save();

    await MachineDataEraser.make().clear((await Machine.query().find(machine.id))!, ['services']);

    expect(services((await machine.fresh())!).map((s) => s.key)).toStrictEqual(['docker:aaa', 'docker:ccc']);
});

test('the machine stays connected: no disconnect and only a rescan is sent', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await clearDataMachine(workspace);
    const connection = await clearDataConnection(machine);

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, machine), { kinds: ['logs', 'metrics', 'services'], confirm: 'web-1' })).assertRedirect();

    expect(await clearDataConnection(machine)).toEqual(connection);
    expect(await DaemonJob.query().where('machine_id', machine.id).pluck('kind')).toStrictEqual(['discover']);
    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
    Http.assertNotSent((request) => request.url().endsWith('/control') && ((request.data().control as Bag | undefined)?.type ?? null) !== 'reconfigure');
    Http.assertNotSent((request) => request.url().includes('disconnect') || request.url().includes('certificate'));
});

test('a workspace with its own log store is cleared there, buffered lines too', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await ownLogStore(workspace);
    const web = await clearDataMachine(workspace, 'web-1');
    const db = await clearDataMachine(workspace, 'db-1');
    const row = (m: Machine) => ({ machine_id: m.id, service_key: 'docker:aaa', service: 'shop', logged_at: 1, level: 'info', stream: 'stdout', message: 'waiting' });
    await LogBuffer.push(workspace.id, [row(web), row(db), row(web)] as never);

    expect(await LogStore.isExternal(workspace)).toBe(true);
    expect(await entries(workspace, web.id)).toBe(5);

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, web), { kinds: ['logs'] })).assertRedirect();

    expect(await entries(workspace, web.id)).toBe(0);
    expect(await counts(workspace, web.id)).toBe(0);
    expect(await entries(workspace, db.id)).toBe(5);
    expect(await LogBuffer.size(workspace.id)).toBe(1);
    expect((await LogBuffer.take(workspace.id, 10))[0].machine_id).toBe(db.id);
    expect((await sole('machine.data_clear')).meta).toStrictEqual({ logs: 7 });
});

test('logs are deleted in chunks, a few thousand lines at a time', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace, 'web-1', 4500);
    const other = await clearDataMachine(workspace, 'db-1', 10);

    expect(await MachineDataEraser.make().estimate(machine, ['logs'])).toStrictEqual({ logs: 4502 });
    expect(MachineDataEraser.CHUNK).toBeLessThan(4500);

    const { result, queries } = await withQueryLog(() => MachineDataEraser.make().clear(machine, ['logs']));
    expect(result).toStrictEqual({ logs: 4500 });
    const deletes = queries.filter((q) => q.startsWith('delete from "log_entries"')).length;

    expect(deletes).toBe(3);
    expect(await entries(workspace, machine.id)).toBe(0);
    expect(await entries(workspace, other.id)).toBe(10);
});

test('a clear past the limit runs in the background and is recorded as going', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace, 'web-1', MachineDataEraser.SYNC_LIMIT + 100);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(clearDataUrl(workspace, machine), { kinds: ['logs'] })).assertRedirect();

    Queue.assertPushed(ClearMachineData, (job: ClearMachineData) => job.machineId === machine.id && JSON.stringify(job.kinds) === JSON.stringify(['logs']) && job.userId === owner.id);
    expect((await MachineDataEraser.status(machine))!.state).toBe('queued');
    expect((await sole('machine.data_clear')).meta).toStrictEqual({ logs: MachineDataEraser.SYNC_LIMIT + 102, queued: true });
    expect(await entries(workspace, machine.id)).toBe(MachineDataEraser.SYNC_LIMIT + 100);
});

test('the job clears, reports its state, and is safe to run again', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace, 'web-1', 2500);

    await new ClearMachineData(machine.id, ['logs', 'metrics'], (await ownerOf(workspace)).id).handle(MachineDataEraser.make());
    matchArray(await MachineDataEraser.status(machine), { state: 'done', counts: { logs: 2500, metrics: 3 } });
    expect(await entries(workspace, machine.id)).toBe(0);

    await new ClearMachineData(machine.id, ['logs'], null).handle(MachineDataEraser.make());
    matchArray(await MachineDataEraser.status(machine), { state: 'done', counts: { logs: 0 } });
});

test('clearing everything needs the machine’s name typed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(clearDataUrl(workspace, machine), { kinds: ['logs', 'metrics', 'services'], confirm: 'web' })).assertSessionHasErrors('confirm');

    expect(await entries(workspace, machine.id)).toBe(5);
    expect(await Activity.query().where('action', 'machine.data_clear').exists()).toBe(false);

    (await actingAs(owner).post(clearDataUrl(workspace, machine), { kinds: ['logs', 'metrics', 'services'], confirm: 'web-1' })).assertSessionHasNoErrors();

    expect((await sole('machine.data_clear')).meta).toStrictEqual({ logs: 5, metrics: 3, services: 2 });
});

test('viewers can’t clear, and nobody can clear another workspace’s machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const other = await clearDataMachine(await WorkspaceFactory.new().create(), 'theirs');
    const owner = await ownerOf(workspace);

    (await actingAs(viewer).post(clearDataUrl(workspace, machine), { kinds: ['logs'] })).assertForbidden();
    (await actingAs(viewer).post(clearDataUrl(workspace), { machines: [machine.id], kinds: ['logs'] })).assertForbidden();
    (await actingAs(owner).post(clearDataUrl(workspace, other), { kinds: ['logs'] })).assertNotFound();
    (await actingAs(owner).post(clearDataUrl(workspace), { machines: [other.id], kinds: ['logs'] })).assertSessionHasErrors('machines.0');

    expect(await entries(workspace, machine.id)).toBe(5);
    expect(await entries(other.workspace_id, other.id)).toBe(5);
});

test('machines picked on the Machines page are cleared together, one activity entry each', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await clearDataMachine(workspace, 'web-1');
    const db = await clearDataMachine(workspace, 'db-1');
    const left = await clearDataMachine(workspace, 'cache-1');

    (await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace), { machines: [web.id, db.id], kinds: ['logs', 'metrics'] })).assertRedirect().assertSessionHasNoErrors();

    for (const machine of [web, db]) {
        expect(await entries(workspace, machine.id)).toBe(0);
        expect(await MachineSample.query().where('machine_id', machine.id).count()).toBe(0);
        expect(services((await machine.fresh())!)).toHaveLength(3);
    }
    expect(await entries(workspace, left.id)).toBe(5);
    expect(await MachineSample.query().where('machine_id', left.id).count()).toBe(2);
    expect(await Activity.query().where('action', 'machine.data_clear').orderBy('subject').pluck('subject')).toStrictEqual(['db-1', 'web-1']);
});

test('the settings page counts what the machine has sent once asked', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    const owner = await ownerOf(workspace);

    const url = workspace.url() + '/machines/' + machine.id + '/settings';
    const page = (await actingAs(owner).get(url)).inertiaPage();
    expect(page.props).not.toHaveProperty('collectedData');

    (
        await actingAs(owner)
            .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Version': String(page.version ?? ''), 'X-Inertia-Partial-Component': 'workspace/MachineSettings', 'X-Inertia-Partial-Data': 'collectedData' })
            .get(url)
    )
        .assertOk()
        .assertJsonPath('props.collectedData.logs.lines', 7)
        .assertJsonPath('props.collectedData.metrics.readings', 3)
        .assertJsonPath('props.collectedData.services.discovered', 2)
        .assertJsonPath('props.collectedData.services.kept', 1);
});

test('the activity line says what went', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    await actingAs(await ownerOf(workspace)).post(clearDataUrl(workspace, machine), { kinds: ['logs'] });

    const line = ActivityLine.describe(await sole('machine.data_clear'), false);
    expect(line.verb).toBe('cleared logs on');
    expect(line.after).toBe('5 log lines');
    expect(ActivityLine.compact(1_234_567)).toBe('1.2M');
    expect(ActivityLine.compact(14_200)).toBe('14,200');
});

test('a future “turn off” switch can ask what a feature collected', async () => {
    expect(MachineDataEraser.forFeature('logs')).toStrictEqual(['logs']);
    expect(MachineDataEraser.forFeature('discovery')).toStrictEqual(['services']);
    expect(MachineDataEraser.forFeature('metrics')).toStrictEqual(['metrics']);

    const workspace = await WorkspaceFactory.new().create();
    const machine = await clearDataMachine(workspace);
    await MachineDataEraser.make().clear(machine, MachineDataEraser.forFeature('discovery'), null, false);

    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
    expect(services((await machine.fresh())!)).toHaveLength(1);
});

test('clear_machine_data needs the machine’s name to confirm, then clears', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MachineTools'] });
    const workspace = await WorkspaceFactory.new()
        .onPlan(Plan.Pro)
        .create({ name: 'Acme' });
    const machine = await clearDataMachine(workspace);
    const key = await mcpKey(workspace);

    const asked = (await mcpCall(workspace, key, 'clear_machine_data', { machine: 'web-1', kinds: ['logs'], confirm: '' })) as Bag;
    expect(asked.error).toBe(true);
    expect(asked.text).toContain('7 log lines');
    expect(asked.text).toContain('“web-1”');
    const wrong = (await mcpCall(workspace, key, 'clear_machine_data', { machine: 'web-1', kinds: ['logs'], confirm: 'web-2' })) as Bag;
    expect(wrong.error).toBe(true);
    expect(await entries(workspace, machine.id)).toBe(5);

    const done = (await mcpCall(workspace, key, 'clear_machine_data', { machine: 'web-1', kinds: ['logs', 'services'], confirm: 'web-1' })) as Bag;
    expect(done.error).toBe(false);
    expect(done.data.cleared).toStrictEqual({ logs: 5, services: 2 });
    expect(done.data.note).toContain('stays connected');
    expect(await entries(workspace, machine.id)).toBe(0);
    const activity = await sole('machine.data_clear');
    expect(activity.source).toBe('mcp');
});
