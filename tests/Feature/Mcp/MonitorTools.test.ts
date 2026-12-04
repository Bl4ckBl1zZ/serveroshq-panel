/** tests/Feature/Mcp/MonitorToolsTest.php */
import crypto from 'node:crypto';
import net from 'node:net';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { McpToolCall } from '@/server/models/McpToolCall';
import { Monitor } from '@/server/models/Monitor';
import { MonitorCheck } from '@/server/models/MonitorCheck';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest } from '@tests/harness';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MonitorTools'], 'monitors.check_certificates': false });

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

async function monitorToolsSetup(plan: Plan | null = Plan.Pro): Promise<[Workspace, string]> {
    const factory = WorkspaceFactory.new();
    const workspace = await (plan ? factory.onPlan(plan) : factory.trialExpired()).create({ name: 'Acme' });

    return [workspace, await mcpKey(workspace)];
}

async function monitorToolsMonitor(workspace: Workspace, overrides: Row = {}): Promise<Monitor> {
    return (await workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        interval_seconds: 60,
        timeout_seconds: 10,
        status: 'pending',
        alerts: true,
        ...overrides,
    })) as Monitor;
}

async function monitorToolsMachine(workspace: Workspace, name = 'web-1'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return machine;
}

async function monitorToolsMember(workspace: Workspace, role = 'viewer'): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user.id, { role });

    return user;
}

async function monitorToolsActions(workspace: Workspace): Promise<string[]> {
    return Activity.query().where('workspace_id', workspace.id).orderBy('id').pluck<string>('action');
}

const fresh = async (monitor: Monitor) => (await monitor.fresh())! as Monitor;
const rows = (value: unknown) => value as Row[];
const pluck = (list: unknown, key: string) => rows(list).map((row) => row[key]);
const sorted = (values: unknown[]) => [...values].map(String).sort();
const firstWhere = (list: unknown, key: string, value: unknown) => rows(list).find((row) => row[key] === value)!;
const d = (result: { data: unknown }) => result.data as Row;

/** Pest's toMatchArray: each given key equals (not a subset). */
function matchArray(actual: unknown, expected: Row): void {
    const row = actual as Row;
    for (const [key, value] of Object.entries(expected)) {
        expect(row, key).toHaveProperty([key]);
        expect(row[key], key).toEqual(value);
    }
}

test('tools are listed by what the connection and role allow', async () => {
    const [workspace, key] = await monitorToolsSetup();

    const tools = rows((await mcpRequest(workspace, key, 'tools/list')).json('result.tools'));
    const all = Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, { annotations: Row; inputSchema: { required: string[]; properties: Record<string, Row> } }>;
    expect(sorted(Object.keys(all))).toEqual(
        sorted([
            'list_monitors',
            'get_monitor',
            'create_monitor',
            'update_monitor',
            'check_monitor_now',
            'pause_monitor',
            'resume_monitor',
            'mute_monitor',
            'unmute_monitor',
            'delete_monitor',
            'get_alert_settings',
            'update_alert_settings',
            'send_test_alert',
        ]),
    );
    expect(all.delete_monitor.annotations.destructiveHint).toBe(true);
    expect(all.delete_monitor.inputSchema.required).toEqual(['monitor', 'confirm']);
    expect(all.list_monitors.annotations.readOnlyHint).toBe(true);
    expect(all.create_monitor.annotations.readOnlyHint).toBe(false);
    expect(all.check_monitor_now.annotations.openWorldHint).toBe(true);
    expect(all.send_test_alert.annotations.openWorldHint).toBe(true);
    expect(all.pause_monitor.annotations.idempotentHint).toBe(true);
    expect(all.mute_monitor.inputSchema.properties.minutes.enum).toEqual([30, 60, 120, 240, 480, 1440]);

    const read = pluck((await mcpRequest(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'tools/list')).json('result.tools'), 'name');
    expect(sorted(read)).toEqual(sorted(['list_monitors', 'get_monitor', 'get_alert_settings']));

    const viewer = pluck((await mcpRequest(workspace, await mcpKey(workspace, await monitorToolsMember(workspace)), 'tools/list')).json('result.tools'), 'name');
    expect(sorted(viewer)).toEqual(sorted(['list_monitors', 'get_monitor', 'get_alert_settings']));
});

