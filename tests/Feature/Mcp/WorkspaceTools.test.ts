/** tests/Feature/Mcp/WorkspaceToolsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now, travelBack, travelTo } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { McpContext } from '@/server/mcp/McpContext';
import { Scopes } from '@/server/mcp/Scopes';
import { Issues } from '@/server/mcp/tools/Workspace/Issues';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, mcpRequest, type AssertableInertia } from '@tests/harness';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\WorkspaceTools'] });
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

/** Pest's toMatchArray: each listed key equals (deeply) the expected value. */
function matchArray(actual: unknown, expected: Row): void {
    expect(actual).toBeTypeOf('object');
    for (const [key, value] of Object.entries(expected)) expect((actual as Row)[key], key).toEqual(value);
}

const column = (rows: unknown, key: string): unknown[] => (rows as Row[]).map((row) => row[key]);

async function wsToolsWorkspace(): Promise<[Workspace, Machine, Monitor]> {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7', environment: 'production', provider: 'Hetzner' });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            backup_schedule: 'daily',
            last_backup_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:abc123def456', name: 'serveros-umami-umami-1', kind: 'web', manager: 'compose', status: 'exited', ports: [3000], details: { managed: 'true' } },
                    { key: 'nginx.service', name: 'nginx.service', kind: 'proxy', manager: 'systemd', status: 'activating', ports: [80, 443] },
                ],
            },
            alert_state: {
                services: {
                    down: { 'docker:abc123def456': now().subMinutes(5).getTimestamp() },
                    looping: { 'nginx.service': true },
                },
            },
        })
        .save();

    const monitor = (await workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        machine_id: machine.id,
        status: 'down',
        last_error: 'Returned 502.',
        interval_seconds: 60,
        timeout_seconds: 10,
        status_changed_at: now().subMinutes(2),
    })) as Monitor;
    await workspace.workflows().create({ name: 'Redeploy umami', enabled: true, graph: { nodes: [], edges: [] } });

    return [workspace, machine, monitor];
}

async function wsToolsMember(workspace: Workspace, role: WorkspaceRole = WorkspaceRole.Viewer, attributes: Row = {}): Promise<User> {
    const user = await UserFactory.new().create(attributes);
    await workspace.members().attach(user, { role });
    return user;
}

async function wsToolsHomeIssues(workspace: Workspace, user: User | null = null): Promise<Row[]> {
    return (await actingAs(user ?? (await ownerOf(workspace))).get(`${workspace.url()}/`)).inertiaProps('issues') as Row[];
}

