/** tests/Feature/MaintenanceTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { StatusPage } from '@/server/models/StatusPage';
import type { User } from '@/server/models/User';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { WeeklySummaryMail } from '@/server/notifications/WeeklySummaryMail';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travel } from '@tests/harness';

beforeEach(() => {
    Notification.fake();
});

async function maintenanceMachine(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine];
}

const on = (workspace: Workspace, path: string) => workspace.url() + path;
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const summaryOf = (n: WeeklySummaryMail) => n.summary as unknown as { headline: string; sections: { title: string }[] };

test('maintenance holds alerts and workflows, and what is still wrong afterwards is alerted', async () => {
    const [workspace, machine] = await maintenanceMachine();
    const owner = await ownerOf(workspace);
    await workspace.workflows().create({
        name: 'Recover',
        enabled: true,
        trigger: 'machine.offline',
        run_as: workspace.owner_id,
        graph: { nodes: [{ id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'machine.offline' } }], edges: [] },
    });

    (await actingAs(owner).post(on(workspace, `/machines/${machine.id}/maintenance`), { minutes: 60, reason: 'Kernel upgrade', public: true })).assertRedirect();
    expect((await machine.fresh())!.inMaintenance()).toBe(true);

    await machine.forceFill({ last_seen_at: now().subMinutes(10) }).save();
    expect(await MachineWatcher.make().run()).toBe(0);
    Notification.assertNothingSent();
    Notification.assertNothingSent();
    expect(await WorkflowRun.query().count()).toBe(0);

    (await actingAs(owner).get(on(workspace, '/'))).assertInertia((page) =>
        page
            .where('issues', (issues: { title: string }[]) => issues.some((i) => i.title.startsWith('web-1 is in maintenance until')))
            .where('issues', (issues: { severity: string }[]) => issues.every((i) => i.severity === 'notice')),
    );

    travel(61).minutes();
    expect(await MachineWatcher.make().run()).toBe(1);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1 stopped reporting');

    const actions = await Activity.query().pluck<string>('action');
    expect(actions).toContain('machine.maintenance');
    expect(actions).toContain('machine.offline');
});

test('a status page shows planned maintenance instead of an outage', async () => {
    const [, machine] = await maintenanceMachine();
    const page = (await StatusPage.query().forceCreate({ machine_id: machine.id, slug: 'acme', enabled: true })) as StatusPage;
    await machine.forceFill({ last_seen_at: now().subMinutes(10), maintenance_until: now().addHour(), maintenance_reason: 'Upgrading Postgres', maintenance_public: true }).save();

    const report = await new StatusReport((await page.fresh())! as StatusPage).toArray();
    expect(report.overall).toEqual({ status: 'degraded', label: 'Under maintenance' });
    expect(report.notice!.kind).toBe('maintenance');
    expect(report.notice!.text.startsWith('Upgrading Postgres. Expected to finish by')).toBe(true);
});

test('ending maintenance early, and muting a monitor', async () => {
    const [workspace, machine] = await maintenanceMachine();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ maintenance_until: now().addHour() }).save();
    const monitor = (await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' })) as Monitor;

    (await actingAs(owner).delete(on(workspace, `/machines/${machine.id}/maintenance`))).assertRedirect();
    expect((await machine.fresh())!.inMaintenance()).toBe(false);

    (await actingAs(owner).post(on(workspace, `/monitors/${monitor.id}/mute`), { minutes: 240 })).assertRedirect();
    expect(await ((await monitor.fresh())! as Monitor).muted()).toBe(true);
    (await actingAs(owner).post(on(workspace, `/monitors/${monitor.id}/mute`), { minutes: 7 })).assertSessionHasErrors('minutes');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).post(on(workspace, `/machines/${machine.id}/maintenance`), { minutes: 60, public: true })).assertForbidden();
});

test(
    'each person chooses which alert emails they get',
    async () => {
        const [workspace, machine] = await maintenanceMachine();
        const owner = await ownerOf(workspace);
        const admin = await UserFactory.new().create();
        await workspace.members().attach(admin.id, { role: 'admin' });

        (await actingAs(admin).put(on(workspace, '/settings/notifications'), { alert_emails: 'problems', weekly_summary: false })).assertRedirect();
        await actingAs(owner).put(on(workspace, '/settings/notifications'), { alert_emails: 'none', weekly_summary: true });

        await machine.forceFill({ last_seen_at: now().subMinutes(10) }).save();
        await MachineWatcher.make().run();
        await machine.forceFill({ last_seen_at: now() }).save();
        await MachineWatcher.make().run();

        Notification.assertSentTo(admin, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1 stopped reporting');
        Notification.assertNotSentTo(admin, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1 is reporting again');
        Notification.assertNotSentTo(owner, MonitorAlert);

        (await actingAs(admin).get(on(workspace, '/settings/profile'))).assertInertia((page) => page.where('notifications', { alertEmails: 'problems', weeklySummary: false, getsAlerts: true }));
    },
);

test('the weekly summary goes once a week to those who want it', async () => {
    const [workspace] = await maintenanceMachine();
    const owner = await ownerOf(workspace);
    const quiet = await UserFactory.new().create();
    await workspace.members().attach(quiet.id, { role: 'member', weekly_summary: false });
    await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' });

    await artisan('summaries:send').expectsOutput('Sent 1 summary.').assertSuccessful();
    Notification.assertSentTo(
        owner,
        WeeklySummaryMail,
        (n: WeeklySummaryMail) =>
            summaryOf(n).headline === 'No downtime this week' && JSON.stringify(summaryOf(n).sections.map((s) => s.title)) === JSON.stringify(['Uptime', 'This week', 'Needs attention']),
    );
    Notification.assertNotSentTo(quiet, WeeklySummaryMail);

    await artisan('summaries:send').expectsOutput('Sent 0 summaries.').assertSuccessful();
    Notification.assertSentTimes(WeeklySummaryMail, 1);
});

test('the weekly summary counts outages that have already recovered', async () => {
    const [workspace] = await maintenanceMachine();
    const monitor = (await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' })) as Monitor;
    await monitor.incidents().create({ started_at: now().subDays(3), resolved_at: now().subDays(3).addMinutes(5), cause: 'Timed out' });
    await monitor.incidents().create({ started_at: now().subDay(), resolved_at: now().subDay().addMinutes(2), cause: 'Returned 503.' });

    await artisan('summaries:send').expectsOutput('Sent 1 summary.').assertSuccessful();
    Notification.assertSentTo(await ownerOf(workspace), WeeklySummaryMail, (n: WeeklySummaryMail) => summaryOf(n).headline === '2 outages this week');
});

test('the weekly summary says everything is running when nothing is watched', async () => {
    const [workspace] = await maintenanceMachine();

    await artisan('summaries:send').expectsOutput('Sent 1 summary.').assertSuccessful();
    Notification.assertSentTo(await ownerOf(workspace), WeeklySummaryMail, (n: WeeklySummaryMail) => summaryOf(n).headline === 'Everything is running');
});

test('search finds machines, services, monitors and workflows in the workspace only', async () => {
    const [workspace, machine] = await maintenanceMachine();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ inventory: { services: [{ key: 'docker:abc', name: 'serveros-umami-umami-1', status: 'running' }] } }).save();
    await workspace.monitors().create({ name: 'Umami site', type: 'http', url: 'https://umami.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' });
    await workspace.workflows().create({ name: 'Redeploy umami', graph: { nodes: [], edges: [] } });
    const [other] = await maintenanceMachine();

    (await actingAs(owner).getJson(on(workspace, '/search?q=umami')))
        .assertOk()
        .assertJsonPath('services.0.label', 'Umami')
        .assertJsonPath('services.0.url', workspace.url(`/machines/${machine.id}/services/docker:abc`))
        .assertJsonPath('monitors.0.label', 'Umami site')
        .assertJsonPath('workflows.0.label', 'Redeploy umami');

    (await actingAs(owner).getJson(on(workspace, '/search?q=web'))).assertJsonCount(1, 'machines');
    (await actingAs(await ownerOf(other)).getJson(on(other, '/search?q=umami'))).assertJsonCount(0, 'services').assertJsonCount(0, 'workflows');
});
