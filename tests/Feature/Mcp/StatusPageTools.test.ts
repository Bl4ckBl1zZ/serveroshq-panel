/** tests/Feature/Mcp/StatusPageToolsTest.php */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config as appConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { StatusPage } from '@/server/models/StatusPage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray, mcpCall, mcpKey, mcpRequest, Storage } from '@tests/harness';

type Row = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\StatusPageTools'] });
});

const STATUS_TOOLS_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const data = (result: { data: unknown }): Row => result.data as Row;
const canonical = (values: unknown[]): string[] => values.map(String).sort();
const main = (): string => String(appConfig('app.url') ?? '').replace(/\/+$/, '');
/** A group of the machine's workspace holding these services of the machine. */
const putGroup = (machine: Machine, name: string, keys: string[]): Promise<ServiceGroup> =>
    ServiceGroup.put(machine.workspace_id, new ServiceGroup(), name, keys.map((key) => ServiceGroup.serviceRef(machine.id, key)));
const pageOf = async (machine: Machine): Promise<StatusPage> => (await (await machine.fresh())!.related<StatusPage | null>('statusPage'))!;

function statusToolsService(key: string, name: string, status = 'running', details: Row = []): Row {
    return { key, name, kind: 'app', manager: key.startsWith('docker:') ? 'docker' : 'systemd', status, ports: [], confidence: 90, details };
}

async function statusToolsMachine(workspace: Workspace, name = 'web-1', services: Row[] | null = null): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: services ?? [
                    statusToolsService('docker:aaa', 'serveros-umami-umami-1'),
                    statusToolsService('docker:bbb', 'serveros-umami-db-1'),
                    statusToolsService('systemd:nginx.service', 'nginx.service', 'failed'),
                    statusToolsService('docker:ccc', 'postgres'),
                    statusToolsService('docker:ddd', 'redis'),
                ],
            },
        })
        .save();

    return machine;
}

async function statusToolsSetup(plan: Plan = Plan.Pro, workspaceName = 'Acme'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create({ name: workspaceName });

    return [workspace, await statusToolsMachine(workspace), await mcpKey(workspace)];
}

async function statusToolsViewer(workspace: Workspace): Promise<string> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    return mcpKey(workspace, viewer);
}

async function statusToolsMonitor(workspace: Workspace, machine: Machine, attributes: Row): Promise<Monitor> {
    return (await workspace.monitors().create({
        machine_id: machine.id,
        type: 'http',
        interval_seconds: 60,
        timeout_seconds: 10,
        alerts: true,
        status: 'up',
        ...attributes,
    })) as Monitor;
}

async function statusToolsPage(machine: Machine, attributes: Row = {}): Promise<StatusPage> {
    const page = new StatusPage({ slug: Str.slug(machine.name), enabled: true, public: true, include_new: true, show_uptime: true, ...attributes });
    page.machine_id = machine.id;
    await page.save();

    return page;
}

function statusToolsSections(preview: Row): [string | null, string[]][] {
    return (preview.sections as Row[]).map((s) => [s.name, (s.components as Row[]).map((c) => c.label)]);
}

const tools = async (workspace: Workspace, key: string): Promise<Row[]> => (await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as Row[];

test('read tools are for everyone, changes need a write key and a role that manages machines', async () => {
    const [workspace] = await statusToolsSetup();

    const all = Object.fromEntries((await tools(workspace, await mcpKey(workspace))).map((t) => [t.name, t]));
    expect(canonical(Object.keys(all))).toEqual(
        canonical([
            'list_status_pages',
            'get_status_page',
            'update_status_page',
            'arrange_status_page',
            'preview_status_page',
            'get_fleet_status_page',
            'update_fleet_status_page',
            'list_status_incidents',
            'post_status_incident',
            'update_status_incident',
        ]),
    );
    matchArray(all.arrange_status_page.annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    matchArray(all.update_status_page.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(all.get_status_page.annotations.readOnlyHint).toBe(true);

    const reads = ['list_status_pages', 'get_status_page', 'preview_status_page', 'get_fleet_status_page', 'list_status_incidents'];
    const readOnly = (await tools(workspace, await mcpKey(workspace, null, [Scopes.READ]))).map((t) => t.name);
    const viewer = (await tools(workspace, await statusToolsViewer(workspace))).map((t) => t.name);
    expect(canonical(readOnly)).toEqual(canonical(reads));
    expect(canonical(viewer)).toEqual(canonical(reads));

    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'update_status_page', { machine: 'web-1', title: 'x' })).text).toContain('read-only');
    expect((await mcpCall(workspace, await statusToolsViewer(workspace), 'arrange_status_page', { machine: 'web-1', sections: [] })).text).toContain('doesn’t allow that');
    expect(await StatusPage.query().count()).toBe(0);
});

test('list_status_pages shows each machine’s page and the fleet page', async () => {
    const [workspace, web, key] = await statusToolsSetup(Plan.Business);
    await statusToolsMachine(workspace, 'db-1');
    await statusToolsPage(web, { title: 'Acme status', services: { 'docker:bbb': { shown: false, label: null } } });
    await putGroup(web, 'Web', ['docker:aaa']);

    let result = data(await mcpCall(workspace, key, 'list_status_pages'));
    const rows = Object.fromEntries((result.machines as Row[]).map((r) => [r.machine.name, r]));

    expect(result.planAllows).toEqual({ statusPages: true, fleetStatusPage: true });
    expect(result.total).toBe(2);
    matchArray(rows['db-1'], { exists: false, enabled: false, live: false });
    matchArray(rows['web-1'], {
        exists: true,
        enabled: true,
        live: true,
        public: true,
        slug: 'web-1',
        title: 'Acme status',
        url: main() + '/status/web-1',
        badgeUrl: main() + '/status/web-1/badge.svg',
        shows: { services: 4, monitors: 0, sections: 1 },
    });
    expect(rows['web-1'].overall.label).toBe('Partial outage');
    matchArray(result.fleet, { exists: false, available: true });

    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: false, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    result = data(await mcpCall(workspace, key, 'list_status_pages', { only_existing: true }));
    expect((result.machines as Row[]).map((r) => r.machine.name)).toEqual(['web-1']);
    matchArray(result.fleet, { exists: true, live: true, public: false, slug: 'acme', title: 'Acme', everyMachine: true });

    result = data(await mcpCall(workspace, key, 'list_status_pages', { limit: 1 }));
    expect(result.machines).toHaveLength(1);
    expect(result.truncated).toBe(true);

    const [pro, , proKey] = await statusToolsSetup(Plan.Pro, 'Pro Co');
    matchArray(data(await mcpCall(pro, proKey, 'list_status_pages')).fleet, { exists: false, available: false });
});