test('the group offers its tools, the write one only to connections and roles that may change things', async () => {
    const [workspace] = await wsToolsWorkspace();
    const names = async (key: string) => column((await mcpRequest(workspace, key, 'tools/list')).assertOk().json('result.tools'), 'name');

    expect(await names(await mcpKey(workspace))).toEqual(['get_workspace', 'search', 'list_issues', 'dismiss_issues', 'get_activity']);
    expect(await names(await mcpKey(workspace, null, [Scopes.READ]))).toEqual(['get_workspace', 'search', 'list_issues', 'get_activity']);
    expect(await names(await mcpKey(workspace, await wsToolsMember(workspace)))).toEqual(['get_workspace', 'search', 'list_issues', 'get_activity']);
    expect(await names(await mcpKey(workspace, await wsToolsMember(workspace, WorkspaceRole.Member)))).toContain('dismiss_issues');

    const list = (await mcpRequest(workspace, await mcpKey(workspace), 'tools/list')).json('result.tools') as Row[];
    const tools = Object.fromEntries(list.map((tool) => [tool.name as string, tool])) as Record<string, { annotations: Row; inputSchema: Row }>;
    matchArray(tools.dismiss_issues.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(tools.search.inputSchema.required).toEqual(['query']);
    expect(tools.get_activity.annotations.readOnlyHint).toBe(true);
});

test('get_workspace counts what needs attention as the Home badge does', async () => {
    const [workspace] = await wsToolsWorkspace();

    const result = await mcpCall(workspace, await mcpKey(workspace), 'get_workspace');

    const badge = (await wsToolsHomeIssues(workspace)).filter((issue) => issue.severity !== 'notice').length;
    const data = result.data as { counts: Row };
    expect(result.error).toBe(false);
    expect(badge).toBe(3);
    expect(data.counts.needsAttention).toBe(badge);
    expect(data.counts.monitors).toBe(1);
});

test('search finds machines, services, monitors and workflows like ⌘K, with ids to act on', async () => {
    const [workspace, machine, monitor] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    const key = await mcpKey(workspace);
    const search = async (args: Row) => (await mcpCall(workspace, key, 'search', args)).data as Record<string, Row[] & Row>;

    const umami = await mcpCall(workspace, key, 'search', { query: 'UMAMI' });
    const data = umami.data as Record<string, unknown>;
    expect(umami.error).toBe(false);
    expect(data.query).toBe('umami');
    expect(data.machines).toEqual([]);
    expect(data.services).toHaveLength(1);
    matchArray((data.services as Row[])[0], {
        key: 'docker:abc123def456',
        machine: { id: machine.id, name: 'web-1' },
        foundAs: 'serveros-umami-umami-1',
        shownAs: 'Umami',
        status: 'exited',
        url: `${workspace.url()}/machines/${machine.id}/services/docker%3Aabc123def456`,
    });
    expect(data.monitors).toEqual([]);
    matchArray((data.workflows as Row[])[0], { name: 'Redeploy umami', enabled: true });
    expect(data.total).toBe(2);
    expect(data.more).toEqual([]);

    matchArray((await search({ query: '203.0.113' })).machines[0], { id: machine.id, name: 'web-1', status: 'online', environment: 'production' });
    matchArray((await search({ query: 'shop.example' })).monitors[0], { id: monitor.id, status: 'down', muted: false, target: 'https://shop.example.com/', machineId: machine.id });
    (await actingAs(owner).getJson(`${workspace.url()}/search?q=umami`)).assertJsonPath('services.0.label', 'Umami').assertJsonCount(1, 'workflows');

    await machine.forceFill({ service_labels: { 'nginx.service': 'Front door' } }).save();
    matchArray((await search({ query: 'front' })).services[0], { key: 'nginx.service', label: 'Front door', name: 'Front door', shownAs: 'Front door' });
    (await actingAs(owner).getJson(`${workspace.url()}/search?q=front`)).assertJsonPath('services.0.label', 'Front door');

    await monitor.forceFill({ muted_until: now().addHour() }).save();
    matchArray((await search({ query: 'shop' })).monitors[0], { status: 'down', muted: true });
    await monitor.forceFill({ paused: true }).save();
    matchArray((await search({ query: 'shop' })).monitors[0], { status: 'paused', muted: false });

    const only = await search({ query: 'umami', kinds: ['workflows'] });
    expect(Object.keys(only)).toEqual(['query', 'workflows', 'more', 'total']);
});

test('search limits each kind and says when there are more', async () => {
    const [workspace] = await wsToolsWorkspace();
    await workspace.forceFill({ plan: Plan.Business, trial_ends_at: null }).save();
    for (let i = 1; i <= 7; i++) {
        await MachineFactory.new().for(workspace).create({ name: `db-${i}` });
    }
    const key = await mcpKey(workspace);

    const fallback = (await mcpCall(workspace, key, 'search', { query: 'db-' })).data as Row;
    expect(fallback.machines).toHaveLength(5);
    expect(column(fallback.machines, 'name')).toEqual(['db-1', 'db-2', 'db-3', 'db-4', 'db-5']);
    expect(fallback.more).toEqual(['machines']);

    const two = (await mcpCall(workspace, key, 'search', { query: 'db-', limit: 25 })).data as Row;
    expect(two.machines).toHaveLength(7);
    expect(two.more).toEqual([]);
});

test('search checks its arguments and stays inside the workspace', async () => {
    const [workspace] = await wsToolsWorkspace();
    const [other] = await wsToolsWorkspace();
    const key = await mcpKey(workspace);

    matchArray(await mcpCall(workspace, key, 'search', { query: '   ' }), { error: true });
    expect((await mcpCall(workspace, key, 'search', {})).text).toContain('query');
    expect((await mcpCall(workspace, key, 'search', { query: 'web', limit: 26 })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'search', { query: 'web', kinds: ['secrets'] })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'search', { query: 'a'.repeat(101) })).error).toBe(true);

    const mine = ((await mcpCall(workspace, key, 'search', { query: 'web-1' })).data as Row).machines as Row[];
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe(await workspace.machines().value('id'));
    expect((((await mcpCall(other, await mcpKey(other), 'search', { query: 'web-1' })).data as Row).machines as Row[])[0].id).toBe(await other.machines().value('id'));

    await workspace.monitors().create({ name: 'my_shop', type: 'tcp', host: 'db.internal', port: 5432, interval_seconds: 60, timeout_seconds: 10, status: 'up' });
    await workspace.monitors().create({ name: 'myxshop', type: 'tcp', host: 'db2.internal', port: 5432, interval_seconds: 60, timeout_seconds: 10, status: 'up' });
    expect(((await mcpCall(workspace, key, 'search', { query: '%' })).data as Row).total).toBe(0);
    expect(column(((await mcpCall(workspace, key, 'search', { query: 'my_shop' })).data as Row).monitors, 'name')).toEqual(['my_shop']);
    matchArray((((await mcpCall(workspace, key, 'search', { query: 'DB2.INTERNAL' })).data as Row).monitors as Row[])[0], { name: 'myxshop', target: 'db2.internal:5432', type: 'tcp' });
});

