/** tests/Feature/MonitorsTest.php */
import crypto from 'node:crypto';
import net from 'node:net';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { MonitorCheck } from '@/server/models/MonitorCheck';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MonitorProbe } from '@/server/support/Monitors/MonitorProbe';
import { Sleep } from '@/server/laravel/sleep';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { filterIp } from '@/server/laravel/ip';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

beforeEach(() => {
    config({ 'monitors.check_certificates': false });

    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                if (host.includes('internal') || host.includes('nowhere')) return [];
                const bare = host.replace(/^[[\]]+|[[\]]+$/g, '');
                if (filterIp(bare)) return this.allowed(bare) ? [bare] : [];

                return ['93.184.215.14'];
            }
        })(),
    );
});

async function monitorWorkspace(plan: Plan | null = Plan.Pro): Promise<Workspace> {
    const factory = WorkspaceFactory.new();

    return (plan ? factory.onPlan(plan) : factory.trialExpired()).create();
}

function monitorsUrl(workspace: Workspace, path = '/monitors'): string {
    return workspace.url() + path;
}

function monitorPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        host: null,
        port: null,
        interval: 60,
        timeout: 10,
        expected_status: null,
        keyword: null,
        machine_id: null,
        alerts: true,
        ...overrides,
    };
}

async function makeMonitor(workspace: Workspace, overrides: Record<string, unknown> = {}): Promise<Monitor> {
    return workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        interval_seconds: 60,
        timeout_seconds: 10,
        status: 'pending',
        alerts: true,
        ...overrides,
    });
}

async function runMonitor(monitor: Monitor): Promise<Monitor> {
    await MonitorRunner.make().run([(await Monitor.query().with('workspace').find(monitor.id))!]);

    return (await monitor.fresh())!;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const openIncidentOf = async (monitor: Monitor) => monitor.related<MonitorIncident | null>('openIncident');

test('a monitor is created, and its address is checked first', async () => {
    const workspace = await monitorWorkspace();
    Http.fake({ '*': Http.response('ok') });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload())).assertRedirect().assertSessionHasNoErrors();

    const monitor = await Monitor.query().sole();
    expect(monitor.only(['name', 'type', 'url', 'interval_seconds'])).toEqual({ name: 'Shop', type: 'http', url: 'https://shop.example.com/', interval_seconds: 60 });

    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ url: 'http://10.0.0.5/' }))).assertSessionHasErrors({
        url: 'Private and internal addresses can’t be monitored from the panel.',
    });
    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ url: 'https://nowhere.example/' }))).assertSessionHasErrors({ url: 'Couldn’t find nowhere.example in DNS.' });
    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ type: 'tcp', host: '127.0.0.1', port: 5432 }))).assertSessionHasErrors('host');
    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ url: 'ftp://shop.example.com' }))).assertSessionHasErrors('url');
});

test('the plan sets how many monitors and how often they check', async () => {
    config({ 'serveros.hard_paywall': false });
    const workspace = await monitorWorkspace(Plan.Essential);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ interval: 60 }))).assertSessionHasErrors({ interval: 'Your plan checks at most every 3 minutes.' });

    for (let i = 1; i <= 10; i++) await makeMonitor(workspace, { name: `M${i}` });
    (await actingAs(owner).post(monitorsUrl(workspace), monitorPayload({ interval: 180 }))).assertSessionHasErrors('name');

    const none = await monitorWorkspace(null);
    (await actingAs(await ownerOf(none)).post(monitorsUrl(none), monitorPayload())).assertSessionHasErrors({ name: 'Choose a plan to add monitors.' });
});

