/** tests/Feature/Integrations/IncidentRoutingTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import { IntegrationEvent } from '@/server/models/IntegrationEvent';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import type { Machine } from '@/server/models/Machine';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';
import { IncidentRouter } from '@/server/support/Integrations/Incidents/IncidentRouter';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { ProbeResult } from '@/server/support/Monitors/ProbeResult';
import { VulnerabilityAlerts } from '@/server/support/Security/VulnerabilityAlerts';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, travel } from '@tests/harness';
import { FakeLinear } from '@tests/Support/FakeLinear';
import { FakePagerDuty } from '@tests/Support/FakePagerDuty';

type Bag = Record<string, unknown>;
type Event = { event_action: string; dedup_key: string; payload: { summary: string; severity: string; source: string; custom_details: { details: string } }; links: { href: string }[]; client: string };

beforeEach(() => {
    // Sleep::fake(): the port's retries don't sleep in tests.
    Notification.fake();
});

async function irAccount(workspace: Workspace, provider: string, settings: Bag = {}, label = 'On call'): Promise<Integration> {
    const credentials: Record<string, string> = provider === 'pagerduty' ? { routing_key: FakePagerDuty.KEY } : { api_key: FakeLinear.KEY };

    return workspace.integrations().create({
        provider,
        label,
        credentials,
        fingerprint: Integration.fingerprintOf(provider, credentials),
        meta: provider === 'linear' ? { organization: 'Acme', viewer: 'Dana Lee', teams: 2 } : { checked: 'format' },
        settings: Object.keys(settings).length === 0 ? null : settings,
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

function irLinearSettings(overrides: Bag = {}): Bag {
    return {
        team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
        project: null,
        label: null,
        done: { id: 'state-done', name: 'Done' },
        monitors: true,
        minutes: 10,
        machines: true,
        cves: true,
        ...overrides,
    };
}

async function irMonitor(workspace: Workspace, overrides: Bag = {}): Promise<Monitor> {
    return workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        interval_seconds: 60,
        timeout_seconds: 10,
        status: 'up',
        alerts: true,
        ...overrides,
    });
}

async function freshWithWorkspace(monitor: Monitor): Promise<Monitor> {
    const fresh = (await Monitor.query().with('workspace').whereKey(monitor.id).first())!;

    return fresh;
}

async function irDown(monitor: Monitor): Promise<Monitor> {
    for (let i = 1; i <= Monitor.CONFIRM_AFTER; i++) {
        await MonitorRunner.make().apply(await freshWithWorkspace(monitor), ProbeResult.fail('Connection refused'));
    }

    return (await monitor.fresh())!;
}

async function irUp(monitor: Monitor): Promise<Monitor> {
    await MonitorRunner.make().apply(await freshWithWorkspace(monitor), new ProbeResult(true, 120, 200));

    return (await monitor.fresh())!;
}

async function irMachine(workspace: Workspace, name = 'web-1'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return machine;
}

async function irCve(machine: Machine, cve: string, severity = 'critical', exploited = true): Promise<MachineVulnerability> {
    const vulnerability = await Vulnerability.query().firstOrCreate({ cve }, { severity, exploited, title: 'OpenSSL can be made to run code', cvss: 9.8 });

    return MachineVulnerability.query().create({
        machine_id: machine.id,
        vulnerability_id: vulnerability.id,
        source: 'openssl',
        packages: ['openssl'],
        installed: '3.0.13-0ubuntu3.4',
        fixed_by: '3.0.13-0ubuntu3.5',
        detected_at: now(),
    });
}

async function irMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user.id, { role });

    return user;
}

async function watch(machine: Machine): Promise<void> {
    const { Machine: MachineModel } = await import('@/server/models/Machine');
    await MachineWatcher.make().check((await MachineModel.query().with('workspace').whereKey(machine.id).first())!);
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;
const events = (fake: FakePagerDuty) => fake.events as unknown as Event[];
const issues = (fake: FakeLinear) => Object.values(fake.issues) as unknown as { input: Bag; stateId?: string; comments: string[] }[];

test('PagerDuty connects with an integration key it only checks the shape of, kept encrypted', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);

    (
        await actingAs(ownerUser)
            .from(workspace.url('/integrations'))
            .post(workspace.url('/integrations/connect/pagerduty'), { label: 'Platform on call', credentials: { routing_key: 'too-short' } })
    ).assertSessionHasErrors('credentials.routing_key');
    (await actingAs(ownerUser).post(workspace.url('/integrations/connect/pagerduty'), { label: 'Platform on call', credentials: { routing_key: FakePagerDuty.KEY } }))
        .assertSessionHasNoErrors()
        .assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Platform on call');
    expect(integration.credential('routing_key')).toBe(FakePagerDuty.KEY);
    expect(String(((await db().selectFrom('integrations').select('credentials').executeTakeFirst()) as { credentials: unknown }).credentials)).not.toContain(FakePagerDuty.KEY);
    expect(pagerduty.events).toStrictEqual([]);

    const show = (await actingAs(ownerUser).get(workspace.url('/integrations/' + integration.id)))
        .assertOk()
        .assertInertia((page: AssertableInertia) =>
            page
                .where('routing.monitors', 'all')
                .where('routing.machines', true)
                .where('routing.cves', true)
                .where('canTest', true)
                .where('events', [])
                .where('provider.capabilities.0.key', 'pages'),
        );
    expect(show.getContent()).not.toContain(FakePagerDuty.KEY);
});

test('a test event opens a PagerDuty alert and resolves it at once, and says when the key is wrong', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    const integration = await irAccount(workspace, 'pagerduty');

    (await actingAs(ownerUser).post(workspace.url(`/integrations/${integration.id}/test-event`))).assertRedirect().assertSessionHas('inertia.flash_data.toast.type', 'success');

    expect(pagerduty.sent()).toHaveLength(2);
    expect(events(pagerduty)[0]!.event_action).toBe('trigger');
    expect(events(pagerduty)[1]!.event_action).toBe('resolve');
    expect(events(pagerduty)[0]!.dedup_key).toBe(events(pagerduty)[1]!.dedup_key);
    expect(pagerduty.open).toStrictEqual({});
    expect((await IntegrationEvent.query().sole()).state).toBe('sent');
    const activity = await Activity.query().where('action', 'integration.test').sole();
    expect(await ActivityLine.sentence(activity)).toBe(ownerUser.name + ' sent a test event to On call');

    pagerduty.failNext(503);
    (await actingAs(ownerUser).post(workspace.url(`/integrations/${integration.id}/test-event`))).assertRedirect().assertSessionHas('inertia.flash_data.toast.type', 'error');
    expect((await IntegrationEvent.query().latest('id').first())!.state).toBe('failed');

    await integration.forceFill({ credentials: { routing_key: 'Z'.repeat(32) } }).save();
    (await actingAs(ownerUser).post(workspace.url(`/integrations/${integration.id}/test-event`))).assertSessionHas(
        'inertia.flash_data.toast.message',
        'PagerDuty doesn’t know this routing key. Copy the Integration Key from the service’s Events API v2 integration and connect it again.',
    );
    expect((await integration.fresh())!.status).toBe(Integration.FAILING);
});

test('a monitor going down pages once with a stable dedup key and a link back, and resolves when it’s up', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await irAccount(workspace, 'pagerduty');
    const monitor = await irMonitor(workspace);
    const dedup = `serveros:${workspace.id}:monitor:${monitor.id}`;

    await irDown(monitor);
    await IncidentRouter.make().sweep();
    await IncidentRouter.make().sweep();

    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`]);
    const trigger = events(pagerduty)[0]!;
    expect(trigger.payload.summary).toBe('Shop is down');
    expect(trigger.payload.severity).toBe('critical');
    expect(trigger.payload.source).toBe('https://shop.example.com/');
    expect(trigger.payload.custom_details.details).toContain('Connection refused');
    expect(trigger.links[0]!.href).toBe(workspace.url('/monitors/' + monitor.id));
    expect(trigger.client).toBe('ServerOS');
    expect(await IntegrationIncident.query().whereNotNull('open_key').count()).toBe(1);

    await irUp(monitor);
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`, `resolve ${dedup}`]);
    expect(pagerduty.open).toStrictEqual({});
    expect((await IntegrationIncident.query().sole()).resolved_at).not.toBeNull();

    await irDown(monitor);
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`, `resolve ${dedup}`, `trigger ${dedup}`]);
    expect(await IntegrationIncident.query().count()).toBe(2);

    const lines: string[] = [];
    for (const activity of await Activity.query().whereIn('action', ['integration.incident_open', 'integration.incident_resolve']).oldest('id').get()) {
        lines.push(await ActivityLine.sentence(activity));
    }
    expect(lines).toStrictEqual(['ServerOS opened Shop is down in PagerDuty', 'ServerOS closed Shop is down in PagerDuty', 'ServerOS opened Shop is down in PagerDuty']);

    (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id))).assertInertia((page: AssertableInertia) =>
        page.has('events', 3).where('events.0.label', 'Triggered').where('events.0.state', 'sent').where('events.1.label', 'Resolved').has('incidents', 1).where('incidents.0.title', 'Shop is down'),
    );
});

test('PagerDuty only pages for what was picked, and never for muted monitors', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    const integration = await irAccount(workspace, 'pagerduty');
    const shop = await irMonitor(workspace);
    const api = await irMonitor(workspace, { name: 'API', url: 'https://api.example.com/' });
    const muted = await irMonitor(workspace, { name: 'Blog', url: 'https://blog.example.com/', muted_until: now().addHour() });

    (
        await actingAs(ownerUser).put(workspace.url(`/integrations/${integration.id}/routing`), { monitors: 'some', monitor_ids: [api.id, 999999], machines: false, cves: true })
    )
        .assertSessionHasNoErrors()
        .assertRedirect();
    expect((await integration.fresh())!.settings).toStrictEqual({ monitors: 'some', monitor_ids: [api.id], machines: false, cves: true });
    const activity = await Activity.query().where('action', 'integration.routing').sole();
    expect(await ActivityLine.sentence(activity)).toBe(ownerUser.name + ' changed what goes to On call (PagerDuty)');

    await irDown(shop);
    await irDown(api);
    await irDown(muted);
    expect(pagerduty.sent()).toStrictEqual([`trigger serveros:${workspace.id}:monitor:${api.id}`]);

    const machine = await irMachine(workspace);
    await machine.forceFill({ last_seen_at: now().subMinutes(10) }).save();
    await watch(machine);
    expect(pagerduty.sent()).toHaveLength(1);

    (await actingAs(ownerUser).put(workspace.url(`/integrations/${integration.id}/routing`), { monitors: 'some', monitor_ids: [api.id], machines: false, cves: true })).assertRedirect();
    expect(await Activity.query().where('action', 'integration.routing').count()).toBe(1);
});

test('a machine that stops reporting pages, and resolves when it reports again', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    await irAccount(workspace, 'pagerduty');
    const machine = await irMachine(workspace);
    const dedup = `serveros:${workspace.id}:machine:${machine.id}`;

    await machine.forceFill({ last_seen_at: now().subMinutes(6) }).save();
    await watch(machine);
    await watch(machine);
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`]);
    expect(events(pagerduty)[0]!.payload.summary).toBe('web-1 stopped reporting');
    expect(events(pagerduty)[0]!.links[0]!.href).toBe(workspace.url('/machines/' + machine.id));

    await machine.forceFill({ last_seen_at: now() }).save();
    await watch(machine);
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`, `resolve ${dedup}`]);
});

test('PagerDuty pages for critical CVEs being exploited, not other ones, and resolves when they’re fixed', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    await irAccount(workspace, 'pagerduty');
    const machine = await irMachine(workspace);
    const exploited = await irCve(machine, 'CVE-2026-1001');
    await irCve(machine, 'CVE-2026-1002', 'critical', false);

    await VulnerabilityAlerts.make().send();
    await IncidentRouter.make().sweep();
    const dedup = `serveros:${workspace.id}:cve:CVE-2026-1001`;
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`]);
    expect(events(pagerduty)[0]!.payload.summary).toBe('CVE-2026-1001 on web-1');
    expect(events(pagerduty)[0]!.payload.custom_details.details).toContain('Fixed by openssl 3.0.13-0ubuntu3.5.');

    const second = await irCve(await irMachine(workspace, 'web-2'), 'CVE-2026-1001');
    await IncidentRouter.make().sweep();
    await IncidentRouter.make().sweep();
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`, `trigger ${dedup}`]);
    expect(events(pagerduty)[1]!.payload.summary).toBe('CVE-2026-1001 on web-1 and web-2');
    expect((await IntegrationEvent.query().latest('id').first())!.action).toBe('update');

    await exploited.forceFill({ resolved_at: now() }).save();
    await IncidentRouter.make().sweep();
    expect(pagerduty.sent()).toHaveLength(3);
    expect(events(pagerduty)[2]!.payload.summary).toBe('CVE-2026-1001 on web-2');
    await second.forceFill({ resolved_at: now() }).save();
    await IncidentRouter.make().sweep();
    expect(pagerduty.sent()).toStrictEqual([`trigger ${dedup}`, `trigger ${dedup}`, `trigger ${dedup}`, `resolve ${dedup}`]);
});

test('a page PagerDuty can’t take is tried again later, and the resolve waits for it', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await irAccount(workspace, 'pagerduty');
    const monitor = await irMonitor(workspace);

    pagerduty.failNext(500);
    await irDown(monitor);
    const trigger = await IntegrationEvent.query().sole();
    expect(trigger.state).toBe('retrying');
    expect(trigger.attempts).toBe(1);
    expect(trigger.error).toBe('PagerDuty isn’t answering properly right now. Try again in a few minutes.');
    expect(trigger.next_attempt_at!.isFuture()).toBe(true);

    await irUp(monitor);
    expect((await IntegrationEvent.query().latest('id').first())!.state).toBe('queued');
    expect(events(pagerduty).map((event) => event.event_action)).toStrictEqual(['trigger']);

    travel(2).minutes();
    await IncidentRouter.make().sweep();
    const dedup = `serveros:${workspace.id}:monitor:${monitor.id}`;
    expect(pagerduty.sent().slice(1)).toStrictEqual([`trigger ${dedup}`, `resolve ${dedup}`]);
    expect(await IntegrationEvent.query().pluck<string>('state')).toStrictEqual(['sent', 'sent']);

    pagerduty.failNext(500, [], 5);
    travel(5).minutes();
    await irDown(monitor);
    for (const minutes of [2, 6, 16, 61]) {
        travel(minutes).minutes();
        await IncidentRouter.make().sweep();
    }
    const failed = (await IntegrationEvent.query().latest('id').first())!;
    expect(failed.state).toBe('failed');
    expect(failed.attempts).toBe(5);

    (await actingAs(await owner(workspace)).post(workspace.url(`/integrations/${integration.id}/events/${failed.id}/retry`))).assertRedirect();
    expect((await failed.fresh())!.state).toBe('sent');
    expect(await Activity.query().where('action', 'integration.retry').count()).toBe(1);
});

test('only people who manage machines change what pages, send tests or retry, and only in their workspace', async () => {
    FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await irAccount(workspace, 'pagerduty');
    const viewer = await irMember(workspace, 'viewer');
    const other = await WorkspaceFactory.new().create();
    const event = await integration.events().create({ action: 'open', subject: 'Shop is down', state: 'failed' });
    const body = { monitors: 'none', machines: false, cves: false };

    (await actingAs(viewer).put(workspace.url(`/integrations/${integration.id}/routing`), body)).assertForbidden();
    (await actingAs(viewer).post(workspace.url(`/integrations/${integration.id}/test-event`))).assertForbidden();
    (await actingAs(viewer).post(workspace.url(`/integrations/${integration.id}/events/${event.id}/retry`))).assertForbidden();
    (await actingAs(viewer).get(workspace.url(`/integrations/${integration.id}`))).assertForbidden();
    (await actingAs(await owner(other)).put(other.url(`/integrations/${integration.id}/routing`), body)).assertNotFound();

    expect((await integration.fresh())!.settings).toBeNull();
    expect(await Activity.query().where('action', 'like', 'integration.%').count()).toBe(0);
});

test('disconnecting PagerDuty resolves the alerts ServerOS left open', async () => {
    const pagerduty = FakePagerDuty.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await irAccount(workspace, 'pagerduty');
    await irDown(await irMonitor(workspace));

    (await actingAs(await owner(workspace)).delete(workspace.url(`/integrations/${integration.id}`))).assertSessionHas(
        'inertia.flash_data.toast.message',
        'Disconnected On call and resolved its open alert in PagerDuty.',
    );
    expect(pagerduty.open).toStrictEqual({});
    expect(await Integration.query().count()).toBe(0);
});

test('Linear connects with a personal API key it checks with Linear', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);

    (
        await actingAs(ownerUser)
            .from(workspace.url('/integrations'))
            .post(workspace.url('/integrations/connect/linear'), { credentials: { api_key: 'lin_api_wrong0123456789abcdefghijkl' } })
    ).assertSessionHasErrors({ 'credentials.api_key': 'Linear turned the API key down. Check it’s copied in full and hasn’t been revoked.' });
    (await actingAs(ownerUser).post(workspace.url('/integrations/connect/linear'), { credentials: { api_key: FakeLinear.KEY } })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Acme');
    expect(integration.meta).toStrictEqual({ organization: 'Acme', url_key: 'acme', viewer: 'Dana Lee', teams: 2 });
    expect(String(((await db().selectFrom('integrations').select('credentials').executeTakeFirst()) as { credentials: unknown }).credentials)).not.toContain(FakeLinear.KEY);
    linear.calls = [];

    (await actingAs(ownerUser).getJson(workspace.url(`/integrations/${integration.id}/options?team=team-1`)))
        .assertOk()
        .assertJsonPath('teams.0.key', 'ENG')
        .assertJsonPath('projects', [{ id: 'proj-1', name: 'Reliability' }])
        .assertJsonPath('labels', [
            { id: 'label-1', name: 'Incident' },
            { id: 'label-2', name: 'Bug' },
        ])
        .assertJsonPath('done', { id: 'state-done', name: 'Done' });

    (
        await actingAs(ownerUser).put(workspace.url(`/integrations/${integration.id}/routing`), {
            team: 'team-1',
            project: 'proj-1',
            label: 'label-3',
            monitors: true,
            minutes: 5,
            machines: true,
            cves: false,
        })
    ).assertSessionHasErrors({ team: 'That label isn’t in the team.' });
    (
        await actingAs(ownerUser).put(workspace.url(`/integrations/${integration.id}/routing`), {
            team: 'team-1',
            project: 'proj-1',
            label: 'label-1',
            monitors: true,
            minutes: 5,
            machines: true,
            cves: false,
        })
    ).assertSessionHasNoErrors();

    expect((await integration.fresh())!.settings).toStrictEqual({
        team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
        project: { id: 'proj-1', name: 'Reliability' },
        label: { id: 'label-1', name: 'Incident' },
        done: { id: 'state-done', name: 'Done' },
        monitors: true,
        minutes: 5,
        machines: true,
        cves: false,
    });
    (await actingAs(ownerUser).get(workspace.url('/integrations'))).assertInertia((page: AssertableInertia) =>
        page.where('connections', (rows: { detail?: string }[]) => rows.some((row) => row.detail === 'Issues in Engineering')),
    );
});

test('a monitor that stays down opens one Linear issue, and its recovery comments and closes it', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    const integration = await irAccount(workspace, 'linear', irLinearSettings({ label: { id: 'label-1', name: 'Incident' } }));
    const monitor = await irMonitor(workspace);

    await irDown(monitor);
    await IncidentRouter.make().sweep();
    expect(linear.issues).toStrictEqual({});

    travel(11).minutes();
    await IncidentRouter.make().sweep();
    await IncidentRouter.make().sweep();
    expect(issues(linear)).toHaveLength(1);
    let issue = issues(linear)[0]!;
    expect(issue.input.teamId).toBe('team-1');
    expect(issue.input.labelIds).toStrictEqual(['label-1']);
    expect(issue.input.title).toBe('Shop is down');
    expect(issue.input.priority).toBe(1);
    expect(issue.input.description).toContain('Connection refused');
    expect(issue.input.description).toContain('[Open in ServerOS](' + workspace.url('/monitors/' + monitor.id) + ')');

    const incident = await IntegrationIncident.query().sole();
    expect(incident.external_key).toBe('ENG-101');
    expect(incident.external_url).toBe('https://linear.app/acme/issue/ENG-101');

    (await actingAs(ownerUser).get(workspace.url('/monitors/' + monitor.id))).assertInertia((page: AssertableInertia) =>
        page.where('incidents.list.0.issues', [{ key: 'ENG-101', url: 'https://linear.app/acme/issue/ENG-101' }]),
    );
    const home = (await actingAs(ownerUser).get(workspace.url('/'))).inertiaProps('issues') as { id: string; linked?: unknown }[];
    expect(home.find((row) => row.id === `monitor-${monitor.id}-down`)?.linked ?? null).toStrictEqual({ key: 'ENG-101', url: 'https://linear.app/acme/issue/ENG-101' });

    await irUp(monitor);
    issue = issues(linear)[0]!;
    expect(issue.stateId).toBe('state-done');
    expect(issue.comments).toHaveLength(1);
    expect(issue.comments[0]!.startsWith('Back up after 11 min down.')).toBe(true);
    expect(linear.ops()).toStrictEqual(['issueCreate', 'commentCreate', 'issueUpdate']);

    (await actingAs(ownerUser).get(workspace.url('/integrations/' + integration.id))).assertInertia((page: AssertableInertia) =>
        page.where('events.0.label', 'Closed the issue').where('events.0.link.key', 'ENG-101').where('events.1.label', 'Opened an issue').where('incidents', []),
    );
});

test('a monitor back up before the wait opens no Linear issue at all', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    await irAccount(workspace, 'linear', irLinearSettings());
    const monitor = await irMonitor(workspace);

    await irDown(monitor);
    travel(3).minutes();
    await IncidentRouter.make().sweep();
    await irUp(monitor);
    travel(20).minutes();
    await IncidentRouter.make().sweep();

    expect(linear.calls).toStrictEqual([]);
    expect(await IntegrationIncident.query().count()).toBe(0);
});

test('when Linear’s reply to a new issue is lost, trying again finds it instead of opening another', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    await irAccount(workspace, 'linear', irLinearSettings({ minutes: 0 }));
    const monitor = await irMonitor(workspace);

    linear.failNext('issueCreate', 502, [], true);
    await irDown(monitor);
    expect((await IntegrationEvent.query().sole()).state).toBe('retrying');
    expect(issues(linear)).toHaveLength(1);

    travel(2).minutes();
    await IncidentRouter.make().sweep();
    expect(issues(linear)).toHaveLength(1);
    expect((await IntegrationEvent.query().sole()).state).toBe('sent');
    expect((await IntegrationIncident.query().sole()).external_key).toBe('ENG-101');
    expect(linear.ops()).toStrictEqual(['issueCreate', 'issue']);
});

test('a critical CVE opens a Linear issue, comments when more machines have it and closes when it’s fixed', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    await irAccount(workspace, 'linear', irLinearSettings());
    const web = await irMachine(workspace, 'web-1');
    const findings = [await irCve(web, 'CVE-2026-2001', 'critical', false)];
    await irCve(web, 'CVE-2026-2002', 'high', false);

    await IncidentRouter.make().vulnerabilities(workspace);
    expect(issues(linear)).toHaveLength(1);
    expect(issues(linear)[0]!.input.title).toBe('CVE-2026-2001 on web-1');

    findings.push(await irCve(await irMachine(workspace, 'web-2'), 'CVE-2026-2001', 'critical', false));
    await IncidentRouter.make().sweep();
    await IncidentRouter.make().sweep();
    let issue = issues(linear)[0]!;
    expect(issue.comments).toHaveLength(1);
    expect(issue.comments[0]).toContain('web-1, web-2');

    for (const finding of findings) await finding.forceFill({ resolved_at: now() }).save();
    await IncidentRouter.make().sweep();
    issue = issues(linear)[0]!;
    expect(issue.stateId).toBe('state-done');
    expect(issue.comments.at(-1)!.startsWith('Fixed: no machine has it any more.')).toBe(true);
});

test('a revoked Linear key fails the issue without trying again, and marks the account', async () => {
    const linear = FakeLinear.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await irAccount(workspace, 'linear', irLinearSettings({ minutes: 0 }));
    await integration.forceFill({ credentials: { api_key: 'lin_api_revoked0123456789abcdefghij' } }).save();

    await irDown(await irMonitor(workspace));
    const event = await IntegrationEvent.query().sole();
    expect(event.state).toBe('failed');
    expect(event.error).toBe('Linear turned the API key down. Check it’s copied in full and hasn’t been revoked.');
    expect((await integration.fresh())!.status).toBe(Integration.FAILING);
    expect(linear.issues).toStrictEqual({});

    travel(2).hours();
    await IncidentRouter.make().sweep();
    expect(linear.ops()).toStrictEqual(['issueCreate']);
});