test('list_monitors shows status, uptime, alerts and the machine, and filters and pages', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const machine = await monitorToolsMachine(workspace);
    const shop = await monitorToolsMonitor(workspace, { status: 'up', machine_id: machine.id, last_response_ms: 120, last_checked_at: now(), status_changed_at: now().subHour() });
    shop.recordDay(true, 120);
    shop.recordDay(false, null);
    await shop.save();
    await monitorToolsMonitor(workspace, { name: 'API', url: 'https://api.example.com/health', status: 'down', last_error: 'Returned 503.', muted_until: now().addHour() });
    await monitorToolsMonitor(workspace, { name: 'Postgres', type: 'tcp', url: null, host: 'db.example.com', port: 5432, paused: true });
    await monitorToolsMonitor(await WorkspaceFactory.new().create(), { name: 'Theirs' });

    const all = await mcpCall(workspace, key, 'list_monitors');
    expect(all.error).toBe(false);
    expect(d(all).total).toBe(3);
    expect(pluck(d(all).monitors, 'name')).toEqual(['API', 'Postgres', 'Shop']);
    expect(d(all).plan).toEqual({ monitors: 3, monitorLimit: 50, minIntervalSeconds: 60 });

    const row = firstWhere(d(all).monitors, 'name', 'Shop');
    matchArray(row, {
        id: shop.id,
        type: 'http',
        target: 'https://shop.example.com/',
        status: 'up',
        responseMs: 120,
        intervalSeconds: 60,
        paused: false,
        machine: { id: machine.id, name: 'web-1', url: workspace.url() + '/machines/' + machine.id },
        url: workspace.url() + '/monitors/' + shop.id,
    });
    expect(row.uptime).toEqual({ last7Days: 50, last30Days: 50 });
    matchArray(row.alerts, { enabled: true, muted: false, mutedUntil: null });

    const postgres = firstWhere(d(all).monitors, 'name', 'Postgres');
    matchArray(postgres, { type: 'tcp', target: 'db.example.com:5432', status: 'paused', machine: null });
    expect((firstWhere(d(all).monitors, 'name', 'API').alerts as Row).muted).toBe(true);

    const names = async (args: Row) => pluck(d(await mcpCall(workspace, key, 'list_monitors', args)).monitors, 'name');
    expect(await names({ status: 'down' })).toEqual(['API']);
    expect(await names({ status: 'paused' })).toEqual(['Postgres']);
    expect(await names({ status: 'up' })).toEqual(['Shop']);
    expect(await names({ type: 'tcp' })).toEqual(['Postgres']);
    expect(await names({ machine: 'web-1' })).toEqual(['Shop']);
    expect(await names({ query: 'api.example' })).toEqual(['API']);
    expect(await names({ query: 'DB.EXAMPLE' })).toEqual(['Postgres']);
    expect(await names({ muted: true })).toEqual(['API']);
    expect(await names({ muted: false })).toEqual(['Postgres', 'Shop']);

    await machine.forceFill({ maintenance_until: now().addMinutes(30) }).save();
    expect(await names({ muted: true })).toEqual(['API', 'Shop']);
    const shopRow = rows(d(await mcpCall(workspace, key, 'list_monitors', { query: 'shop' })).monitors)[0];
    const shopAlerts = shopRow.alerts as Row;
    expect(shopAlerts.muted).toBe(true);
    expect(shopAlerts.mutedUntil).toBeNull();
    expect(shopAlerts.machineMaintenanceUntil).not.toBeNull();

    const page = await mcpCall(workspace, key, 'list_monitors', { limit: 2 });
    matchArray(page.data, { total: 3, count: 2, more: true });
    matchArray((await mcpCall(workspace, key, 'list_monitors', { limit: 2, offset: 2 })).data, { count: 1, more: false });

    expect((await mcpCall(workspace, key, 'list_monitors', { status: 'sleeping' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'list_monitors', { limit: 1000 })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'list_monitors', { machine: 'nope' })).text).toContain('No machine “nope”');
});