test('two failures in a row take it down and alert; the next pass brings it back', async () => {
    Notification.fake();
    const workspace = await monitorWorkspace();
    await workspace.forceFill({ alert_webhook_url: 'https://hooks.slack.com/services/T/B/x' }).save();
    let monitor = await makeMonitor(workspace);
    let up = false;
    Http.fake((request: ClientRequest) => {
        if (request.url().includes('hooks.slack.com')) return Http.response('ok');

        return up ? Http.response('fine') : Http.response('nope', 503);
    });
    const owner = await ownerOf(workspace);

    monitor = await runMonitor(monitor);
    expect(monitor.status).toBe('pending');
    expect(monitor.failures).toBe(1);
    expect(monitor.last_error).toBe('Returned 503.');
    expect(await monitor.incidents().count()).toBe(0);
    Notification.assertNothingSent();

    monitor = await runMonitor(monitor);
    expect(monitor.status).toBe('down');
    expect((await openIncidentOf(monitor))!.cause).toBe('Returned 503.');
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'Shop is down');
    Http.assertSent(
        (r) => r.url().includes('hooks.slack.com') && r.data().event === 'monitor.down' && String(r.data().text).includes('Shop is down'),
    );

    await runMonitor(monitor);
    Notification.assertSentTimes(MonitorAlert, 1);

    up = true;
    monitor = await runMonitor(monitor);
    expect(monitor.status).toBe('up');
    expect(await openIncidentOf(monitor)).toBeNull();
    expect((await monitor.incidents().first())!.resolved_at).not.toBeNull();
    expect(monitor.uptime(1)).toBe(25.0);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'Shop is back up');
    expect(await MonitorCheck.query().count()).toBe(4);
});

test('only valid HTTPS checks are staggered before the request timeout starts', async () => {
    const workspace = await monitorWorkspace();
    const urls = ['https://first.example.com/', 'https://127.0.0.1/', 'http://plain.example.com/', 'https://second.example.com/', 'https://third.example.com/'];
    const monitors = await Promise.all(urls.map((url) => makeMonitor(workspace, { url, timeout_seconds: 2 })));
    Sleep.fake();
    Http.fake({ '*': Http.response('ok') });
    const results = await MonitorProbe.make().check(monitors);
    Sleep.assertSequence([25, 50]);
    expect(results[monitors[1].id].ok).toBe(false);
    expect(results[monitors[4].id].ok).toBe(true);
    Http.assertSentCount(4);
});

test('a keyword or an exact status can be required', async () => {
    const workspace = await monitorWorkspace();
    Http.fake({ '*': Http.response('<h1>Maintenance</h1>', 200) });

    const keyword = await runMonitor(await makeMonitor(workspace, { keyword: 'Add to cart' }));
    expect(keyword.last_error).toBe('“Add to cart” isn’t on the page.');

    const exact = await runMonitor(await makeMonitor(workspace, { expected_status: 204 }));
    expect(exact.last_error).toBe('Returned 200, expected 204.');

    const plain = await runMonitor(await makeMonitor(workspace, { keyword: 'maintenance' }));
    expect(plain.status).toBe('up');
});

test('a port is checked by connecting to it', async () => {
    config({ 'monitors.allow_private': true, 'serveros.edition': 'self-hosted' });
    const workspace = await monitorWorkspace();
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;

    const open = await runMonitor(await makeMonitor(workspace, { type: 'tcp', url: null, host: '127.0.0.1', port }));
    expect(open.status).toBe('up');

    await new Promise<void>((resolve) => server.close(() => resolve()));
    const closed = await runMonitor(await makeMonitor(workspace, { type: 'tcp', url: null, host: '127.0.0.1', port }));
    expect(closed.last_error).toBe('Connection refused.');
});

test('paused monitors are not checked, and pausing closes an open incident', async () => {
    const workspace = await monitorWorkspace();
    const monitor = await makeMonitor(workspace, { status: 'down', next_check_at: now().subMinute() });
    await monitor.incidents().create({ started_at: now().subMinutes(5), cause: 'Timed out' });

    (await actingAs(await ownerOf(workspace)).patch(monitorsUrl(workspace, `/monitors/${monitor.id}/pause`), { paused: true })).assertRedirect();

    expect((await monitor.fresh())!.paused).toBe(true);
    expect(await openIncidentOf((await monitor.fresh())!)).toBeNull();
    expect(await MonitorRunner.make().runDue()).toBe(0);
});

test('only due monitors in workspaces with a plan are checked', async () => {
    Http.fake({ '*': Http.response('ok') });
    const due = await makeMonitor(await monitorWorkspace(), { next_check_at: now().subSecond() });
    await makeMonitor(await monitorWorkspace(), { next_check_at: now().addMinute() });
    await makeMonitor(await monitorWorkspace(null), { next_check_at: now().subSecond() });

    await artisan('monitors:run').expectsOutput('Checked 1 monitor.').assertSuccessful();

    expect((await due.fresh())!.status).toBe('up');
    expect((await due.fresh())!.next_check_at!.isFuture()).toBe(true);
});