test('list_issues gives what the Home shows, with what each is about and what to do', async () => {
    const [workspace, machine, monitor] = await wsToolsWorkspace();
    await machine.forceFill({ disks: [{ mount: '/', used: 76 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 95 }).save();

    const result = await mcpCall(workspace, await mcpKey(workspace, await wsToolsMember(workspace)), 'list_issues');
    expect(result.error).toBe(false);
    const data = result.data as Row & { issues: Row[] };
    const home = await wsToolsHomeIssues(workspace);

    expect(column(data.issues, 'id')).toEqual(column(home, 'id'));
    expect(column(data.issues, 'title')).toEqual(column(home, 'title'));
    expect(column(data.issues, 'detail')).toEqual(column(home, 'detail'));
    expect(data.needsAttention).toBe(4);
    expect(data.counts).toEqual({ critical: 4, warning: 0, notice: 0 });
    expect(data.matching).toBe(4);
    expect(data.truncated).toBe(false);

    const byKind = Object.fromEntries(data.issues.map((issue) => [issue.kind as string, issue])) as Record<string, Row & { service: Row }>;
    expect(Object.keys(byKind).sort()).toEqual(['machine.disk', 'monitor.down', 'service.crash_loop', 'service.down']);

    matchArray(byKind['monitor.down'], {
        id: `monitor-${monitor.id}-down`,
        severity: 'critical',
        title: 'Shop is down',
        monitor: { id: monitor.id, name: 'Shop', target: 'https://shop.example.com/' },
        machine: { id: machine.id, name: 'web-1' },
        service: null,
        action: 'Open monitor',
        url: `${workspace.url()}/monitors/${monitor.id}`,
    });
    expect(byKind['monitor.down'].fix).toContain('Returned 502.');
    expect(byKind['monitor.down'].since).not.toBeNull();

    matchArray(byKind['service.down'], {
        id: `service-${machine.id}-docker:abc123def456-down`,
        title: 'serveros-umami-umami-1 stopped on web-1',
        service: { key: 'docker:abc123def456', name: 'serveros-umami-umami-1', url: `${workspace.url()}/machines/${machine.id}/services/docker%3Aabc123def456` },
        machine: { id: machine.id, name: 'web-1' },
        action: 'See its logs',
    });
    expect(byKind['service.down'].url).toBe(`${workspace.url()}/logs?machine=${machine.id}&service=serveros-umami-umami-1`);

    expect(byKind['service.crash_loop'].service.key).toBe('nginx.service');
    expect(byKind['machine.disk'].fix).toContain('on / (4 GB left)');
    expect(byKind['machine.disk'].monitor).toBeNull();
});

test('list_issues filters by severity and machine', async () => {
    const [workspace, machine, monitor] = await wsToolsWorkspace();
    const quiet = await MachineFactory.new().for(workspace).create({ name: 'staging-1', environment: 'staging', last_backup_at: now() });
    await quiet.forceFill({ uid: Str.uuid(), last_seen_at: now().subMinutes(10) }).save();
    const key = await mcpKey(workspace);
    const issues = async (args: Row = {}) => (await mcpCall(workspace, key, 'list_issues', args)).data as Row & { issues: Row[] };

    expect((await issues()).counts).toEqual({ critical: 3, warning: 1, notice: 0 });

    const critical = await issues({ severity: 'critical' });
    expect([...new Set(column(critical.issues, 'severity'))]).toEqual(['critical']);
    expect(critical.matching).toBe(3);
    expect(critical.needsAttention).toBe(4);

    const staging = await issues({ machine: 'staging-1' });
    expect(column(staging.issues, 'kind')).toEqual(['machine.offline']);
    expect(staging.issues[0].fix).toContain('systemctl restart serverosd');

    const web = await issues({ machine: machine.id });
    expect(column(web.issues, 'id')).toContain(`monitor-${monitor.id}-down`);
    expect(web.matching).toBe(3);

    const one = await issues({ limit: 1 });
    expect(one.issues).toHaveLength(1);
    expect(one.truncated).toBe(true);
    expect(one.matching).toBe(4);

    const [other] = await wsToolsWorkspace();
    matchArray(await mcpCall(workspace, key, 'list_issues', { machine: await other.machines().value('id') }), { error: true });
    expect((await mcpCall(workspace, key, 'list_issues', { severity: 'meh' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'list_issues', { machine: ['web-1'] })).error).toBe(true);
});

test('maintenance and muted monitors show as notices, with nothing to fix', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    await machine.forceFill({ maintenance_until: now().addHour(), maintenance_reason: 'Kernel upgrade' }).save();

    const data = (await mcpCall(workspace, await mcpKey(workspace), 'list_issues')).data as Row & { issues: Row[]; counts: Row };
    const first = (kind: string) => data.issues.find((issue) => issue.kind === kind)!;
    expect(data.needsAttention).toBe(0);
    expect(data.counts.notice).toBe(4);
    expect(String(first('machine.maintenance').fix).startsWith('Nothing to fix')).toBe(true);
    expect(String(first('machine.maintenance').title).startsWith('web-1 is in maintenance until')).toBe(true);
    expect(first('monitor.down').title).toBe('Shop is down (muted)');
});

test('backup problems name the machine and point at the backups page', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'db-1', environment: 'production', last_backup_at: null });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            backup_schedule: 'off',
            inventory: { services: [{ key: 'docker:pg', name: 'postgres', status: 'running', details: { managed: 'true' } }] },
        })
        .save();
    const backup = await machine.backups().create({ service: 'docker:pg', service_name: 'postgres', trigger: 'manual', state: 'failed' });
    await backup.forceFill({ error: 'Destination refused the upload.', finished_at: now() }).save();

    const issue = ((await mcpCall(workspace, await mcpKey(workspace), 'list_issues')).data as { issues: Row[] }).issues[0];
    matchArray(issue, {
        id: `backup-${machine.id}-failed`,
        kind: 'backup.failed',
        severity: 'warning',
        machine: { id: machine.id, name: 'db-1' },
        url: `${workspace.url()}/backups`,
    });
    expect(issue.detail).toContain('Destination refused the upload.');
});