test('get_monitor shows history, incidents and alert state like the monitor page', async () => {
    const [workspace, key] = await monitorToolsSetup();
    await workspace.forceFill({ alert_email: false, alert_webhook_url: 'https://hooks.slack.com/services/T/B/secret' }).save();
    const monitor = await monitorToolsMonitor(workspace, { status: 'down', last_error: 'Timed out after 10 s.', expected_status: 204, keyword: 'cart', ssl_expires_at: now().addDays(20) });
    for (const [ok, ms, ago] of [
        [true, 100, 50],
        [true, 300, 40],
        [false, null, 30],
        [false, null, 20],
    ] as [boolean, number | null, number][]) {
        await MonitorCheck.query().create({ monitor_id: monitor.id, checked_at: now().subMinutes(ago), ok, response_ms: ms, status_code: ok ? 204 : null, error: ok ? null : 'Timed out after 10 s.' });
        monitor.recordDay(ok, ms);
    }
    await monitor.save();
    await monitor.incidents().create({ started_at: now().subDays(3), resolved_at: now().subDays(3).addMinutes(5), cause: 'Returned 500.' });
    const open = (await monitor.incidents().create({ started_at: now().subMinutes(20), cause: 'Timed out after 10 s.' })) as MonitorIncident;

    const result = await mcpCall(workspace, key, 'get_monitor', { monitor: 'shop' });
    expect(result.error).toBe(false);
    const data = d(result);
    matchArray(data.monitor, { id: monitor.id, status: 'down', error: 'Timed out after 10 s.' });
    matchArray((data.monitor as Row).settings, { type: 'http', url: 'https://shop.example.com/', intervalSeconds: 60, timeoutSeconds: 10, expectedStatus: 204, keyword: 'cart', alerts: true });
    expect(data.uptime).toEqual({ last24Hours: 50, last7Days: 50, last30Days: 50, last90Days: 50 });
    expect(data.days).toHaveLength(30);
    expect(rows(data.days).at(-1)).toEqual({ day: now().toDateString(), percent: 50 });
    matchArray(data.responseTime, { range: '24h', checks: 4, failed: 2, averageMs: 200, fastestMs: 100, slowestMs: 300 });
    expect((data.responseTime as Row).series).toHaveLength(24);
    expect(data.checks).toHaveLength(4);
    matchArray(rows(data.checks)[0], { ok: false, error: 'Timed out after 10 s.' });
    expect(data.incidents).toHaveLength(2);
    matchArray(rows(data.incidents)[0], { id: open.id, ongoing: true, cause: 'Timed out after 10 s.' });
    expect(rows(data.incidents)[1].seconds).toBe(300);
    expect((data.openIncident as Row).id).toBe(open.id);
    expect([19, 20]).toContain((data.certificate as Row).daysLeft);
    matchArray(data.alertState, { enabled: true, muted: false, channels: { email: false, webhook: true, telegram: false }, wouldAlert: true });

    expect(result.text).not.toContain('secret');

    const limited = d(await mcpCall(workspace, key, 'get_monitor', { monitor: String(monitor.id), checks: 1, incidents: 0, days: 90, range: '7d' }));
    expect(limited.checks).toHaveLength(1);
    expect(limited.incidents).toEqual([]);
    expect(limited.days).toHaveLength(90);
    expect((limited.responseTime as Row).range).toBe('7d');

    await monitor.forceFill({ muted_until: now().addHour() }).save();
    matchArray(d(await mcpCall(workspace, key, 'get_monitor', { monitor: monitor.id })).alertState, { muted: true, wouldAlert: false });

    await monitorToolsMonitor(workspace, { url: 'https://shop2.example.com/' });
    expect((await mcpCall(workspace, key, 'get_monitor', { monitor: 'Shop' })).text).toContain('Several monitors are called “Shop”');

    const theirs = await monitorToolsMonitor(await WorkspaceFactory.new().create(), { name: 'Theirs' });
    expect((await mcpCall(workspace, key, 'get_monitor', { monitor: theirs.id })).text).toContain('No monitor “' + theirs.id + '” in Acme');
    expect((await mcpCall(workspace, key, 'get_monitor', { monitor: 'Theirs' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'get_monitor', { monitor: 'sho' })).text).toContain('Did you mean: Shop');
});

test('create_monitor adds a monitor as the dialog does, and checks it straight away', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const machine = await monitorToolsMachine(workspace);
    Http.fake({ '*': Http.response('ok') });

    const result = await mcpCall(workspace, key, 'create_monitor', { url: 'https://www.shop.example.com/', machine: 'web-1' });
    expect(result.error).toBe(false);
    matchArray(d(result).monitor, { name: 'shop.example.com', type: 'http', target: 'https://www.shop.example.com/', intervalSeconds: 60 });
    matchArray((d(result).monitor as Row).settings, { timeoutSeconds: 10, alerts: true, machineId: machine.id });

    const monitor = (await Monitor.query().sole()) as Monitor;
    expect(monitor.workspace_id).toBe(workspace.id);
    expect(monitor.status).toBe('up');
    expect(await monitor.checks().count()).toBe(1);

    const activity = (await Activity.query().where('action', 'monitor.add').sole()) as Activity;
    expect(activity.subject).toBe('shop.example.com');
    expect(activity.user_id).toBe(workspace.owner_id);
    expect(activity.machine_id).toBe(machine.id);
    matchArray(activity.meta, { target: 'https://www.shop.example.com/', via: 'mcp' });

    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'http://10.0.0.5/' })).text).toContain('Private and internal addresses can’t be monitored from the panel.');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://nowhere.example/' })).text).toContain('Couldn’t find nowhere.example in DNS.');
    expect((await mcpCall(workspace, key, 'create_monitor', { type: 'tcp', host: '127.0.0.1', port: 5432 })).text).toContain('Private and internal addresses');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'ftp://shop.example.com' })).text).toContain('Enter a full address, starting with http:// or https://.');
    expect((await mcpCall(workspace, key, 'create_monitor', { type: 'tcp', host: 'db.example.com' })).text).toContain('port field is required');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://a.example.com', interval: 45 })).text).toContain('interval must be one of 30, 60, 180, 300, 600, 1800 seconds.');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://a.example.com', timeout: 60 })).text).toContain('timeout');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://a.example.com', machine: 'nope' })).text).toContain('No machine “nope”');
    expect((await mcpCall(workspace, key, 'create_monitor', {})).text).toContain('Invalid arguments');

    const theirs = await monitorToolsMachine(await WorkspaceFactory.new().create(), 'theirs');
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://b.example.com', machine: String(theirs.id) })).error).toBe(true);
    expect(await Monitor.query().count()).toBe(1);

    config({ 'monitors.allow_private': true, 'serveros.edition': 'self-hosted' });
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    const tcp = await mcpCall(workspace, key, 'create_monitor', { name: 'Postgres', host: '127.0.0.1', port, interval: 300, timeout: 5, alerts: false });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(tcp.error).toBe(false);
    matchArray(d(tcp).monitor, { type: 'tcp', target: `127.0.0.1:${port}`, intervalSeconds: 300 });
    matchArray((d(tcp).monitor as Row).settings, { url: null, timeoutSeconds: 5, alerts: false });
    expect(((await Monitor.query().where('type', 'tcp').sole()) as Monitor).status).toBe('up');

    expect(await Monitor.query().count()).toBe(2);
});

