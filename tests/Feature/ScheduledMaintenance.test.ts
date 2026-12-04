/** tests/Feature/ScheduledMaintenanceTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, del as deleteRequest, getJson, mcpCall, mcpKey, post, travel, travelTo } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { StatusPage } from '@/server/models/StatusPage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { rawDb } from '@/server/orm/db';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';

type Bag = Record<string, any>;
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const tick = () => ScheduledMaintenance.make().tick();

async function plannedSetup(): Promise<[Workspace, Machine, StatusPage]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), connected_at: now().subDay() }).save();
    const page = await StatusPage.query().forceCreate({
        machine_id: machine.id,
        slug: (await StatusPage.query().exists()) ? 'acme-' + machine.id : 'acme',
        enabled: true,
        public: true,
        include_new: true,
    });

    return [workspace, machine, page];
}

async function plannedTravel(machine: Machine, to: Carbon): Promise<void> {
    travelTo(to);
    await machine.forceFill({ last_seen_at: now() }).save();
}

function plannedUrl(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

async function planMaintenance(workspace: Workspace, machine: Machine, fields: Bag = {}): Promise<MaintenanceWindow> {
    (
        await actingAs(await ownerOf(workspace)).post(plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled`), {
            starts_at: now().addDays(2).setTimeOfDay(4, 0).toIso8601String(),
            minutes: 30,
            reason: 'Kernel update',
            public: true,
            action: 'none',
            ...fields,
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    return MaintenanceWindow.query().latest('id').firstOrFail();
}

const fresh = async <T extends { fresh(): Promise<T | null> }>(model: T): Promise<T> => (await model.fresh())!;

test('planned maintenance shows on the status page and in status.json from the moment it is planned', async () => {
    const [workspace, machine, page] = await plannedSetup();

    const window = await planMaintenance(workspace, machine);
    expect(window.state).toBe('scheduled');
    expect(window.minutes()).toBe(30);
    expect(window.created_by).toBe(workspace.owner_id);
    expect(await Activity.query().where('action', 'machine.maintenance_scheduled').exists()).toBe(true);

    const report = (await new StatusReport(await fresh(page)).toArray()) as Bag;
    expect(report.upcoming).toHaveLength(1);
    expect(report.upcoming[0]).toMatchObject({ reason: 'Kernel update', machine: null });
    expect(report.notice).toBeNull();

    (await getJson('/status/acme/status.json'))
        .assertOk()
        .assertJsonPath('scheduled_maintenance.0.reason', 'Kernel update')
        .assertJsonPath('scheduled_maintenance.0.starts_at', window.starts_at.toIso8601String());

    await planMaintenance(workspace, machine, { starts_at: now().addDays(5).toIso8601String(), public: false, reason: 'Quiet one' });
    expect(((await new StatusReport(await fresh(page)).toArray()) as Bag).upcoming).toHaveLength(1);
});

test('windows can’t overlap, and must be in the future and within 60 days', async () => {
    const [workspace, machine] = await plannedSetup();
    const first = await planMaintenance(workspace, machine);
    const url = plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled`);
    const base = { minutes: 60, public: true, action: 'none' };

    (await post(url, { ...base, starts_at: first.starts_at.addMinutes(10).toIso8601String() })).assertSessionHasErrors('starts_at');
    (await post(url, { ...base, starts_at: now().subHour().toIso8601String() })).assertSessionHasErrors('starts_at');
    (await post(url, { ...base, starts_at: now().addDays(61).toIso8601String() })).assertSessionHasErrors('starts_at');
    (await post(url, { ...base, starts_at: now().addDay().toIso8601String(), action: 'format-disk' })).assertSessionHasErrors('action');
    expect(await MaintenanceWindow.query().count()).toBe(1);
});

test('it starts on time, holds alerts, and the status page says when it ends; with no work it runs its full time', async () => {
    const [workspace, machine, page] = await plannedSetup();
    const window = await planMaintenance(workspace, machine);

    travelTo(window.starts_at.addSeconds(10));
    await tick();

    await machine.refresh();
    expect((await fresh(window)).state).toBe('active');
    expect(machine.inMaintenance()).toBe(true);
    expect(machine.maintenance_until!.equalTo(window.ends_at)).toBe(true);
    expect(await DaemonJob.query().count()).toBe(0);

    const notice = ((await new StatusReport(await fresh(page)).toArray()) as Bag).notice;
    expect(notice).toMatchObject({ kind: 'maintenance', reason: 'Kernel update', until: window.ends_at.toIso8601String() });

    travelTo(window.ends_at.addMinute());
    await tick();
    expect((await fresh(window)).state).toBe('done');
    expect((await fresh(machine)).inMaintenance()).toBe(false);
});

test('a planned restart runs when it starts, and maintenance ends early once the machine is back', async () => {
    const [workspace, machine] = await plannedSetup();
    const window = await planMaintenance(workspace, machine, { action: 'reboot', minutes: 60 });

    await plannedTravel(machine, window.starts_at.addSeconds(5));
    await tick();

    const job = await DaemonJob.query().sole();
    expect(job.kind).toBe('reboot');
    expect(job.user_id).toBe(workspace.owner_id);
    expect((await fresh(window)).phase).toBe('rebooting');

    travel(30).seconds();
    await tick();
    expect((await fresh(window)).state).toBe('active');

    travel(40).seconds();
    await machine.forceFill({ connected_at: now(), last_seen_at: now() }).save();
    await tick();

    await window.refresh();
    expect(window.state).toBe('done');
    expect(window.phase).toBe('back');
    expect(window.outcome!.startsWith('Back after a restart of')).toBe(true);
    expect((await fresh(machine)).inMaintenance()).toBe(false);
    expect(await Activity.query().where('action', 'machine.maintenance_done').exists()).toBe(true);
});

test('planned updates restart only when they need to', async () => {
    const [workspace, machine] = await plannedSetup();
    const window = await planMaintenance(workspace, machine, { action: 'updates' });

    await plannedTravel(machine, window.starts_at.addSeconds(5));
    await tick();
    const updates = await DaemonJob.query().sole();
    expect(updates.kind).toBe('package_updates');
    expect((updates.command as Bag).job.apply).toBe(true);

    await updates.forceFill({ state: 'succeeded', result: { reboot_required: true, applied: true } }).save();
    await tick();
    expect(await DaemonJob.query().where('kind', 'reboot').exists()).toBe(true);
    expect((await fresh(window)).phase).toBe('rebooting');

    const [other, box] = await plannedSetup();
    const second = await planMaintenance(other, box, { action: 'updates' });
    await plannedTravel(box, second.starts_at.addSeconds(5));
    await tick();
    await (await DaemonJob.query().where('machine_id', box.id).sole()).forceFill({ state: 'succeeded', result: { reboot_required: false } }).save();
    await tick();

    expect((await fresh(second)).state).toBe('done');
    expect((await fresh(second)).outcome).toBe('Updates installed. No restart was needed.');
    expect((await fresh(box)).inMaintenance()).toBe(false);
});

test('a machine that isn’t reporting when it starts gets the window, but nothing is run', async () => {
    const [workspace, machine] = await plannedSetup();
    const window = await planMaintenance(workspace, machine, { action: 'reboot' });
    travelTo(window.starts_at.addSeconds(5));
    await machine.forceFill({ last_seen_at: now().subMinutes(10) }).save();

    await tick();

    expect(await DaemonJob.query().count()).toBe(0);
    expect((await fresh(window)).state).toBe('active');
    expect((await fresh(window)).outcome).toContain('wasn’t reporting');
});

test('a planned restart runs nothing once whoever planned it has been removed from the workspace', async () => {
    const [workspace, machine] = await plannedSetup();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });
    (
        await actingAs(member).post(plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled`), {
            starts_at: now().addDays(2).setTimeOfDay(4, 0).toIso8601String(),
            minutes: 30,
            reason: 'Kernel update',
            public: true,
            action: 'reboot',
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();
    const window = await MaintenanceWindow.query().latest('id').firstOrFail();
    await workspace.members().detach(member.id);

    await plannedTravel(machine, window.starts_at.addSeconds(5));
    await tick();

    expect(await DaemonJob.query().count()).toBe(0);
    expect((await fresh(window)).outcome).toContain('can’t manage machines any more');
});

test('calling it off takes it off the status page, and ending one under way ends maintenance', async () => {
    const [workspace, machine, page] = await plannedSetup();
    const window = await planMaintenance(workspace, machine);

    (await deleteRequest(plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled/${window.id}`))).assertRedirect();
    expect((await fresh(window)).state).toBe('cancelled');
    expect(((await new StatusReport(await fresh(page)).toArray()) as Bag).upcoming).toStrictEqual([]);

    const live = await planMaintenance(workspace, machine);
    travelTo(live.starts_at.addSeconds(5));
    await tick();
    expect((await fresh(machine)).inMaintenance()).toBe(true);

    (await deleteRequest(plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled/${live.id}`))).assertRedirect();
    expect((await fresh(live)).state).toBe('cancelled');
    expect((await fresh(machine)).inMaintenance()).toBe(false);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).post(plannedUrl(workspace, `/machines/${machine.id}/maintenance/scheduled`), { starts_at: now().addDay().toIso8601String(), minutes: 30, public: true, action: 'none' })).assertForbidden();
});

test('the dialog suggests the quietest hour of the week from the machine’s CPU history', async () => {
    const [workspace, machine] = await plannedSetup();
    travelTo(now().startOfWeek().addDays(2).setTimeOfDay(12, 0));

    const rows: Bag[] = [];
    for (let t = now().subDays(14).getTimestamp(); t < now().getTimestamp(); t += 1800) {
        const at = now().setTimestamp(t);
        rows.push({ machine_id: machine.id, ts: t, samples: 6, cpu: at.dayOfWeekIso === 7 && at.hour === 3 ? 2.5 : 40.0 });
    }
    for (let i = 0; i < rows.length; i += 200) {
        await rawDb().insertInto('machine_samples').values(rows.slice(i, i + 200)).execute();
    }

    const owner = await ownerOf(workspace);
    const quiet = (await actingAs(owner).getJson(plannedUrl(workspace, `/machines/${machine.id}/maintenance/quiet-time`))).assertOk().json('quiet') as Bag;
    const at = Carbon.parse(quiet.startsAt);
    expect(at.dayOfWeekIso).toBe(7);
    expect(at.hour).toBe(3);
    expect(at.isFuture()).toBe(true);
    expect(quiet.cpu).toBe(2.5);
    expect(quiet.days).toBeGreaterThanOrEqual(13);

    await rawDb().deleteFrom('machine_samples').execute();
    (await actingAs(owner).getJson(plannedUrl(workspace, `/machines/${machine.id}/maintenance/quiet-time`))).assertJsonPath('quiet', null);
});

test('AI apps plan and call off maintenance through MCP', async () => {
    const [workspace, machine] = await plannedSetup();
    const key = await mcpKey(workspace);

    const planned = await mcpCall(workspace, key, 'start_maintenance', {
        machine: 'web-1',
        minutes: 30,
        reason: 'Kernel update',
        starts_at: now().addDay().toIso8601String(),
        action: 'reboot',
    });
    const data = planned.data as Bag;
    expect(planned.error).toBe(false);
    expect(data.planned.action).toBe('reboot');
    expect(data.planned.state).toBe('scheduled');
    expect((await fresh(machine)).inMaintenance()).toBe(false);

    const id = data.planned.id;
    expect(((await mcpCall(workspace, key, 'get_machine', { machine: 'web-1' })).data as Bag).plannedMaintenance[0].id).toBe(id);

    const off = await mcpCall(workspace, key, 'end_maintenance', { machine: 'web-1', planned: id });
    expect((off.data as Bag).calledOff).toBe(true);
    expect((await MaintenanceWindow.query().find(id))!.state).toBe('cancelled');

    expect((await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', starts_at: now().subDay().toIso8601String() })).error).toBe(true);
});

test('a fleet status page lists planned maintenance with each machine’s name', async () => {
    const [workspace] = await plannedSetup();
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    await db.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const fleet = await WorkspaceStatusPage.query().forceCreate({ workspace_id: workspace.id, slug: 'acme-all', title: 'Acme', enabled: true, public: true });

    await planMaintenance(workspace, db, { reason: 'Postgres 17' });

    const { FleetStatusReport } = await import('@/server/support/StatusPages/FleetStatusReport' as string);
    const upcoming = ((await new FleetStatusReport(await fresh(fleet)).toArray()) as Bag).upcoming;
    expect(upcoming).toHaveLength(1);
    expect(upcoming[0]).toMatchObject({ reason: 'Postgres 17', machine: 'db-1' });
});