test('dismiss_issues marks items as read for everyone, like the Home, and notes it in the activity', async () => {
    const [workspace, , monitor] = await wsToolsWorkspace();
    const member = await wsToolsMember(workspace, WorkspaceRole.Member, { name: 'Grace' });
    const viewer = await wsToolsMember(workspace);
    const key = await mcpKey(workspace, member);
    const down = `monitor-${monitor.id}-down`;

    const result = await mcpCall(workspace, key, 'dismiss_issues', { ids: [down, 'machine-999999-offline'] });
    expect(result.error).toBe(false);
    matchArray(result.data, { marked: 1, notListed: ['machine-999999-offline'], left: 2, needsAttention: 2 });

    expect(column(await wsToolsHomeIssues(workspace, viewer), 'id')).not.toContain(down);
    expect(column(((await mcpCall(workspace, key, 'list_issues')).data as Row).issues, 'id')).not.toContain(down);

    const entry = await Activity.query().where('action', 'issues.dismiss').sole();
    expect(entry.user_id).toBe(member.id);
    expect(entry.subject).toBe('1 item');
    expect(entry.machine_id).toBeNull();
    matchArray(entry.meta, { via: 'mcp', client: 'Test key', tool: 'dismiss_issues' });
    expect((entry.meta as Row).call).toBe((await McpToolCall.query().where('tool', 'dismiss_issues').sole()).call_id);

    matchArray((await mcpCall(workspace, key, 'dismiss_issues', { ids: [down] })).data, { marked: 0, notListed: [down] });
    expect(await Activity.query().where('action', 'issues.dismiss').count()).toBe(1);

    matchArray((await mcpCall(workspace, key, 'dismiss_issues', { all: true })).data, { marked: 2, left: 0, needsAttention: 0 });
    expect(await Activity.query().where('action', 'issues.dismiss').latest('id').value('subject')).toBe('2 items');
    expect(await wsToolsHomeIssues(workspace)).toEqual([]);

    await monitor.forceFill({ status_changed_at: now().addMinute() }).save();
    expect(column(await wsToolsHomeIssues(workspace), 'id')).toContain(down);
});

test('dismiss_issues needs a role that manages machines and a connection that may change things', async () => {
    const [workspace, , monitor] = await wsToolsWorkspace();
    const ids = { ids: [`monitor-${monitor.id}-down`] };
    const viewer = await wsToolsMember(workspace);

    const denied = await mcpCall(workspace, await mcpKey(workspace, viewer), 'dismiss_issues', ids);
    expect(denied.error).toBe(true);
    expect(denied.text).toContain('Connect and manage machines');

    const readOnly = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'dismiss_issues', ids);
    expect(readOnly.error).toBe(true);
    expect(readOnly.text).toContain('read-only');

    expect(await Activity.query().count()).toBe(0);
    expect((await workspace.fresh())!.dismissed_issues).toBeNull();

    (await actingAs(viewer).post(`${workspace.url()}/issues/dismiss`, ids)).assertForbidden();
});