test('the plan sets how many monitors and how often they check', async () => {
    const [workspace, key] = await monitorToolsSetup(Plan.Essential);

    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://shop.example.com', interval: 60 })).text).toContain('Your plan checks at most every 3 minutes.');

    Http.fake({ '*': Http.response('ok') });
    expect((d(await mcpCall(workspace, key, 'create_monitor', { url: 'https://shop.example.com' })).monitor as Row).intervalSeconds).toBe(180);

    for (let i = 2; i <= 10; i++) {
        await monitorToolsMonitor(workspace, { name: `M${i}`, interval_seconds: 180 });
    }
    expect((await mcpCall(workspace, key, 'create_monitor', { url: 'https://more.example.com' })).text).toContain('Your plan includes 10 monitors. Remove one or upgrade to add more.');

    const [none, noneKey] = await monitorToolsSetup(null);
    expect((await mcpCall(none, noneKey, 'create_monitor', { url: 'https://shop.example.com' })).text).toContain('has no plan, so AI apps can');
});

test('changes need the right role and a connection that may make them', async () => {
    const [workspace] = await monitorToolsSetup();
    const monitor = await monitorToolsMonitor(workspace);
    const viewer = await mcpKey(workspace, await monitorToolsMember(workspace));
    const readOnly = await mcpKey(workspace, null, [Scopes.READ]);

    for (const [tool, args] of [
        ['create_monitor', { url: 'https://a.example.com' }],
        ['update_monitor', { monitor: monitor.id, name: 'X' }],
        ['pause_monitor', { monitor: monitor.id }],
        ['mute_monitor', { monitor: monitor.id }],
        ['delete_monitor', { monitor: monitor.id, confirm: 'Shop' }],
        ['update_alert_settings', { email: false }],
        ['send_test_alert', { webhook: 'https://hooks.slack.com/x' }],
        ['check_monitor_now', { monitor: monitor.id }],
    ] as [string, Row][]) {
        expect((await mcpCall(workspace, viewer, tool, args)).error).toBe(true);
        expect((await mcpCall(workspace, viewer, tool, args)).text).toContain('doesn’t allow that');
        expect((await mcpCall(workspace, readOnly, tool, args)).text).toContain('read-only');
    }

    const member = await mcpKey(workspace, await monitorToolsMember(workspace, 'member'));
    expect((await mcpCall(workspace, member, 'pause_monitor', { monitor: monitor.id })).error).toBe(false);

    expect((await fresh(monitor)).name).toBe('Shop');
    expect(await Monitor.query().count()).toBe(1);
});