test('the monitors pages show status, uptime and history', async () => {
    const workspace = await monitorWorkspace();
    Http.fake({ '*': Http.response('ok') });
    const monitor = await runMonitor(await makeMonitor(workspace));
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(monitorsUrl(workspace))).assertInertia((page) =>
        page.component('workspace/Monitors').where('monitors.0.status', 'up').where('monitors.0.uptime30', 100).where('limit', 50).where('minInterval', 60),
    );

    (await actingAs(owner).get(monitorsUrl(workspace, `/monitors/${monitor.id}`))).assertInertia((page) =>
        page.component('workspace/MonitorShow').where('figures.uptime30', 100).has('chart.bars', 96).has('checks', 1).has('days', 90),
    );

    const other = await monitorWorkspace();
    (await actingAs(await ownerOf(other)).get(monitorsUrl(other, `/monitors/${monitor.id}`))).assertNotFound();
});

test('alerts go to a webhook that can be tested first', async () => {
    const workspace = await monitorWorkspace();
    Http.fake({ '*': Http.response('ok') });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(monitorsUrl(workspace, '/monitor-alerts'), { email: false, webhook: 'http://hooks.slack.com/x' })).assertSessionHasErrors('webhook');
    (await actingAs(owner).put(monitorsUrl(workspace, '/monitor-alerts'), { email: false, webhook: 'https://internal.example/hook' })).assertSessionHasErrors('webhook');
    (await actingAs(owner).put(monitorsUrl(workspace, '/monitor-alerts'), { email: false, webhook: 'https://hooks.slack.com/services/T/B/x' })).assertSessionHasNoErrors();

    expect((await workspace.fresh())!.alert_email).toBe(false);
    expect((await workspace.fresh())!.alert_webhook_url).toBe('https://hooks.slack.com/services/T/B/x');

    (await actingAs(owner).postJson(monitorsUrl(workspace, '/monitor-alerts/test'), { webhook: 'https://hooks.slack.com/services/T/B/x' })).assertJson({ ok: true });
    Http.assertSent((r) => r.data().event === 'test');
});

// Blocked until ported: `machines:watch` is App\Console\Commands\WatchMachines (machines). Runs once it is.
test('a server that stops reporting or fills its disk alerts once, then again when it is over', async () => {
    Notification.fake();
    const workspace = await monitorWorkspace();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subMinutes(2) }).save();
    const watch = () => new MachineWatcher().run();
    const owner = await ownerOf(workspace);

    expect(await watch()).toBe(0);

    await machine.forceFill({ last_seen_at: now().subSeconds(20), disconnected_at: now().subSeconds(15) }).save();
    expect(await watch()).toBe(0);
    await machine.forceFill({ disconnected_at: null }).save();

    await machine.forceFill({ last_seen_at: now().subMinutes(6) }).save();
    await artisan('machines:watch').expectsOutput('Sent 1 alert.').assertSuccessful();
    await artisan('machines:watch').expectsOutput('Sent 0 alerts.').assertSuccessful();
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1 stopped reporting');

    await machine.forceFill({ last_seen_at: now(), disk_percent: 93, disks: [{ mount: '/', used: 93 * 2 ** 30, total: 100 * 2 ** 30 }] }).save();
    await artisan('machines:watch').expectsOutput('Sent 2 alerts.').assertSuccessful();
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1 is reporting again');
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'web-1’s disk is 93% full' && n.lines.join(' ').includes('7 GB left'));

    await machine.forceFill({ disk_percent: 88 }).save();
    expect(await watch()).toBe(0);
    await machine.forceFill({ disk_percent: 70 }).save();
    await watch();
    await machine.forceFill({ disk_percent: 91 }).save();
    expect(await watch()).toBe(1);

    expect(await Activity.query().where('workspace_id', workspace.id).pluck('action')).toEqual(['machine.offline', 'machine.online', 'machine.disk_full', 'machine.disk_full']);

    const old = await MachineFactory.new().for(workspace).create({ name: 'retired', environment: 'production' });
    await old.forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subWeeks(3) }).save();
    await machine.forceFill({ disk_percent: 91 }).save();
    expect(await watch()).toBe(0);
    expect((await old.fresh())!.alert_state).toHaveProperty('offline');

    await machine.forceFill({ environment: 'development', last_seen_at: now().subHour(), alert_state: null }).save();
    expect(await watch()).toBe(0);
});