test('dismiss_issues checks its arguments as the dashboard does', async () => {
    const [workspace] = await wsToolsWorkspace();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'dismiss_issues')).text).toContain('ids from list_issues');
    expect((await mcpCall(workspace, key, 'dismiss_issues', { ids: [] })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'dismiss_issues', { ids: Array(201).fill('x') })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'dismiss_issues', { ids: ['x'.repeat(301)] })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'dismiss_issues', { ids: [['nested']] })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'dismiss_issues', { all: false })).error).toBe(true);
    expect(await Activity.query().count()).toBe(0);
});

test('one workspace can’t mark another’s items as read', async () => {
    const [workspace] = await wsToolsWorkspace();
    const [other, , theirs] = await wsToolsWorkspace();

    const result = await mcpCall(workspace, await mcpKey(workspace), 'dismiss_issues', { ids: [`monitor-${theirs.id}-down`] });
    matchArray(result.data, { marked: 0, notListed: [`monitor-${theirs.id}-down`] });
    expect((await other.fresh())!.dismissed_issues).toBeNull();
    expect(column(await wsToolsHomeIssues(other), 'id')).toContain(`monitor-${theirs.id}-down`);
});

test('get_activity reads like the Activity page, and says what came through MCP', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ name: 'Ada Lovelace' }).save();
    await Activity.record(workspace, 'service.restart', 'umami', machine, owner);
    await Activity.system(workspace, 'machine.offline', 'web-1', machine);
    await Activity.record(workspace, 'monitor.mute', 'Shop', null, owner, { minutes: 30 });
    const [token] = await McpToken.issueKey(workspace, owner, 'Claude Desktop', [...Scopes.ALL]);
    await new McpContext(workspace, owner, token).record('issues.dismiss', '2 items');

    const result = await mcpCall(workspace, await mcpKey(workspace), 'get_activity');
    expect(result.error).toBe(false);
    const data = result.data as Row & { entries: Row[] };
    const entries = data.entries;

    expect(column(entries, 'what')).toEqual([
        'Ada Lovelace marked as read 2 items in Needs attention',
        'Ada Lovelace muted the monitor Shop for 30 min',
        'web-1 stopped reporting',
        'Ada Lovelace restarted umami on web-1',
    ]);
    matchArray(entries[0], { action: 'issues.dismiss', viaMcp: true, client: 'Claude Desktop', who: { id: workspace.owner_id, name: 'Ada Lovelace', support: false } });
    matchArray(entries[2], { who: null, viaMcp: false, client: null, tone: 'bad', machine: { id: machine.id, name: 'web-1' } });
    matchArray(entries[3], { verb: 'restarted', subject: 'umami' });
    matchArray(data, { hasMore: false, nextCursor: null, keepDays: Plan.activityRetentionDays(Plan.Pro), url: `${workspace.url()}/activity` });

    (await actingAs(owner).get(`${workspace.url()}/activity`)).assertInertia((page: AssertableInertia) =>
        page.where('entries.0.verb', entries[0].verb).where('entries.1.after', entries[1].after).where('entries.2.leads', true),
    );
});