test('update_monitor changes only what is given, under the same rules', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const machine = await monitorToolsMachine(workspace);
    const monitor = await monitorToolsMonitor(workspace, { keyword: 'cart', expected_status: 200, machine_id: machine.id, failures: 1, ssl_expires_at: now().addDays(40) });

    const renamed = await mcpCall(workspace, key, 'update_monitor', { monitor: 'Shop', name: 'Storefront', interval: 300 });
    expect(renamed.error).toBe(false);
    expect(sorted(d(renamed).changed as unknown[])).toEqual(sorted(['name', 'intervalSeconds']));
    matchArray((d(renamed).monitor as Row).settings, { url: 'https://shop.example.com/', keyword: 'cart', expectedStatus: 200, machineId: machine.id, intervalSeconds: 300 });
    expect((await fresh(monitor)).failures).toBe(1);
    expect(await monitorToolsActions(workspace)).toEqual(['monitor.update']);
    expect(((await Activity.query().latest('id').first()) as Activity).subject).toBe('Storefront');

    const cleared = await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, expected_status: 0, keyword: '', machine: '' });
    matchArray((d(cleared).monitor as Row).settings, { expectedStatus: null, keyword: null, machineId: null });
    expect((d(cleared).monitor as Row).machine).toBeNull();

    const moved = await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, host: 'db.example.com', port: 5432 });
    matchArray(d(moved).monitor, { type: 'tcp', target: 'db.example.com:5432' });
    expect(d(moved).note).toContain('now checks db.example.com:5432');
    const after = await fresh(monitor);
    expect(after.failures).toBe(0);
    expect(after.ssl_expires_at).toBeNull();
    expect(after.url).toBeNull();

    const count = (await monitorToolsActions(workspace)).length;
    expect(d(await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, port: 5432 })).changed).toEqual([]);
    expect(await monitorToolsActions(workspace)).toHaveLength(count);

    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id })).text).toContain('Nothing to change');
    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, type: 'http' })).text).toContain('url field is required');
    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, host: '192.168.1.10' })).text).toContain('Private and internal addresses can’t be monitored from the panel.');
    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, interval: 30 })).text).toContain('Your plan checks at most every 1 minutes.');
    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: monitor.id, name: 'x'.repeat(81) })).error).toBe(true);

    const theirs = await monitorToolsMonitor(await WorkspaceFactory.new().create());
    expect((await mcpCall(workspace, key, 'update_monitor', { monitor: theirs.id, name: 'Mine now' })).error).toBe(true);
    expect((await fresh(theirs)).name).toBe('Shop');
});