test('get_status_page shows the draft a machine without a page starts from: empty, until things are picked', async () => {
    const [workspace, machine] = await statusToolsSetup();
    const api = await statusToolsMonitor(workspace, machine, { name: 'API', url: 'https://api.example.com/' });
    await statusToolsMonitor(workspace, machine, { name: 'Old', url: 'https://old.example.com/', paused: true });

    const result = data(await mcpCall(workspace, await mcpKey(workspace, (await statusToolsViewer(workspace)) ? await owner(workspace) : null), 'get_status_page', { machine: 'web-1' }));

    expect(result.planAllows).toBe(true);
    matchArray(result.page, { exists: false, enabled: false, live: false, public: true, slug: 'web-1', includeNew: false, showUptime: true });
    expect(result.note).toContain('no status page yet');
    expect(Object.fromEntries((result.services as Row[]).map((s) => [s.key, s.suggested]))).toEqual({
        'docker:aaa': 'Umami',
        'docker:bbb': 'Umami Db',
        'systemd:nginx.service': 'Nginx',
        'docker:ccc': 'Postgres',
        'docker:ddd': 'Redis',
    });
    expect((result.services as Row[]).every((s) => s.shown === false && s.label === null && s.section === null)).toBe(true);
    expect(result.monitors).toHaveLength(1);
    matchArray(result.monitors[0], { key: 'monitor:' + api.id, name: 'API', target: 'https://api.example.com/', shown: false });
    expect(statusToolsSections(result.preview)).toEqual([]);
    expect(result.preview).not.toHaveProperty('days');
    expect(String(result.settingsUrl).endsWith(`/machines/${machine.id}/settings/status`)).toBe(true);

    expect(await StatusPage.query().count()).toBe(0);
});

test('get_status_page shows what a saved page shows, with labels and sections', async () => {
    const [workspace, machine] = await statusToolsSetup();
    await statusToolsPage(machine, {
        title: 'Acme',
        services: {
            'docker:aaa': { shown: true, label: 'Analytics' },
            'docker:bbb': { shown: false, label: null },
        },
    });
    const web = await putGroup(machine, 'Web', ['docker:aaa', 'systemd:nginx.service']);

    const result = data(await mcpCall(workspace, await statusToolsViewer(workspace), 'get_status_page', { machine: String(machine.id) }));
    const services = Object.fromEntries((result.services as Row[]).map((s) => [s.key, s]));

    matchArray(result.page, { exists: true, enabled: true, live: true, title: 'Acme' });
    matchArray(services['docker:aaa'], { shown: true, label: 'Analytics', section: 'Web', panelName: 'serveros-umami-umami-1' });
    matchArray(services['docker:bbb'], { shown: false, section: null });
    expect(result.sections).toEqual([
        {
            id: web.id,
            name: 'Web',
            services: ['docker:aaa', 'systemd:nginx.service'],
            onPage: ['docker:aaa', 'systemd:nginx.service'],
            iconUrl: null,
        },
    ]);
    expect(statusToolsSections(result.preview)).toEqual([
        ['Web', ['Analytics', 'Nginx']],
        [null, ['Postgres', 'Redis']],
    ]);
});

test('machines are found by id or name only within the workspace', async () => {
    const [workspace, , key] = await statusToolsSetup();
    const [, other] = await statusToolsSetup(Plan.Pro, 'Other');

    for (const tool of ['get_status_page', 'preview_status_page']) {
        expect((await mcpCall(workspace, key, tool, { machine: String(other.id) })).text).toContain('No machine');
    }
    expect((await mcpCall(workspace, key, 'update_status_page', { machine: other.id, enabled: false })).text).toContain('No machine');
    expect((await mcpCall(workspace, key, 'arrange_status_page', { machine: other.id, sections: [] })).text).toContain('No machine');
    expect(await StatusPage.query().count()).toBe(0);
});