test('get_activity filters by machine, who, person, action, MCP and time', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    const grace = await wsToolsMember(workspace, WorkspaceRole.Admin, { name: 'Grace Hopper', email: 'grace@example.com' });
    const owner = await ownerOf(workspace);

    travelTo(now().subDays(3));
    await Activity.record(workspace, 'service.restart', 'umami', machine, owner);
    travelBack();
    await Activity.record(workspace, 'service.stop', 'postgres', db, grace);
    await Activity.system(workspace, 'service.down', 'postgres', db);
    await Activity.record(workspace, 'monitor.add', 'Shop', null, owner);
    await new McpContext(workspace, grace, (await McpToken.issueKey(workspace, grace, 'Cursor', [...Scopes.ALL]))[0]).record('machine.maintenance', 'web-1', machine, { minutes: 60 });
    await Activity.record(workspace, 'machine.maintenance_end', 'web-1', machine, owner);

    const key = await mcpKey(workspace);
    const actions = async (args: Row) => column(((await mcpCall(workspace, key, 'get_activity', args)).data as Row).entries, 'action');

    expect(await actions({ machine: 'db-1' })).toEqual(['service.down', 'service.stop']);
    expect(await actions({ machine: machine.id })).toEqual(['machine.maintenance_end', 'machine.maintenance', 'service.restart']);
    expect(await actions({ who: 'system' })).toEqual(['service.down']);
    expect(await actions({ who: 'people', action: 'service' })).toEqual(['service.stop', 'service.restart']);
    expect(await actions({ person: 'grace@EXAMPLE.com' })).toEqual(['machine.maintenance', 'service.stop']);
    expect(await actions({ person: 'grace hopper' })).toEqual(['machine.maintenance', 'service.stop']);
    expect(await actions({ person: String(grace.id) })).toEqual(['machine.maintenance', 'service.stop']);
    expect(await actions({ person: 'me', action: 'monitor' })).toEqual(['monitor.add']);
    expect(await actions({ action: 'machine.maintenance' })).toEqual(['machine.maintenance_end', 'machine.maintenance']);
    expect(await actions({ action: 'Machine.Maintenance_' })).toEqual(['machine.maintenance_end']);
    expect(await actions({ action: 'machine.maintenance%' })).toEqual([]);
    expect(await actions({ action: 'service.' })).toEqual(['service.down', 'service.stop', 'service.restart']);
    expect(await actions({ viaMcp: true })).toEqual(['machine.maintenance']);
    expect(await actions({ viaMcp: false })).not.toContain('machine.maintenance');
    expect(await actions({ viaMcp: false })).toHaveLength(5);
    expect(await actions({ since: now().subDay().toIso8601String() })).not.toContain('service.restart');
    expect(await actions({ until: now().subDays(2).toDateString() })).toEqual(['service.restart']);
    expect(await actions({ since: now().subDays(3).toDateString(), until: now().subDays(3).toDateString() })).toEqual(['service.restart']);

    const filtered = (await mcpCall(workspace, key, 'get_activity', { who: 'people', machine: 'db-1' })).data as Row;
    expect(filtered.url).toBe(`${workspace.url()}/activity?who=people&machine=${db.id}`);

    await workspace.members().detach(grace);
    expect(await actions({ person: 'Grace Hopper' })).toEqual(['machine.maintenance', 'service.stop']);
    expect(await actions({ person: grace.email })).toEqual(['machine.maintenance', 'service.stop']);

    const viewer = await wsToolsMember(workspace);
    expect((await mcpCall(workspace, await mcpKey(workspace, viewer), 'get_activity', { person: grace.email })).text).toContain('No one called');
    expect(((await mcpCall(workspace, await mcpKey(workspace, viewer), 'get_activity', { person: 'Grace Hopper' })).data as Row).entries).toHaveLength(2);
});

test('get_activity pages through older entries with a cursor', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    for (let i = 1; i <= 7; i++) {
        await Activity.record(workspace, 'service.restart', `app-${i}`, machine, owner);
    }
    const key = await mcpKey(workspace);
    const page = async (args: Row) => (await mcpCall(workspace, key, 'get_activity', args)).data as Row & { entries: Row[] };

    const first = await page({ limit: 3 });
    expect(column(first.entries, 'subject')).toEqual(['app-7', 'app-6', 'app-5']);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe(first.entries[2].id);

    const second = await page({ limit: 3, before: first.nextCursor });
    expect(column(second.entries, 'subject')).toEqual(['app-4', 'app-3', 'app-2']);

    const last = await page({ limit: 3, before: second.nextCursor });
    expect(column(last.entries, 'subject')).toEqual(['app-1']);
    expect(last.hasMore).toBe(false);
    expect(last.nextCursor).toBeNull();

    for (let i = 1; i <= 50; i++) {
        await Activity.record(workspace, 'monitor.add', `m-${i}`, null, owner);
    }
    expect((await page({})).entries).toHaveLength(50);
});

test('get_activity shows console commands only to people who can run them, and only this workspace', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const [other, theirs] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    const otherOwner = await ownerOf(other);
    await Activity.record(workspace, 'console.command', 'umami', machine, owner, { command: 'redis-cli FLUSHALL' });
    await Activity.record(other, 'service.restart', 'secret-app', theirs, otherOwner);

    const mine = ((await mcpCall(workspace, await mcpKey(workspace), 'get_activity')).data as { entries: Row[] }).entries;
    expect(mine).toHaveLength(1);
    expect(mine[0].detail).toBe('redis-cli FLUSHALL');
    expect(mine[0].what).toBe(`${owner.name} ran a command in umami on web-1`);

    const viewer = ((await mcpCall(workspace, await mcpKey(workspace, await wsToolsMember(workspace)), 'get_activity')).data as { entries: Row[] }).entries;
    expect(viewer[0].detail).toBeNull();

    expect((await mcpCall(workspace, await mcpKey(workspace), 'get_activity', { machine: theirs.id })).error).toBe(true);
    expect((await mcpCall(workspace, await mcpKey(workspace), 'get_activity', { person: otherOwner.email })).text).toContain('No one called');
});