test('delete_monitor needs the name typed to confirm', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const monitor = await monitorToolsMonitor(workspace);
    await MonitorCheck.query().create({ monitor_id: monitor.id, checked_at: now(), ok: true });

    expect((await mcpCall(workspace, key, 'delete_monitor', { monitor: monitor.id })).text).toContain('confirm set to the monitor’s name exactly: “Shop”');
    expect((await mcpCall(workspace, key, 'delete_monitor', { monitor: monitor.id, confirm: 'shop' })).text).toContain('confirm doesn’t match');
    expect(await Monitor.query().count()).toBe(1);

    const result = await mcpCall(workspace, key, 'delete_monitor', { monitor: monitor.id, confirm: 'Shop' });
    expect(result.error).toBe(false);
    expect(d(result).removed).toEqual({ id: monitor.id, name: 'Shop', target: 'https://shop.example.com/' });
    expect(await Monitor.query().count()).toBe(0);
    expect(await MonitorCheck.query().count()).toBe(0);
    expect(await monitorToolsActions(workspace)).toEqual(['monitor.remove']);

    const theirs = await monitorToolsMonitor(await WorkspaceFactory.new().create());
    expect((await mcpCall(workspace, key, 'delete_monitor', { monitor: theirs.id, confirm: 'Shop' })).error).toBe(true);
    expect(await theirs.fresh()).not.toBeNull();
});

test('check_monitor_now checks it and says what it found', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const monitor = await monitorToolsMonitor(workspace);
    let up = false;
    Http.fake(() => (up ? Http.response('fine') : Http.response('nope', 503)));

    const failed = await mcpCall(workspace, key, 'check_monitor_now', { monitor: 'Shop' });
    expect(failed.error).toBe(false);
    matchArray(d(failed).check, { ok: false, statusCode: 503, error: 'Returned 503.' });
    expect((d(failed).monitor as Row).status).toBe('pending');
    expect(d(failed).note).toContain('1 more failed check in a row and it counts as down');

    expect(d(await mcpCall(workspace, key, 'check_monitor_now', { monitor: 'Shop' })).note).toBe('Shop is down: Returned 503.');
    expect((await fresh(monitor)).status).toBe('down');
    expect(await monitor.openIncident().exists()).toBe(true);

    up = true;
    const back = await mcpCall(workspace, key, 'check_monitor_now', { monitor: monitor.id });
    expect((d(back).check as Row).ok).toBe(true);
    expect((d(back).monitor as Row).status).toBe('up');
    expect(d(back).note).toBe('Shop is up.');
    expect(await MonitorCheck.query().count()).toBe(3);

    await monitor.forceFill({ paused: true }).save();
    expect((await mcpCall(workspace, key, 'check_monitor_now', { monitor: monitor.id })).text).toContain('Shop is paused');

    const theirs = await monitorToolsMonitor(await WorkspaceFactory.new().create());
    expect((await mcpCall(workspace, key, 'check_monitor_now', { monitor: theirs.id })).error).toBe(true);
    expect(await theirs.checks().count()).toBe(0);
});

test('pausing closes an open incident and resuming checks it again', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const monitor = await monitorToolsMonitor(workspace, { status: 'down', failures: 3 });
    await monitor.incidents().create({ started_at: now().subMinutes(5), cause: 'Timed out' });

    const paused = await mcpCall(workspace, key, 'pause_monitor', { monitor: 'Shop' });
    expect((d(paused).monitor as Row).status).toBe('paused');
    const after = await fresh(monitor);
    expect(after.paused).toBe(true);
    expect(after.status).toBe('pending');
    expect(after.failures).toBe(0);
    expect(await after.openIncident().first()).toBeNull();

    expect(d(await mcpCall(workspace, key, 'pause_monitor', { monitor: 'Shop' })).note).toBe('Shop was already paused.');

    const resumed = await mcpCall(workspace, key, 'resume_monitor', { monitor: 'Shop' });
    expect((d(resumed).monitor as Row).status).toBe('pending');
    expect((await fresh(monitor)).paused).toBe(false);
    expect((await fresh(monitor)).next_check_at!.lte(now())).toBe(true);
    expect(d(await mcpCall(workspace, key, 'resume_monitor', { monitor: 'Shop' })).note).toBe('Shop isn’t paused.');

    expect(await monitorToolsActions(workspace)).toEqual(['monitor.pause', 'monitor.resume']);
});