test('update_status_page creates the page, changes only what it’s given, and is noted like the dashboard', async () => {
    const [workspace, machine, key] = await statusToolsSetup();

    const result = await mcpCall(workspace, key, 'update_status_page', {
        machine: 'web-1',
        title: '  Acme status  ',
        services: [
            { service: 'docker:aaa', label: 'Analytics' },
            { service: 'serveros-umami-db-1', shown: false },
        ],
    });
    expect(result.error).toBe(false);
    matchArray(data(result), { created: true });
    expect(canonical(data(result).changed)).toEqual(canonical(['title', 'services']));
    matchArray(data(result).page, { exists: true, enabled: false, title: 'Acme status', slug: 'web-1' });

    const page = await pageOf(machine);
    expect(page.enabled).toBe(false);
    expect(page.services).toEqual({
        'docker:aaa': { shown: true, label: 'Analytics' },
        'docker:bbb': { shown: false, label: null },
    });
    const activity = await Activity.query().sole();
    expect(activity.action).toBe('status_page.update');
    expect(activity.subject).toBe('Acme status');
    expect(activity.machine_id).toBe(machine.id);
    expect(activity.user_id).toBe((await owner(workspace)).id);
    matchArray(activity.meta, { via: 'mcp' });

    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'nginx', label: 'Web server' }] });
    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'docker:aaa', label: '' }] });
    expect((await page.fresh())!.services).toEqual({
        'docker:aaa': { shown: true, label: null },
        'docker:bbb': { shown: false, label: null },
        'systemd:nginx.service': { shown: true, label: 'Web server' },
    });

    const published = await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', enabled: true, public: false });
    expect(canonical(data(published).changed)).toEqual(canonical(['enabled', 'public']));
    expect(data(published).page.live).toBe(true);
    expect(statusToolsSections(data(published).preview)).toEqual([[null, ['Umami', 'Web server']]]);
    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', enabled: false });
    expect(await Activity.query().orderBy('id').pluck('action')).toEqual([
        'status_page.update',
        'status_page.update',
        'status_page.update',
        'status_page.publish',
        'status_page.unpublish',
    ]);

    const same = await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', enabled: false, title: 'Acme status' });
    expect(data(same).changed).toEqual([]);
    expect(data(same).notes[0]).toContain('Nothing changed');
    expect(await Activity.query().count()).toBe(5);
});

test('update_status_page sets notices, clears fields and handles monitors', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    const shop = await statusToolsMonitor(workspace, machine, { name: 'Shop', url: 'https://shop.example.com/' });
    await statusToolsPage(machine, { description: 'Our servers' });

    let result = await mcpCall(workspace, key, 'update_status_page', {
        machine: 'web-1',
        notice: 'Upgrading the database',
        description: '',
        services: [
            { service: 'monitor:' + shop.id, label: 'Storefront' },
            { service: 'monitor:shop', shown: true },
        ],
    });
    expect(result.text).toContain('listed twice');

    result = await mcpCall(workspace, key, 'update_status_page', {
        machine: 'web-1',
        notice: 'Upgrading the database',
        description: '',
        services: [{ service: 'monitor:Shop', label: 'Storefront' }],
    });
    const page = await pageOf(machine);
    expect(result.error).toBe(false);
    expect(page.notice).toBe('Upgrading the database');
    expect(page.notice_kind).toBe('info');
    expect(page.description).toBeNull();
    expect((page.services as Row)['monitor:' + shop.id]).toEqual({ shown: true, label: 'Storefront' });
    expect(data(result).preview.notice).toEqual({ text: 'Upgrading the database', kind: 'info' });
    matchArray(data(result).preview.sections[0], { name: 'Websites' });
    matchArray(data(result).preview.sections[0].components[0], { key: 'monitor:' + shop.id, label: 'Storefront', status: 'operational' });

    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', notice_kind: 'incident' });
    expect((await page.fresh())!.notice_kind).toBe('incident');
    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', notice: '' });
    expect((await page.fresh())!.notice).toBeNull();
    expect((await page.fresh())!.notice_kind).toBeNull();

    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'monitor:999' }] })).text).toContain('No monitor');
});

test('turning include_new off keeps what shows now and hides what comes later', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    await statusToolsPage(machine, { services: { 'docker:bbb': { shown: false, label: 'DB' } } });

    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', include_new: false });
    const page = await pageOf(machine);
    expect(page.include_new).toBe(false);
    matchArray(page.services, {
        'docker:aaa': { shown: true, label: null },
        'docker:bbb': { shown: false, label: 'DB' },
        'docker:ddd': { shown: true, label: null },
    });

    const fresh = (await machine.fresh())!;
    const inventory = fresh.inventory as Row;
    inventory.services = [...(inventory.services as Row[]), statusToolsService('docker:eee', 'grafana')];
    await fresh.forceFill({ inventory }).save();

    const services = Object.fromEntries((data(await mcpCall(workspace, key, 'get_status_page', { machine: 'web-1' })).services as Row[]).map((s) => [s.key, s.shown]));
    expect(services).toEqual({ 'docker:aaa': true, 'docker:bbb': false, 'systemd:nginx.service': true, 'docker:ccc': true, 'docker:ddd': true, 'docker:eee': false });
});

test('settings for services that are gone are dropped after a complete scan', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    await statusToolsPage(machine, { services: { 'docker:gone': { shown: true, label: 'Old' }, 'docker:aaa': { shown: false, label: null } } });

    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', title: 'Acme' });
    expect((await pageOf(machine)).services).toEqual({ 'docker:aaa': { shown: false, label: null } });
});

test('update_status_page checks settings as the dashboard does', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    const [, other] = await statusToolsSetup(Plan.Pro, 'Other');
    await statusToolsPage(other, { slug: 'taken' });
    const fleet = new WorkspaceStatusPage({ slug: 'fleet-page', enabled: false, public: true, show_uptime: true });
    fleet.workspace_id = other.workspace_id;
    await fleet.save();

    const call = (args: Row) => mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', ...args });

    expect((await call({ slug: 'Not OK!' })).text).toContain('Use lowercase letters, numbers and single dashes.');
    expect((await call({ slug: 'taken' })).text).toContain('That address is taken.');
    expect((await call({ slug: 'fleet-page' })).text).toContain('That address is taken.');
    expect((await call({ slug: 'ab' })).text).toContain('at least 3');
    expect((await call({ title: 'x'.repeat(81) })).text).toContain('80');
    expect((await call({ notice_kind: 'party', notice: 'Hi' })).text).toContain('notice kind');
    expect((await call({ enabled: 'yes please' })).error).toBe(true);
    expect((await call({ services: [{ service: 'docker:aaa', label: 'x'.repeat(61) }] })).text).toContain('60');
    expect((await call({ services: [{ service: 'docker:aaa', visible: false }] })).error).toBe(true);
    expect((await call({ services: [{ service: 'mystery' }] })).text).toContain('No service “mystery”');
    expect((await call({ services: [{ service: 'docker:aaa' }, { service: 'umami-umami' }] })).error).toBe(true);
    expect((await call({})).text).toContain('Nothing to change');
    expect(await StatusPage.query().where('machine_id', machine.id).exists()).toBe(false);

    expect(data(await call({ slug: 'web-one' })).page.slug).toBe('web-one');
});