test('get_activity checks its arguments', async () => {
    const [workspace] = await wsToolsWorkspace();
    const key = await mcpKey(workspace);
    const call = (args: Row) => mcpCall(workspace, key, 'get_activity', args);

    expect((await call({ since: 'not a date' })).error).toBe(true);
    expect((await call({ since: '2026-05-02', until: '2026-05-01' })).text).toContain('since is after until');
    expect((await call({ limit: 101 })).error).toBe(true);
    expect((await call({ limit: 0 })).error).toBe(true);
    expect((await call({ who: 'robots' })).error).toBe(true);
    expect((await call({ before: 'abc' })).error).toBe(true);
    expect((await call({ person: ['x'] })).error).toBe(true);
    expect((await call({ person: 'Nobody' })).text).toContain('No one called “Nobody”');

    const twins = [await wsToolsMember(workspace, WorkspaceRole.Viewer, { name: 'Sam' }), await wsToolsMember(workspace, WorkspaceRole.Viewer, { name: 'Sam' })];
    expect((await call({ person: 'Sam' })).text).toContain('Several people are called “Sam”');
    expect((await call({ person: 'Sam' })).text).toContain(String(twins[0].id));
});

test('the activity page and its export read the same after the wording moved', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    await Activity.record(workspace, 'machine.maintenance', 'web-1', machine, owner, { minutes: 90, reason: 'Disk swap' });

    (await actingAs(owner).get(`${workspace.url()}/activity`)).assertInertia((page: AssertableInertia) =>
        page.where('entries.0.verb', 'started maintenance on').where('entries.0.after', 'for 1 h 30 min: Disk swap').where('entries.0.tone', 'warn'),
    );

    const csv = (await actingAs(owner).get(`${workspace.url()}/activity/export`)).getContent();
    expect(csv).toContain('started maintenance on web-1 for 1 h 30 min: Disk swap');
});

test('issue ids parse into what they are about', () => {
    const parse = (id: string) => Issues.parse(id);

    expect(parse('service-12-my-app.service-down')).toEqual({ kind: 'service.down', machineId: 12, monitorId: null, serviceKey: 'my-app.service' });
    expect(parse('service-3-docker:4f2a-loop').serviceKey).toBe('docker:4f2a');
    expect(parse('machine-7-never').kind).toBe('machine.never_connected');
    matchArray(parse('monitor-9-certificate'), { kind: 'monitor.certificate', monitorId: 9 });
    matchArray(parse('backup-4-off'), { kind: 'backup.off', machineId: 4 });
    expect(parse('something-else').kind).toBe('other');
});

test('the Home and the tools share one idea of what needs attention', async () => {
    const [workspace] = await wsToolsWorkspace();

    const health = column(await new WorkspaceHealth().issues(workspace), 'id') as string[];
    const tools = column(((await mcpCall(workspace, await mcpKey(workspace), 'list_issues')).data as Row).issues, 'id') as string[];
    expect([...health].sort()).toEqual([...tools].sort());
});

test('blank optional arguments count as left out, as some clients send them', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const owner = await ownerOf(workspace);
    await Activity.record(workspace, 'service.restart', 'umami', machine, owner);
    await new McpContext(workspace, owner, (await McpToken.issueKey(workspace, owner, 'Cursor', [...Scopes.ALL]))[0]).record('monitor.add', 'Shop');
    const staging = await MachineFactory.new().for(workspace).create({ name: 'staging-1', environment: 'staging', last_backup_at: now() });
    await staging.forceFill({ uid: Str.uuid(), last_seen_at: now().subMinutes(10) }).save();
    const key = await mcpKey(workspace);

    const issues = (await mcpCall(workspace, key, 'list_issues', { severity: '', machine: '  ', limit: '' })).data as Row & { issues: Row[] };
    expect(issues.matching).toBe(4);
    const counts: Record<string, number> = {};
    for (const severity of column(issues.issues, 'severity') as string[]) counts[severity] = (counts[severity] ?? 0) + 1;
    expect(counts).toEqual({ critical: 3, warning: 1 });

    const activity = await mcpCall(workspace, key, 'get_activity', { since: '', until: ' ', viaMcp: '', limit: '', person: '', machine: '', action: '', who: '', before: null });
    expect(activity.error).toBe(false);
    expect(column((activity.data as Row).entries, 'action')).toEqual(['monitor.add', 'service.restart']);

    const search = (await mcpCall(workspace, key, 'search', { query: 'umami', limit: '', kinds: [] })).data as Row;
    expect(search.services).toHaveLength(1);
    expect(search.workflows).toHaveLength(1);

    expect((await mcpCall(workspace, key, 'search', { query: '' })).text).toContain('query can’t be blank');
    expect((await mcpCall(workspace, key, 'dismiss_issues', { ids: [], all: '' })).error).toBe(true);
    expect(await Activity.query().where('action', 'issues.dismiss').exists()).toBe(false);
});