test('mute_monitor holds alerts for a while and unmute_monitor ends it', async () => {
    const [workspace, key] = await monitorToolsSetup();
    const machine = await monitorToolsMachine(workspace);
    const monitor = await monitorToolsMonitor(workspace, { machine_id: machine.id });

    const muted = await mcpCall(workspace, key, 'mute_monitor', { monitor: 'Shop', minutes: 240 });
    expect(muted.error).toBe(false);
    expect(((d(muted).monitor as Row).alerts as Row).muted).toBe(true);
    expect(await (await fresh(monitor)).muted()).toBe(true);
    expect((await fresh(monitor)).muted_until!.diffInMinutes(now().addMinutes(240), true)).toBeLessThan(1);
    const activity = (await Activity.query().where('action', 'monitor.mute').sole()) as Activity;
    matchArray(activity.meta, { minutes: 240, via: 'mcp' });
    expect(activity.machine_id).toBe(machine.id);

    await mcpCall(workspace, key, 'mute_monitor', { monitor: 'Shop' });
    expect((await fresh(monitor)).muted_until!.diffInMinutes(now().addHour(), true)).toBeLessThan(1);
    expect((await mcpCall(workspace, key, 'mute_monitor', { monitor: 'Shop', minutes: 7 })).text).toContain('minutes must be one of 30, 60, 120, 240, 480, 1440.');

    const unmuted = await mcpCall(workspace, key, 'unmute_monitor', { monitor: 'Shop' });
    expect(d(unmuted).note).toBe('Alerts for Shop are on again.');
    expect((await fresh(monitor)).muted_until).toBeNull();
    expect(d(await mcpCall(workspace, key, 'unmute_monitor', { monitor: 'Shop' })).note).toBe('Shop wasn’t muted.');

    await machine.forceFill({ maintenance_until: now().addHour() }).save();
    expect(d(await mcpCall(workspace, key, 'unmute_monitor', { monitor: 'Shop' })).note).toContain('Its machine web-1 is in maintenance until');

    expect(await monitorToolsActions(workspace)).toEqual(['monitor.mute', 'monitor.mute', 'monitor.unmute']);
});

test('alert settings never give the webhook back, and change as the dialog does', async () => {
    const [workspace, key] = await monitorToolsSetup();
    await workspace.forceFill({ alert_webhook_url: 'https://hooks.slack.com/services/T/B/secret' }).save();
    const admin = await monitorToolsMember(workspace, 'admin');
    await workspace.members().updateExistingPivot(admin.id, { alert_emails: 'problems' });
    await monitorToolsMonitor(workspace, { alerts: false });
    await monitorToolsMonitor(workspace, { name: 'API', muted_until: now().addHour() });

    const owner = await mcpCall(workspace, key, 'get_alert_settings');
    matchArray(owner.data, {
        webhook: { set: true, host: 'hooks.slack.com' },
        monitors: { total: 2, alertsOff: 1, muted: 1 },
        canChange: true,
    });
    const email = d(owner).email as Row;
    expect(email.on).toBe(true);
    expect(Object.fromEntries(rows(email.recipients).map((r) => [r.role, r.gets]))).toEqual({ admin: 'problems', owner: 'all' });
    expect(owner.text).not.toContain('secret');

    const viewer = await mcpCall(workspace, await mcpKey(workspace, await monitorToolsMember(workspace)), 'get_alert_settings');
    expect(d(viewer).webhook).toEqual({ set: true, host: null });
    expect((d(viewer).email as Row).recipients).toBeNull();
    expect(d(viewer).canChange).toBe(false);

    const saved = await mcpCall(workspace, key, 'update_alert_settings', { email: false });
    expect(saved.error).toBe(false);
    expect((d(saved).email as Row).on).toBe(false);
    expect((await workspace.fresh())!.alert_webhook_url).toBe('https://hooks.slack.com/services/T/B/secret');

    expect((await mcpCall(workspace, key, 'update_alert_settings', { webhook: 'http://hooks.slack.com/x' })).text).toContain('https://');
    expect((await mcpCall(workspace, key, 'update_alert_settings', { webhook: 'https://internal.example/hook' })).text).toContain('That address can’t be reached from the panel.');
    expect((await mcpCall(workspace, key, 'update_alert_settings', {})).text).toContain('Nothing to change');
    expect((await workspace.fresh())!.alert_webhook_url).toBe('https://hooks.slack.com/services/T/B/secret');

    const changed = await mcpCall(workspace, key, 'update_alert_settings', { webhook: 'https://discord.com/api/webhooks/1/token' });
    expect(d(changed).webhook).toEqual({ set: true, host: 'discord.com' });
    expect(changed.text).not.toContain('token');
    const afterChange = (await workspace.fresh())!;
    expect(afterChange.alert_webhook_url).toBe('https://discord.com/api/webhooks/1/token');
    expect(afterChange.alert_email).toBe(false);

    await mcpCall(workspace, key, 'update_alert_settings', { webhook: '', email: true });
    const cleared = (await workspace.fresh())!;
    expect(cleared.alert_webhook_url).toBeNull();
    expect(cleared.alert_email).toBe(true);

    const metas = ((await Activity.query().where('action', 'alerts.update').orderBy('id').get()) as Activity[]).map((a) => {
        const meta = a.meta as Row;
        return [meta.email, meta.webhook, meta.via];
    });
    expect(metas).toEqual([
        [false, true, 'mcp'],
        [false, true, 'mcp'],
        [true, false, 'mcp'],
    ]);
});