test('status pages are a Pro feature', async () => {
    const [workspace, machine, key] = await statusToolsSetup(Plan.Essential);

    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', enabled: true })).text).toContain('Status pages aren’t included in this workspace’s plan.');
    expect(await StatusPage.query().count()).toBe(0);

    const result = await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', title: 'Later' });
    expect(result.error).toBe(false);
    expect(data(result).page.live).toBe(false);

    await machine.statusPage().update({ enabled: true });
    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', title: 'Again' })).text).toContain('still switched on');
    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', enabled: false })).error).toBe(false);
});

test('arrange_status_page organises the page into sections and groups the dashboard the same way', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    await statusToolsPage(machine, { title: 'Acme' });

    const result = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [
            { name: 'Web', services: ['docker:aaa', 'nginx'] },
            { name: ' Data ', services: ['postgres', 'redis'] },
        ],
        labels: [
            { service: 'docker:aaa', label: 'Analytics' },
            { service: 'docker:ccc', label: 'Database' },
        ],
        hide_unlisted: true,
    });

    expect(result.error).toBe(false);
    expect(data(result).created).toBe(false);
    expect(canonical(data(result).changed)).toEqual(canonical(['services', 'sections']));
    expect(statusToolsSections(data(result).preview)).toEqual([
        ['Data', ['Database', 'Redis']],
        ['Web', ['Analytics', 'Nginx']],
    ]);
    expect(Object.fromEntries((data(result).sections as Row[]).map((s) => [s.name, s.services]))).toEqual({
        Data: ['docker:ccc', 'docker:ddd'],
        Web: ['docker:aaa', 'systemd:nginx.service'],
    });
    expect(data(result).notes[0]).toBe('On the page, top to bottom: “Data”, “Web”.');

    const groups = (await ServiceGroup.query().where('workspace_id', machine.workspace_id).orderBy('name').get()) as ServiceGroup[];
    expect(Object.fromEntries(groups.map((g) => [g.name, g.services]))).toEqual({
        Data: [`machine:${machine.id}:docker:ccc`, `machine:${machine.id}:docker:ddd`],
        Web: [`machine:${machine.id}:docker:aaa`, `machine:${machine.id}:systemd:nginx.service`],
    });
    expect(Object.fromEntries(groups.map((g) => [g.name, g.servicesOn(machine.id)]))).toEqual({
        Data: ['docker:ccc', 'docker:ddd'],
        Web: ['docker:aaa', 'systemd:nginx.service'],
    });
    expect(((await pageOf(machine)).services as Row)['docker:bbb']).toEqual({ shown: false, label: null });
    expect(await Activity.query().where('action', 'status_page.update').count()).toBe(1);

    let again = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [
            { name: 'web', services: ['docker:aaa', 'nginx'] },
            { name: 'Data', services: ['postgres', 'redis'] },
        ],
    });
    expect(data(again).changed).toEqual(['sections']);
    expect(((await ServiceGroup.query().pluck('name')) as string[]).sort()).toEqual(['Data', 'web']);
    again = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [
            { name: 'web', services: ['docker:aaa', 'nginx'] },
            { name: 'Data', services: ['postgres', 'redis'] },
        ],
    });
    expect(data(again).changed).toEqual([]);
    expect(await Activity.query().count()).toBe(2);
});

test('arrange_status_page reuses groups by name, moves services between them, and keeps unlisted ones unless told', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    Storage.fake('public');
    await Storage.disk('public').put('service-icons/old.png', 'icon');
    const web = await putGroup(machine, 'Web', ['docker:aaa']);
    await web.forceFill({ icon_path: 'service-icons/old.png' }).save();
    const cache = await putGroup(machine, 'Cache', ['docker:ddd', 'docker:bbb']);

    let result = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [{ name: 'WEB', services: ['docker:aaa', 'redis'] }],
    });

    expect(result.error).toBe(false);
    expect(data(result).created).toBe(true);
    expect((await web.fresh())!.name).toBe('WEB');
    expect((await web.fresh())!.servicesOn(machine.id)).toEqual(['docker:aaa', 'docker:ddd']);
    expect((await web.fresh())!.icon_path).toBe('service-icons/old.png');
    expect((await cache.fresh())!.servicesOn(machine.id)).toEqual(['docker:bbb']);
    expect((await pageOf(machine)).enabled).toBe(false);
    expect(statusToolsSections(data(result).preview)).toEqual([['WEB', ['Umami', 'Redis']]]);
    expect((data(result).notes as string[]).join(' ')).toContain('switched off');

    const remove = { machine: 'web-1', sections: [{ name: 'Web', services: ['docker:aaa'] }], remove_other_groups: true };
    await Storage.disk('public').put('service-icons/cache.png', 'icon');
    await cache.forceFill({ icon_path: 'service-icons/cache.png' }).save();
    expect((await mcpCall(workspace, key, 'arrange_status_page', remove)).text).toContain('needs confirm set to the machine’s name, “web-1”');
    expect((await mcpCall(workspace, key, 'arrange_status_page', { ...remove, confirm: 'web' })).error).toBe(true);
    expect(await ServiceGroup.query().count()).toBe(2);

    result = await mcpCall(workspace, key, 'arrange_status_page', { ...remove, confirm: 'web-1' });
    expect(data(result).removedGroups).toEqual(['Cache']);
    expect(await ServiceGroup.query().pluck('name')).toEqual(['Web']);
    expect((await web.fresh())!.servicesOn(machine.id)).toEqual(['docker:aaa']);
    Storage.disk('public').assertMissing('service-icons/cache.png');
    Storage.disk('public').assertExists('service-icons/old.png');
});