test('anyone in the workspace can search and read, even on a read-only key, but not into another workspace', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const [other, theirs] = await wsToolsWorkspace();
    await theirs.forceFill({ name: 'their-box', service_labels: { 'nginx.service': 'Their front door' } }).save();
    const viewer = await mcpKey(workspace, await wsToolsMember(workspace), [Scopes.READ]);

    const found = (await mcpCall(workspace, viewer, 'search', { query: 'umami' })).data as Row;
    expect(column(found.services, 'machine')).toEqual([{ id: machine.id, name: 'web-1' }]);
    expect(((await mcpCall(workspace, viewer, 'search', { query: 'their' })).data as Row).total).toBe(0);
    expect(((await mcpCall(other, await mcpKey(other), 'search', { query: 'their' })).data as Row).total).toBe(2);

    const about = (await mcpCall(workspace, viewer, 'get_workspace')).data as Record<string, Row>;
    expect(about.you.role).toBe('Viewer');
    matchArray(about.connection, { canMakeChanges: false, canRunCommands: false });
    expect(about.counts.machines).toBe(1);
    expect((await mcpCall(workspace, viewer, 'list_issues')).error).toBe(false);
    expect((await mcpCall(workspace, viewer, 'get_activity')).error).toBe(false);
});

test('dismiss_issues with all and nothing listed marks nothing and records nothing', async () => {
    const workspace = await WorkspaceFactory.new().create();

    matchArray((await mcpCall(workspace, await mcpKey(workspace), 'dismiss_issues', { all: true })).data, { marked: 0, notListed: [], left: 0, needsAttention: 0 });
    expect(await Activity.query().count()).toBe(0);
});

test('MCP keys made and revoked read as sentences, on the page and through get_activity', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ name: 'Ada' }).save();
    await Activity.record(workspace, 'mcp.key_create', 'Laptop', null, owner, { scopes: [...Scopes.ALL] });
    await Activity.record(workspace, 'mcp.revoke', 'Laptop', null, owner, { kind: 'key', owner: workspace.owner_id });
    await Activity.record(workspace, 'mcp.revoke', 'Claude', null, owner, { kind: 'oauth', owner: workspace.owner_id });

    expect(column(((await mcpCall(workspace, await mcpKey(workspace), 'get_activity')).data as Row).entries, 'what')).toEqual([
        'Ada disconnected Claude from MCP',
        'Ada revoked the MCP key Laptop',
        'Ada created the MCP key Laptop',
    ]);

    (await actingAs(owner).get(`${workspace.url()}/activity`)).assertInertia((page: AssertableInertia) =>
        page.where('entries.0.verb', 'disconnected').where('entries.1.verb', 'revoked the MCP key').where('entries.2.verb', 'created the MCP key'),
    );
});

test('a Pterodactyl container whose Wings files are gone needs repairing', async () => {
    const [workspace, machine] = await wsToolsWorkspace();
    const inventory = machine.inventory as { services: Row[] };
    inventory.services.push({
        key: 'docker:82cfe2569cd4',
        name: '10279aa4-91dd',
        kind: 'container',
        manager: 'docker',
        status: 'exited',
        ports: [25567],
        details: { managed: 'true', needs_repair: 'wings' },
    });
    await machine.forceFill({ inventory }).save();

    const issue = ((await mcpCall(workspace, await mcpKey(workspace, await wsToolsMember(workspace)), 'list_issues')).data as { issues: (Row & { service: Row })[] }).issues.find(
        (i) => i.kind === 'service.needs_repair',
    )!;

    matchArray(issue, {
        id: `service-${machine.id}-docker:82cfe2569cd4-repair`,
        severity: 'warning',
        title: '10279aa4-91dd needs repairing before it can start on web-1',
        action: 'Repair it',
        url: `${workspace.url()}/machines/${machine.id}/services/docker%3A82cfe2569cd4`,
    });
    expect(issue.service.key).toBe('docker:82cfe2569cd4');
    expect(issue.fix).toContain('repair_service');
});