test('send_test_alert posts to the webhook given or the saved one', async () => {
    const [workspace, key] = await monitorToolsSetup();
    Http.fake((request: ClientRequest) => (request.url().includes('broken') ? Http.response('no', 404) : Http.response('ok')));

    expect((await mcpCall(workspace, key, 'send_test_alert')).text).toContain('No webhook is set');

    const given = await mcpCall(workspace, key, 'send_test_alert', { webhook: 'https://hooks.slack.com/services/T/B/x' });
    matchArray(given.data, { ok: true, error: null, webhook: 'given', host: 'hooks.slack.com' });
    Http.assertSent((r: ClientRequest) => r.url() === 'https://hooks.slack.com/services/T/B/x' && r.data().event === 'test' && String(r.data().text).includes('alerts for Acme will arrive here'));

    await workspace.forceFill({ alert_webhook_url: 'https://hooks.example.com/broken' }).save();
    const saved = await mcpCall(workspace, key, 'send_test_alert');
    matchArray(saved.data, { ok: false, error: 'The webhook answered 404.', webhook: 'saved' });
    expect(saved.text).not.toContain('/broken');

    expect((await mcpCall(workspace, key, 'send_test_alert', { webhook: 'http://hooks.slack.com/x' })).text).toContain('https://');
    expect(d(await mcpCall(workspace, key, 'send_test_alert', { webhook: 'https://internal.example/x' })).error).toBe('That address can’t be reached from the panel.');

    for (let i = 1; i <= 7; i++) {
        await mcpCall(workspace, key, 'send_test_alert', { webhook: 'https://hooks.slack.com/services/T/B/x' });
    }
    expect((await mcpCall(workspace, key, 'send_test_alert', { webhook: 'https://hooks.slack.com/services/T/B/x' })).text).toContain('That’s a lot of test alerts in a minute.');
});

test('the call log never keeps an alert webhook address', async () => {
    const [workspace, key] = await monitorToolsSetup();
    Http.fake();

    await mcpCall(workspace, key, 'update_alert_settings', { webhook: 'https://discord.com/api/webhooks/1/token' });
    await mcpCall(workspace, key, 'send_test_alert', { webhook: 'https://hooks.slack.com/services/T/B/x' });

    const logged = await McpToolCall.query().whereIn('tool', ['update_alert_settings', 'send_test_alert']).pluck('arguments');
    expect(logged).toEqual([{ webhook: '[hidden]' }, { webhook: '[hidden]' }]);
    const all = JSON.stringify(await McpToolCall.query().pluck('arguments'));
    expect(all).not.toContain('webhooks/1/token');
    expect(all).not.toContain('T/B/x');
});