test('arrange_status_page chooses monitors, which always lead the page', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    const shop = await statusToolsMonitor(workspace, machine, { name: 'Shop', url: 'https://shop.example.com/' });
    const api = await statusToolsMonitor(workspace, machine, { name: 'API', url: 'https://api.example.com/' });

    expect((await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Web', services: ['monitor:' + shop.id] }] })).text).toContain(
        'Monitors can’t go in a section',
    );

    const result = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [{ name: 'App', services: ['docker:aaa'] }],
        monitors: ['Shop'],
        labels: [{ service: 'monitor:' + shop.id, label: 'Storefront' }],
        hide_unlisted: true,
    });

    expect(result.error).toBe(false);
    expect(statusToolsSections(data(result).preview)).toEqual([
        ['Websites', ['Storefront']],
        ['App', ['Umami']],
    ]);
    expect(((await pageOf(machine)).services as Row)['monitor:' + api.id]).toEqual({ shown: false, label: null });
});

test('arrange_status_page refuses unclear arrangements before changing anything', async () => {
    const [workspace, , key] = await statusToolsSetup();
    const call = (args: Row) => mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', ...args });

    expect(
        (
            await call({
                sections: [
                    { name: 'A', services: ['docker:aaa'] },
                    { name: 'B', services: ['serveros-umami-umami-1'] },
                ],
            })
        ).text,
    ).toContain('is in two sections');
    expect(
        (
            await call({
                sections: [
                    { name: 'Web', services: [] },
                    { name: 'web', services: [] },
                ],
            })
        ).text,
    ).toContain('Two sections are called');
    expect((await call({ sections: [{ name: '  ', services: [] }] })).text).toContain('sections.0.name field is required');
    expect((await call({ sections: [{ name: 'x'.repeat(61), services: [] }] })).text).toContain('60');
    expect((await call({ sections: [{ name: 'A', services: ['nope'] }] })).text).toContain('No service “nope”');
    expect((await call({ sections: [], labels: [{ service: 'docker:aaa', label: 'x'.repeat(61) }] })).text).toContain('60');
    expect((await call({ sections: [], monitors: ['monitor:404'] })).text).toContain('No monitor');
    expect((await call({ sections: [{ name: 'A', services: [], icon_url: 'http://example.com/a.png' }] })).text).toContain('icon');
    expect((await call({})).error).toBe(true);
    expect(await ServiceGroup.query().count()).toBe(0);
    expect(await StatusPage.query().count()).toBe(0);
    expect(await Activity.query().count()).toBe(0);
});

test('arrange_status_page sets section icons from the web, safely', async () => {
    Storage.fake('public');
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                return host.includes('internal') ? [] : ['93.184.215.14'];
            }
        })(),
    );
    Http.fake({
        'https://cdn.example.com/web.png': Http.response(Buffer.from(STATUS_TOOLS_PNG, 'base64'), 200, { 'Content-Type': 'image/png' }),
        'https://cdn.example.com/evil.svg': Http.response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 200, { 'Content-Type': 'image/svg+xml' }),
    });
    const [workspace, machine, key] = await statusToolsSetup();

    const result = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [{ name: 'Web', services: ['docker:aaa'], icon_url: 'https://cdn.example.com/web.png' }],
    });
    const group = await ServiceGroup.query().sole();
    expect(result.error).toBe(false);
    expect(String(group.icon_path).startsWith(`service-group-icons/${machine.workspace_id}/`)).toBe(true);
    expect(data(result).sections[0].iconUrl).toBe(Storage.disk('public').url(group.icon_path as string));
    Storage.disk('public').assertExists(group.icon_path as string);

    const bad = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [
            { name: 'Web', services: ['docker:aaa', 'redis'] },
            { name: 'Data', services: ['postgres'], icon_url: 'https://cdn.example.com/evil.svg' },
        ],
    });
    expect(bad.text).toContain('isn’t a PNG');
    expect(await ServiceGroup.query().count()).toBe(1);
    expect((await group.fresh())!.servicesOn(machine.id)).toEqual(['docker:aaa']);
    expect(
        (
            await mcpCall(workspace, key, 'arrange_status_page', {
                machine: 'web-1',
                sections: [{ name: 'Web', services: ['docker:aaa'], icon_url: 'https://internal.example.com/web.png' }],
            })
        ).text,
    ).toContain('private network');

    const path = group.icon_path as string;
    await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Web', services: ['docker:aaa'], icon_url: null }] });
    expect((await group.fresh())!.icon_path).toBeNull();
    Storage.disk('public').assertMissing(path);
});

test('arrange_status_page takes deployed apps out of groups the dashboard filed them in', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const commit = 'b'.repeat(40);
    const machine = await statusToolsMachine(workspace, 'web-1', [
        statusToolsService('docker:old', 'serveros-shop-' + 'a'.repeat(12), 'exited', { managed: 'true' }),
        statusToolsService('docker:new', 'serveros-shop-' + commit.slice(0, 12), 'running', { managed: 'true' }),
        statusToolsService('docker:ccc', 'postgres'),
    ]);
    await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit } },
    });
    const old = await putGroup(machine, 'Apps', ['app:shop', 'docker:ccc']);
    const key = await mcpKey(workspace);

    const services = Object.fromEntries((data(await mcpCall(workspace, key, 'get_status_page', { machine: 'web-1' })).services as Row[]).map((s) => [s.key, s]));
    matchArray(services['docker:old'], { retired: true, app: 'shop' });
    matchArray(services['docker:new'], { retired: false, app: 'shop', panelName: 'shop', suggested: 'Shop' });

    const result = await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Shop', services: ['app:shop'] }], hide_unlisted: true });

    expect(result.error).toBe(false);
    expect((await old.fresh())!.servicesOn(machine.id)).toEqual(['docker:ccc']);
    expect((await ServiceGroup.query().where('name', 'Shop').sole()).servicesOn(machine.id)).toEqual(['docker:new']);
    expect(statusToolsSections(data(result).preview)).toEqual([['Shop', ['Shop']]]);
});