test('a service that stops or keeps restarting alerts, but not one stopped on purpose or replaced', async () => {
    Notification.fake();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await monitorWorkspace();
    const machine: Machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    const svc = (key: string, name: string, status: string) => ({ key, name, kind: 'app', manager: 'docker', status, ports: [] });
    const set = async (services: Record<string, unknown>[], stats: Record<string, unknown>) => {
        await machine
            .forceFill({
                uid: machine.uid ?? crypto.randomUUID(),
                last_seen_at: now(),
                inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services },
                service_stats: stats,
            })
            .save();
    };
    const stat = (restarts = 0) => ({ cpu: 1, restarts, at: now().getTimestamp() });
    const watch = () => new MachineWatcher().run();
    const owner = await ownerOf(workspace);

    await set([svc('docker:aaa', 'shop', 'running'), svc('docker:bbb', 'worker', 'running'), svc('docker:ccc', 'cron', 'running')], {
        'docker:aaa': stat(),
        'docker:bbb': stat(),
        'docker:ccc': stat(),
    });
    expect(await watch()).toBe(0);

    await set([svc('docker:aaa', 'shop', 'running'), svc('docker:bbb', 'worker', 'running'), svc('docker:ccc', 'cron', 'running')], { 'docker:bbb': stat(), 'docker:ccc': stat() });
    expect(await watch()).toBe(0);
    Http.assertSent((r) => r.url().endsWith('/commands') && ((r.data().command as { job: { type: string } }).job.type === 'discover'));

    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'service_action',
        service: 'docker:ccc',
        state: 'succeeded',
        command: { job: { type: 'service_action', action: 'stop' } },
        log: [],
    });
    await set([svc('docker:aaa', 'shop', 'failed'), svc('docker:ddd', 'worker', 'running'), svc('docker:ccc', 'cron', 'stopped')], { 'docker:ddd': stat() });
    expect(await watch()).toBe(1);
    expect(await watch()).toBe(0);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'shop stopped on web-1');

    (await actingAs(owner).get(`${workspace.url()}/`)).assertInertia((page) => page.where('issues.0.title', 'shop stopped on web-1').where('issues.0.action', 'See its logs'));

    await set([svc('docker:aaa', 'shop', 'running'), svc('docker:ddd', 'worker', 'running')], { 'docker:aaa': stat(), 'docker:ddd': stat(0) });
    expect(await watch()).toBe(1);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'shop is running again on web-1');

    await set([svc('docker:aaa', 'shop', 'running'), svc('docker:ddd', 'worker', 'running')], { 'docker:aaa': stat(), 'docker:ddd': stat(4) });
    expect(await watch()).toBe(1);
    expect(await watch()).toBe(0);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'worker keeps restarting on web-1');

    expect(await Activity.query().pluck('action')).toEqual(['service.down', 'service.up', 'service.crash_loop']);
});

test('the open incident is found even when a newer one was already resolved', async () => {
    const monitor = await makeMonitor(await monitorWorkspace(), { status: 'down' });
    const open = await monitor.incidents().create({ started_at: now().subHour(), cause: 'Still down' });
    await monitor.incidents().create({ started_at: now(), resolved_at: now(), cause: 'Already fixed' });

    expect((await openIncidentOf((await monitor.fresh())!))?.id).toBe(open.id);
    expect((await (await (await monitor.fresh())!.load('openIncident')).related<MonitorIncident | null>('openIncident'))?.id).toBe(open.id);
});

test('the newest open incident is returned when several are open', async () => {
    const monitor = await makeMonitor(await monitorWorkspace(), { status: 'down' });
    await monitor.incidents().create({ started_at: now().subHours(2), cause: 'Oldest' });
    const newest = await monitor.incidents().create({ started_at: now().subHour(), cause: 'Newest open' });

    expect((await openIncidentOf((await monitor.fresh())!))?.id).toBe(newest.id);
});

test('recovery closes the open incident even when a newer one is resolved', async () => {
    Http.fake({ '*': Http.response('ok') });
    const monitor = await makeMonitor(await monitorWorkspace(), { status: 'down', next_check_at: now().subSecond() });
    const open = await monitor.incidents().create({ started_at: now().subHour(), cause: 'Still down' });
    await monitor.incidents().create({ started_at: now(), resolved_at: now(), cause: 'Already fixed' });

    await runMonitor(monitor);

    expect((await monitor.fresh())!.status).toBe('up');
    expect((await open.fresh())!.resolved_at).not.toBeNull();
    expect(await openIncidentOf((await monitor.fresh())!)).toBeNull();
});