test('arrange_status_page works on a plan without status pages, but says the page can’t go live', async () => {
    const [workspace, machine, key] = await statusToolsSetup(Plan.Essential);

    const result = await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Web', services: ['docker:aaa'] }] });
    expect(result.error).toBe(false);
    expect((data(result).notes as string[]).join(' ')).toContain('can’t be published on the current plan');
    expect(await ServiceGroup.query().count()).toBe(1);

    await machine.statusPage().update({ enabled: true });
    expect((await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Data', services: ['postgres'] }] })).text).toContain('Status pages aren’t included in this workspace’s plan.');
    expect(await ServiceGroup.query().count()).toBe(1);
});

test('the fleet page is read and changed like its settings page', async () => {
    const [workspace, web, key] = await statusToolsSetup(Plan.Business);
    const db = await statusToolsMachine(workspace, 'db-1', [statusToolsService('docker:pg', 'postgres')]);
    await statusToolsPage(web, { enabled: false, services: { 'docker:bbb': { shown: false, label: null } } });
    await putGroup(web, 'Web', ['docker:aaa']);

    const fleetData = data(await mcpCall(workspace, await statusToolsViewer(workspace), 'get_fleet_status_page'));
    expect(fleetData.planAllows).toBe(true);
    matchArray(fleetData.page, { exists: false, slug: 'acme', everyMachine: true, machines: null });
    expect(Object.fromEntries((fleetData.machines as Row[]).map((m) => [m.name, m.hasOwnSettings]))).toEqual({ 'db-1': false, 'web-1': true });
    expect((fleetData.preview.sections as Row[]).map((s) => s.name)).toEqual(['db-1', 'web-1']);

    const result = await mcpCall(workspace, key, 'update_fleet_status_page', { enabled: true, title: 'Acme status' });
    const page = (await workspace.fleetStatusPage().sole()) as WorkspaceStatusPage;
    expect(result.error).toBe(false);
    expect(data(result).created).toBe(true);
    expect(page.enabled).toBe(true);
    expect(page.title).toBe('Acme status');
    expect(page.machines).toBeNull();
    expect(data(result).page.live).toBe(true);
    expect(statusToolsSections(data(result).preview)).toEqual([
        ['db-1', ['Server']],
        ['web-1', ['Umami (Web)', 'Nginx', 'Postgres', 'Redis']],
    ]);
    const activity = await Activity.query().where('action', 'status_page.fleet').sole();
    expect(activity.subject).toBe('Acme status');
    matchArray(activity.meta, { enabled: true, via: 'mcp' });

    await mcpCall(workspace, key, 'update_fleet_status_page', { remove_machines: ['web-1'] });
    expect((await page.fresh())!.machines).toEqual([db.id]);
    await mcpCall(workspace, key, 'update_fleet_status_page', { add_machines: [String(web.id)] });
    expect((await page.fresh())!.machines).toEqual([db.id, web.id]);
    await mcpCall(workspace, key, 'update_fleet_status_page', { machines: ['web-1'] });
    expect((await page.fresh())!.machines).toEqual([web.id]);
    await mcpCall(workspace, key, 'update_fleet_status_page', { every_machine: true });
    expect((await page.fresh())!.machines).toBeNull();

    const same = await mcpCall(workspace, key, 'update_fleet_status_page', { every_machine: true, title: 'Acme status' });
    expect(data(same).changed).toEqual([]);
    expect(await Activity.query().where('action', 'status_page.fleet').count()).toBe(5);

    await mcpCall(workspace, key, 'update_fleet_status_page', { title: '', notice: 'All good', notice_kind: 'maintenance' });
    expect((await page.fresh())!.title).toBeNull();
    expect((await page.fresh())!.notice_kind).toBe('maintenance');
});

test('update_fleet_status_page checks what it’s given', async () => {
    const [workspace, , key] = await statusToolsSetup(Plan.Business);
    const [, other] = await statusToolsSetup(Plan.Pro, 'Other');
    await statusToolsPage(other, { slug: 'taken' });
    const call = (args: Row) => mcpCall(workspace, key, 'update_fleet_status_page', args);

    expect((await call({ slug: 'taken' })).text).toContain('That address is taken.');
    expect((await call({ slug: 'Bad Slug' })).text).toContain('Use lowercase letters');
    expect((await call({ machines: [String(other.id)] })).text).toContain('No machine');
    expect((await call({ every_machine: true, machines: ['web-1'] })).text).toContain('every_machine covers every machine');
    expect((await call({ notice_kind: 'party', notice: 'x' })).error).toBe(true);
    expect((await call({})).text).toContain('Nothing to change');
    expect(await WorkspaceStatusPage.query().count()).toBe(0);

    expect((await mcpCall(workspace, await statusToolsViewer(workspace), 'update_fleet_status_page', { enabled: false })).text).toContain('doesn’t allow that');

    await call({ slug: 'acme-fleet' });
    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', slug: 'acme-fleet' })).text).toContain('That address is taken.');
});

test('the fleet page is Scale only', async () => {
    const [workspace, , key] = await statusToolsSetup(Plan.Pro);

    matchArray(data(await mcpCall(workspace, key, 'get_fleet_status_page')), { planAllows: false });
    expect(data(await mcpCall(workspace, key, 'get_fleet_status_page')).note).toContain('comes with Scale');
    expect((await mcpCall(workspace, key, 'update_fleet_status_page', { enabled: true })).text).toContain('One status page for every machine comes with Scale.');
    expect(await WorkspaceStatusPage.query().count()).toBe(0);
});

test('preview_status_page shows what visitors see and who they are', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    const preview = async (args: Row) => data(await mcpCall(workspace, key, 'preview_status_page', args));

    matchArray(await preview({ machine: 'web-1' }), { badge: null });
    expect((await preview({ machine: 'web-1' })).visitors).toContain('there’s no page yet');
    matchArray((await preview({ machine: 'web-1' })).page, { kind: 'machine', exists: false, live: false });

    const page = await statusToolsPage(machine, { title: 'Acme' });
    const result = await preview({ machine: 'web-1' });
    expect(result.visitors).toBe('Anyone with the link.');
    expect(result.badge).toBe('partial outage');
    matchArray(result.page, { exists: true, live: true, url: main() + '/status/web-1' });
    expect(result.report.title).toBe('Acme');
    expect(result.report.overall).toEqual({ status: 'down', label: 'Partial outage' });
    expect(result.report).not.toHaveProperty('days');
    expect(result.report.sections[0].components[0]).not.toHaveProperty('uptimeDays');

    await page.update({ public: false });
    expect((await preview({ machine: 'web-1' })).visitors).toContain('Only members of Acme');
    expect((await preview({ machine: 'web-1' })).badge).toBeNull();

    await page.update({ enabled: false });
    expect((await preview({ machine: 'web-1' })).visitors).toContain('switched off');

    await page.update({ enabled: true });
    await workspace.forceFill({ plan: Plan.Essential }).save();
    expect((await preview({ machine: 'web-1' })).visitors).toContain('status pages need Pro or Scale');
    await workspace.forceFill({ plan: Plan.Pro }).save();

    const days = (await preview({ machine: 'web-1', include_days: true })).report;
    expect(days.days).toHaveLength(90);
    expect(days.sections[0].components[0].uptimeDays).toHaveLength(90);

    expect((await mcpCall(workspace, key, 'preview_status_page', {})).text).toContain('Give either machine');
    expect((await mcpCall(workspace, key, 'preview_status_page', { machine: 'web-1', fleet: true })).text).toContain('Give either machine');
});

test('preview_status_page previews the fleet page and folds long pages', async () => {
    const [workspace, , key] = await statusToolsSetup(Plan.Business);
    await statusToolsMachine(workspace, 'db-1');
    await statusToolsMachine(workspace, 'cache-1');
    for (const machine of (await Machine.query().get()) as Machine[]) {
        await statusToolsPage(machine, { enabled: false });
    }
    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: true, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    let result = data(await mcpCall(workspace, key, 'preview_status_page', { fleet: true }));
    matchArray(result.page, { kind: 'fleet', live: true, slug: 'acme' });
    expect(result.visitors).toBe('Anyone with the link.');
    expect(result.badge).toBe('partial outage');
    expect(result.report.sectionsFold).toBe(true);
    expect((result.report.sections as Row[]).map((s) => s.startsFolded)).toEqual([false, false, false]);

    for (const machine of (await Machine.query().get()) as Machine[]) {
        const inventory = machine.inventory as Row;
        inventory.services = (inventory.services as Row[]).map((s) => ({ ...s, status: 'running' }));
        await machine.forceFill({ inventory }).save();
    }
    result = data(await mcpCall(workspace, key, 'preview_status_page', { fleet: true }));
    expect(result.badge).toBe('operational');
    expect((result.report.sections as Row[]).map((s) => s.startsFolded)).toEqual([true, true, true]);
});

test('a fleet page covering one machine shows that machine’s own sections, not the machine', async () => {
    const [workspace, web, key] = await statusToolsSetup(Plan.Business);
    const monitor = await statusToolsMonitor(workspace, web, { name: 'Website', url: 'https://acme.test' });
    await mcpCall(workspace, key, 'arrange_status_page', {
        machine: web.id,
        sections: [{ name: 'Platform', services: ['docker:ccc', 'docker:ddd'] }],
        labels: [
            { service: 'docker:ccc', label: 'Database' },
            { service: 'docker:ddd', label: 'Cache' },
        ],
        monitors: ['monitor:Website'],
        hide_unlisted: true,
    });
    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: true, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    let report = data(await mcpCall(workspace, key, 'preview_status_page', { fleet: true })).report;
    expect(statusToolsSections(report)).toEqual([
        ['Websites', ['Website']],
        ['Platform', ['Database', 'Cache']],
    ]);
    expect(report.sections[0].components[0].key).toBe(`${web.id}:monitor:${monitor.id}`);

    await statusToolsMachine(workspace, 'db-1');
    report = data(await mcpCall(workspace, key, 'preview_status_page', { fleet: true })).report;
    expect((report.sections as Row[]).map((s) => s.name)).toEqual(['db-1', 'web-1']);
    expect(report.sections[1].components[0].label).toBe('Website (Websites)');
});

test('the fleet page can show uptime monitors that aren’t on a machine', async () => {
    const [workspace, , key] = await statusToolsSetup(Plan.Business);
    const site = (await workspace.monitors().create({ name: 'Website', type: 'http', url: 'https://www.example.com/', interval_seconds: 60, timeout_seconds: 10, status: 'up' })) as Monitor;

    expect(data(await mcpCall(workspace, key, 'get_fleet_status_page', {})).monitors).toEqual([{ id: site.id, name: 'Website', paused: false, onPage: false }]);

    const result = await mcpCall(workspace, key, 'update_fleet_status_page', { enabled: true, monitors: ['Website'] });
    const fleetOf = async () => (await (await workspace.fresh())!.related<WorkspaceStatusPage>('fleetStatusPage'))!;
    expect(result.error).toBe(false);
    expect((await fleetOf()).monitors).toEqual([site.id]);
    expect(data(result).page.monitors).toEqual([site.id]);

    const first = (await workspace.machines().first()) as Machine;
    const onMachine = (await workspace.monitors().create({
        machine_id: first.id,
        name: 'API',
        type: 'http',
        url: 'https://api.example.com/',
        interval_seconds: 60,
        timeout_seconds: 10,
    })) as Monitor;
    expect((await mcpCall(workspace, key, 'update_fleet_status_page', { monitors: [onMachine.id] })).text).toContain('aren’t on a machine');

    await mcpCall(workspace, key, 'update_fleet_status_page', { monitors: [] });
    expect((await fleetOf()).monitors).toBeNull();
});

test('incidents are posted, listed, updated and resolved over MCP', async () => {
    const [workspace, , key] = await statusToolsSetup();

    const posted = await mcpCall(workspace, key, 'post_status_incident', { title: 'Checkout is failing', impact: 'major', state: 'investigating', message: 'Looking into it.', machine: 'web-1' });
    expect(posted.error).toBe(false);
    matchArray(data(posted).incident, { title: 'Checkout is failing', machine: 'web-1', resolvedAt: null });
    matchArray((await Activity.query().where('action', 'status_page.incident_open').sole()).meta, { via: 'mcp' });
    const id = data(posted).incident.id;

    expect(data(await mcpCall(workspace, key, 'list_status_incidents', { open: true })).incidents).toHaveLength(1);

    const resolved = await mcpCall(workspace, key, 'update_status_incident', { incident: id, state: 'resolved', message: 'Fixed.' });
    expect(data(resolved).incident.state).toBe('resolved');
    expect(data(resolved).incident.updates).toHaveLength(2);
    expect(data(await mcpCall(workspace, key, 'list_status_incidents', { open: true })).incidents).toEqual([]);

    expect((await mcpCall(workspace, key, 'post_status_incident', { title: 'X', impact: 'catastrophic', state: 'investigating', message: 'x' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'update_status_incident', { incident: 999999, state: 'resolved', message: 'x' })).text).toContain('No incident');
    expect((await mcpCall(workspace, await statusToolsViewer(workspace), 'post_status_incident', { title: 'X', impact: 'major', state: 'investigating', message: 'x' })).text).toContain(
        'doesn’t allow that',
    );
});

test('AI apps can show a service only during problems, and arrange the fleet page', async () => {
    const [workspace, web, key] = await statusToolsSetup(Plan.Business);
    await statusToolsMachine(workspace, 'db-1', [statusToolsService('docker:pg', 'postgres')]);

    let result = await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'docker:aaa', only_during_problems: true }] });
    expect(result.error).toBe(false);
    matchArray(((await pageOf(web)).services as Row)['docker:aaa'], { shown: true, quiet: true });

    await mcpCall(workspace, key, 'update_fleet_status_page', { new_machines: 'services' });
    const components = data(await mcpCall(workspace, key, 'get_fleet_status_page')).components as Row[];
    const pg = components.find((c) => c.machine === 'db-1')!.key;

    result = await mcpCall(workspace, key, 'update_fleet_status_page', {
        layout: { sections: [{ name: 'Data', components: [pg] }], headings: { [String(web.id)]: 'Web' } },
    });
    const page = (await workspace.fleetStatusPage().sole()) as WorkspaceStatusPage;
    expect(result.error).toBe(false);
    expect(page.new_machines).toBe('services');
    expect(page.layout!.sections![0].components).toEqual([pg]);
    expect(page.layout!.headings).toEqual({ [String(web.id)]: 'Web' });
    expect((data(result).preview.sections as Row[])[0].name).toBe('Data');

    expect((await mcpCall(workspace, key, 'update_fleet_status_page', { tags: ['Nope'] })).text).toContain('No tag “Nope”');
    expect((await mcpCall(workspace, key, 'update_fleet_status_page', { machine_groups: ['Nope'] })).text).toContain('No tag “Nope”');
});

test('a monitor can have a section of its own, kept when the page is saved from the dashboard', async () => {
    const [workspace, machine, key] = await statusToolsSetup();
    const shop = await statusToolsMonitor(workspace, machine, { name: 'Shop', url: 'https://shop.example.com/' });
    const uk = await statusToolsMonitor(workspace, machine, { name: 'UK', type: 'tcp', host: '203.0.113.10', port: 443 });
    await statusToolsPage(machine);

    const result = await mcpCall(workspace, key, 'update_status_page', {
        machine: 'web-1',
        services: [{ service: 'monitor:' + uk.id, section: 'Cloud (UK)', label: 'Cloud servers' }],
    });
    expect(result.error).toBe(false);
    const sections = statusToolsSections(data(result).preview);
    expect(sections[0]).toEqual(['Websites', ['Shop']]);
    expect(sections[1]).toEqual(['Cloud (UK)', ['Cloud servers']]);
    expect(((await pageOf(machine)).services as Row)['monitor:' + uk.id].section).toBe('Cloud (UK)');

    expect((await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'docker:aaa', section: 'X' }] })).text).toContain('Only monitors');

    const page = await pageOf(machine);
    (
        await actingAs(await owner(workspace)).put(workspace.url() + '/machines/' + machine.id + '/status-page', {
            enabled: true,
            public: true,
            slug: page.slug,
            include_new: true,
            show_uptime: true,
            services: [
                { key: 'monitor:' + uk.id, shown: true, label: 'Renamed' },
                { key: 'monitor:' + shop.id, shown: true, label: null },
            ],
        })
    ).assertSessionHasNoErrors();
    expect(((await page.fresh())!.services as Row)['monitor:' + uk.id].label).toBe('Renamed');
    expect(((await page.fresh())!.services as Row)['monitor:' + uk.id].section ?? null).toBe('Cloud (UK)');

    await mcpCall(workspace, key, 'update_status_page', { machine: 'web-1', services: [{ service: 'monitor:' + uk.id, section: '' }] });
    expect(statusToolsSections(data(await mcpCall(workspace, key, 'preview_status_page', { machine: 'web-1' })).report)[0]).toEqual(['Endpoints', ['Shop', 'Renamed']]);
});
