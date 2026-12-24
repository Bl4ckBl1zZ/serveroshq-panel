/** tests/Feature/Mcp/MachineToolsTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { CheckMachineUpdates } from '@/server/jobs/CheckMachineUpdates';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { StatusPage } from '@/server/models/StatusPage';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Queue } from '@/server/queue';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall as harnessMcpCall, mcpKey, mcpRequest, Storage, travel } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const mcpCall = async (...args: Parameters<typeof harnessMcpCall>) => (await harnessMcpCall(...args)) as { data: Bag; error: boolean; text: string };

/** Pest's toMatchArray: each given key equals. */
function matches(actual: unknown, expected: Bag): void {
    expect(actual).toBeTypeOf('object');
    for (const [key, value] of Object.entries(expected)) expect((actual as Bag)[key], key).toEqual(value);
}

/** Pest's toBe on arrays: same values, same order, same keys. */
function same(actual: unknown, expected: unknown): void {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

/** Pest's toEqualCanonicalizing. */
function canonical(actual: string[], expected: string[]): void {
    expect([...actual].sort()).toEqual([...expected].sort());
}

const names = (rows: unknown) => (rows as Bag[]).map((row) => row.name as string);
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const fresh = async <M extends { fresh(): Promise<M | null> }>(model: M) => (await model.fresh())!;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MachineTools'] });
});

function machineToolsGateway(): void {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
}

async function machineToolsMachine(workspace: Workspace, name = 'web-1', attributes: Bag = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ...attributes });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: 'v0.2.0',
            inventory: {
                scanned_at: now().subMinutes(5).getTimestamp(),
                complete: true,
                listeners: [{ port: 80 }],
                services: [
                    { key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', manager: 'systemd', status: 'running', ports: [80], details: [] },
                    { key: 'docker:bbb', name: 'worker', kind: 'app', manager: 'docker', status: 'exited', ports: [], details: [] },
                ],
            },
        })
        .save();

    return machine;
}

async function machineToolsSetup(plan: Plan = Plan.Pro): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create({ name: 'Acme' });
    const machine = await machineToolsMachine(workspace);

    return [workspace, machine, await mcpKey(workspace)];
}

async function machineToolsViewer(workspace: Workspace): Promise<string> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    return mcpKey(workspace, viewer);
}

function machineToolsSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => request.data() as Bag);
}

const MACHINE_TOOLS_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const listNames = async (workspace: Workspace, key: string, args: Bag) => names((await mcpCall(workspace, key, 'list_machines', args)).data.machines);

test('tools are listed by what the connection and role allow', async () => {
    const [workspace] = await machineToolsSetup();

    const list = (await mcpRequest(workspace, await mcpKey(workspace), 'tools/list')).json('result.tools') as Bag[];
    const all = Object.fromEntries(list.map((tool) => [tool.name as string, tool])) as Record<string, Bag>;
    canonical(Object.keys(all), [
        'list_machines', 'get_machine', 'update_machine', 'set_machine_icon', 'remove_machine_icon',
        'list_machine_groups', 'create_machine_group', 'update_machine_group', 'delete_machine_group',
        'list_machine_policies', 'create_machine_policy', 'update_machine_policy',
        'start_maintenance', 'end_maintenance', 'rescan_machine', 'check_updates', 'get_updates_result',
        'install_updates', 'install_packages', 'reboot_machine', 'add_machine', 'get_machine_connection_status', 'remove_machine',
        'get_firewall', 'open_port', 'close_port', 'get_disk_usage', 'clear_machine_data',
        'list_package_updates', 'create_package_rollout', 'get_package_rollout', 'list_vulnerabilities',
        'list_cloud_accounts', 'get_cloud_account_options', 'list_setup_profiles', 'create_cloud_server', 'get_cloud_server_operation', 'delete_cloud_server',
    ]);
    for (const name of ['remove_machine', 'delete_cloud_server', 'reboot_machine', 'delete_machine_group', 'install_updates', 'close_port', 'clear_machine_data', 'create_package_rollout']) {
        expect(all[name].annotations.destructiveHint).toBe(true);
        expect(all[name].inputSchema.required).toContain('confirm');
    }
    expect(all.install_packages.annotations.destructiveHint).toBe(false);
    expect(all.install_packages.inputSchema.required).toContain('confirm');
    expect(all.set_machine_icon.annotations.openWorldHint).toBe(true);
    expect(all.list_machines.annotations.readOnlyHint).toBe(true);
    expect(all.update_machine.annotations.readOnlyHint).toBe(false);

    const read = names((await mcpRequest(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'tools/list')).json('result.tools'));
    canonical(read, ['list_machines', 'get_machine', 'list_machine_groups', 'list_machine_policies', 'rescan_machine', 'get_updates_result', 'get_machine_connection_status', 'get_firewall', 'list_package_updates', 'get_package_rollout', 'list_vulnerabilities', 'list_cloud_accounts', 'get_cloud_account_options', 'list_setup_profiles', 'get_cloud_server_operation']);
    expect(all.check_updates.annotations.readOnlyHint).toBe(false);

    const viewer = names((await mcpRequest(workspace, await machineToolsViewer(workspace), 'tools/list')).json('result.tools'));
    canonical(viewer, ['list_machines', 'get_machine', 'list_machine_groups', 'list_machine_policies', 'rescan_machine', 'get_updates_result', 'get_firewall', 'list_package_updates', 'get_package_rollout', 'list_vulnerabilities']);
});

test('list_machines filters, sorts and pages like the machines page', async () => {
    const [workspace, web, key] = await machineToolsSetup();
    await web.forceFill({ cpu_percent: 10, ip_address: '10.0.0.1', provider: 'Hetzner' }).save();
    const db = await machineToolsMachine(workspace, 'db-1', { environment: MachineEnvironment.Staging, cpu_percent: 80, provider: 'DigitalOcean' });
    const old = await MachineFactory.new().for(workspace).create({ name: 'old-box', cpu_percent: 40, provider: 'Vultr' });
    await old.forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subHour() }).save();
    const eu = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'EU', key: 'eu' });
    const prod = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'env:prod', key: 'env:prod' });
    await db.forceFill({ maintenance_until: now().addHour(), maintenance_reason: 'Upgrade' }).save();
    await db.tags().attach([eu.id, prod.id]);
    await web.tags().attach(prod.id);
    await machineToolsMachine(await WorkspaceFactory.new().create(), 'theirs');

    const all = await mcpCall(workspace, key, 'list_machines');
    expect(all.error).toBe(false);
    expect(all.data.total).toBe(3);
    same(names(all.data.machines), ['db-1', 'old-box', 'web-1']);
    const row = (all.data.machines as Bag[]).find((machine) => machine.name === 'db-1')!;
    matches(row, { environment: 'staging', status: 'online', tags: ['env:prod', 'EU'], services: 3 });
    expect(row.maintenance.reason).toBe('Upgrade');
    expect(row.url).toBe(workspace.url() + '/machines/' + db.id);

    same(await listNames(workspace, key, { environment: 'staging' }), ['db-1']);
    same(await listNames(workspace, key, { status: 'offline' }), ['old-box']);
    same(await listNames(workspace, key, { status: 'maintenance' }), ['db-1']);
    same(await listNames(workspace, key, { tags: ['eu'] }), ['db-1']);
    same(await listNames(workspace, key, { tags: ['EU', String(prod.id)] }), ['db-1', 'web-1']);
    same(await listNames(workspace, key, { tags: ['EU', 'env:prod'], match: 'all' }), ['db-1']);
    same(await listNames(workspace, key, { tags: ['none'] }), ['old-box']);
    same(await listNames(workspace, key, { group: 'eu' }), ['db-1']);
    same(await listNames(workspace, key, { label: 'env=prod' }), ['db-1', 'web-1']);
    same(await listNames(workspace, key, { query: '10.0.0' }), ['web-1']);
    same(await listNames(workspace, key, { query: 'digital' }), ['db-1']);
    same(await listNames(workspace, key, { provider: 'hetzner' }), ['web-1']);
    same(await listNames(workspace, key, { provider: 'Digital' }), []);
    same(await listNames(workspace, key, { sort: 'cpu' }), ['db-1', 'web-1', 'old-box']);

    matches((await mcpCall(workspace, key, 'list_machines', { limit: 2 })).data, { total: 3, count: 2, more: true });
    matches((await mcpCall(workspace, key, 'list_machines', { limit: 2, offset: 2 })).data, { count: 1, more: false });

    expect((await mcpCall(workspace, key, 'list_machines', { tags: ['Nope'] })).text).toContain('No tag “Nope”');
    expect((await mcpCall(workspace, key, 'list_machines', { status: 'sleeping' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'list_machines', { limit: 1000 })).error).toBe(true);
});

test('get_machine gives the whole picture, without secrets', async () => {
    const [workspace, machine, key] = await machineToolsSetup();
    const destination = new BackupDestination();
    destination.forceFill({
        name: 'R2',
        type: 's3',
        settings: { endpoint: 'acc.r2.cloudflarestorage.com', region: 'auto', bucket: 'worlds', access_key: 'AKIA-VISIBLE-NOT', secret_key: 'shh-secret', path_style: true, prefix: 'serveros' },
        workspace_id: workspace.id,
    });
    await destination.save();
    await machine
        .forceFill({
            backup_destination_id: destination.id,
            backup_schedule: 'daily',
            memory_used_mb: 2048,
            disk_percent: 50,
            disks: [{ mount: '/', used: 50 * 1024 ** 3, total: 100 * 1024 ** 3 }],
            facts: {
                hostname: 'box-1', os: 'ubuntu', os_version: '24.04', kernel: '6.8.0', arch: 'x86_64',
                cpu_cores: 4, cpu_model: 'AMD EPYC', memory_bytes: 8 * 1024 ** 3, docker_version: '27.1',
                boot_ts: now().subDay().getTimestamp(),
                hosting: { provider: 'Hetzner', region: 'eu-central', zone: 'hel1-dc2' },
                disks: [{ mount: '/', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 100 * 1024 ** 3 }],
                interfaces: [{ name: 'eth0', addresses: ['203.0.113.5'] }],
            },
        })
        .save();
    const backup = new Backup();
    backup.forceFill({ backup_destination_id: destination.id, service: 'docker:aaa', service_name: 'shop', trigger: 'scheduled', state: 'succeeded', machine_id: machine.id });
    await backup.save();
    const page = await StatusPage.draftFor(machine);
    await page.forceFill({ enabled: true }).save();
    const updates = {
        manager: 'apt',
        upgradable: ['openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]', 'curl/noble-updates 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]'],
        security: ['openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]'],
        reboot_required: true,
        applied: false,
    };
    for (const [kind, state, result] of [['discover', 'succeeded', null], ['deploy', 'failed', null], ['package_updates', 'succeeded', updates]] as const) {
        await DaemonJob.query().forceCreate({ id: crypto.randomUUID(), machine_id: machine.id, kind, state, result, error: state === 'failed' ? { message: 'Build failed' } : null });
    }

    const result = await mcpCall(workspace, key, 'get_machine', { machine: 'WEB-1' });
    expect(result.error).toBe(false);
    const data = result.data;
    matches(data, { id: machine.id, name: 'web-1', status: 'online' });
    matches(data.facts, { hostname: 'box-1', os: 'ubuntu', osVersion: '24.04', cpuCores: 4, memoryTotalMb: 8192, docker: true, dockerVersion: '27.1' });
    matches(data.facts.hosting, { region: 'eu-central', zone: 'hel1-dc2' });
    same(data.facts.interfaces[0], { name: 'eth0', addresses: ['203.0.113.5'] });
    matches(data.usage, { memoryUsedMb: 2048, memoryTotalMb: 8192, memoryPercent: 25, diskPercent: 50 });
    matches(data.usage.disks[0], { mount: '/', device: '/dev/sda1', fsType: 'ext4', percent: 50, totalGb: 100.0 });
    matches(data.services, { total: 3, byStatus: { running: 2, exited: 1 }, containers: 2, managed: 1 });
    same(data.services.notRunning, [{ key: 'docker:bbb', name: 'worker', status: 'exited' }]);
    matches(data.backups, { schedule: 'daily', backupableServices: 1 });
    matches(data.backups.destination, { name: 'R2', type: 's3', where: 's3://worlds/serveros' });
    matches(data.backups.lastRun, { service: 'shop', state: 'succeeded' });
    expect(data.statusPage.planAllows).toBe(true);
    matches(data.statusPage.own, { slug: page.slug, enabled: true, live: true });
    expect(data.statusPage.own.url.endsWith('/status/' + page.slug)).toBe(true);
    matches(data.updates, { waiting: 2, security: 1, rebootRequired: true });
    same((data.recentJobs as Bag[]).map((job) => job.kind as string).sort(), ['deploy', 'package_updates']);
    expect((data.recentJobs as Bag[]).find((job) => job.kind === 'deploy')!.error).toBe('Build failed');

    expect(result.text).not.toContain('shh-secret');
    expect(result.text).not.toContain('AKIA-VISIBLE-NOT');

    const theirs = await machineToolsMachine(await WorkspaceFactory.new().create(), 'theirs');
    const foreign = await mcpCall(workspace, key, 'get_machine', { machine: String(theirs.id) });
    expect(foreign.error).toBe(true);
    expect(foreign.text).toContain('No machine');
    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'theirs' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'get_machine', { machine: ['x'] })).text).toContain('Invalid arguments');
});

test('get_machine and list_machines give an offline machine’s readings only as its last reading, with each disk once', async () => {
    const [workspace, machine, key] = await machineToolsSetup();
    const mounts = ['/etc/resolv.conf', '/etc/hostname', '/etc/hosts', '/var/lib/docker'];
    await machine
        .forceFill({
            last_seen_at: now().subDays(30),
            cpu_percent: 66,
            memory_used_mb: 3431,
            disk_percent: 9,
            disks: mounts.map((mount) => ({ mount, used: 40 * 2 ** 30, total: 429 * 2 ** 30 })),
            facts: { memory_bytes: 8 * 2 ** 30, disks: mounts.map((mount) => ({ mount, device: '/dev/vda1', fs_type: 'ext4', total_bytes: 452 * 2 ** 30 })) },
        })
        .save();
    const seen = machine.last_seen_at!.toIso8601String();

    const data = (await mcpCall(workspace, key, 'get_machine', { machine: 'web-1' })).data;
    matches(data, { status: 'offline', cpuPercent: null, memoryUsedMb: null, diskPercent: null });
    same(data.lastReading, { at: seen, cpuPercent: 66, memoryUsedMb: 3431, diskPercent: 9 });
    matches(data.usage, { readingAt: seen, cpuPercent: null, memoryUsedMb: null, memoryPercent: null, diskPercent: null });
    expect(data.usage.disks).toEqual([{ mount: '/var/lib/docker', device: '/dev/vda1', fsType: 'ext4', totalGb: 429, usedGb: 40, percent: 9 }]);

    const row = (await mcpCall(workspace, key, 'list_machines')).data.machines[0];
    matches(row, { name: 'web-1', cpuPercent: null, memoryUsedMb: null });
    expect(row.lastReading.cpuPercent).toBe(66);
});

test('update_machine renames and moves environments like settings, recorded via MCP', async () => {
    const [workspace, machine, key] = await machineToolsSetup();

    const result = await mcpCall(workspace, key, 'update_machine', { machine: machine.id, name: '  api-1 ', environment: 'staging' });
    expect(result.error).toBe(false);
    same(result.data.changed, { name: { from: 'web-1', to: 'api-1' }, environment: { from: 'production', to: 'staging' } });
    const renamed = await fresh(machine);
    expect(renamed.name).toBe('api-1');
    expect(renamed.environment).toBe(MachineEnvironment.Staging);

    const rename = await Activity.query().where('action', 'machine.rename').sole();
    expect(rename.subject).toBe('api-1');
    expect(rename.user_id).toBe(workspace.owner_id);
    matches(rename.meta, { from: 'web-1', via: 'mcp' });
    matches((await Activity.query().where('action', 'machine.environment').sole()).meta, { to: 'staging', via: 'mcp' });

    expect((await mcpCall(workspace, key, 'update_machine', { machine: 'api-1', environment: 'staging' })).data.changed).toBeNull();
    expect(await Activity.query().count()).toBe(2);

    expect((await mcpCall(workspace, key, 'update_machine', { machine: 'api-1' })).text).toContain('Give a new name');
    expect((await mcpCall(workspace, key, 'update_machine', { machine: 'api-1', name: '   ' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'update_machine', { machine: 'api-1', environment: 'qa' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'update_machine', { machine: 'api-1', name: 'a'.repeat(256) })).error).toBe(true);

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'update_machine', { machine: 'api-1', name: 'x' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'update_machine', { machine: 'api-1', name: 'x' })).text).toContain('read-only');
    expect((await fresh(machine)).name).toBe('api-1');
});

test('set_machine_icon fetches a public image and stores it like an upload; remove_machine_icon clears it', async () => {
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
        'https://cdn.example.com/logo.png': Http.response(Buffer.from(MACHINE_TOOLS_PNG, 'base64'), 200, { 'Content-Type': 'image/png' }),
        'https://cdn.example.com/logo.svg': Http.response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 200, { 'Content-Type': 'image/svg+xml' }),
    });
    const [workspace, machine, key] = await machineToolsSetup();
    await machine.forceFill({ icon_path: 'machine-icons/old.png' }).save();
    await Storage.disk('public').put('machine-icons/old.png', 'old');

    const result = await mcpCall(workspace, key, 'set_machine_icon', { machine: 'web-1', url: 'https://cdn.example.com/logo.png' });
    expect(result.error).toBe(false);
    const path = (await fresh(machine)).icon_path as string;
    expect(path.startsWith('machine-icons/')).toBe(true);
    expect(path).not.toBe('machine-icons/old.png');
    expect(result.data.icon).toBe(Storage.disk('public').url(path));
    await Storage.disk('public').assertExists(path);
    await Storage.disk('public').assertMissing('machine-icons/old.png');

    expect((await mcpCall(workspace, key, 'set_machine_icon', { machine: 'web-1', url: 'http://cdn.example.com/logo.png' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'set_machine_icon', { machine: 'web-1', url: 'https://cdn.example.com/logo.svg' })).text).toContain('isn’t a PNG');
    expect((await mcpCall(workspace, key, 'set_machine_icon', { machine: 'web-1', url: 'https://internal.example.com/logo.png' })).text).toContain('private network');
    expect((await fresh(machine)).icon_path).toBe(path);

    expect((await mcpCall(workspace, key, 'remove_machine_icon', { machine: 'web-1' })).data.removed).toBe(true);
    await Storage.disk('public').assertMissing(path);
    expect((await fresh(machine)).icon_path).toBeNull();
    expect((await mcpCall(workspace, key, 'remove_machine_icon', { machine: 'web-1' })).data.removed).toBe(false);
});

test('the deprecated machine group tools still work, on tags', async () => {
    const [workspace, web, key] = await machineToolsSetup();
    const db = await machineToolsMachine(workspace, 'db-1');
    const cache = await machineToolsMachine(workspace, 'cache-1');
    const old = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'Old', key: 'old' });
    await cache.tags().attach(old.id);

    const created = await mcpCall(workspace, key, 'create_machine_group', { name: ' EU ', machines: ['web-1', String(cache.id), web.id] });
    expect(created.error).toBe(false);
    expect(created.data.group.name).toBe('EU');
    same(names(created.data.group.machines), ['cache-1', 'web-1']);
    expect(created.data.deprecated).toContain('tags');
    const eu = await Tag.query().where('name', 'EU').sole();
    same(names(await (await fresh(cache)).tags().get()), ['EU', 'Old']);

    const list = (await mcpCall(workspace, key, 'list_machine_groups')).data;
    same(names(list.groups), ['EU', 'Old']);
    expect(list.ungroupedMachines).toBe(1);

    const changed = await mcpCall(workspace, key, 'update_machine_group', { group: 'eu', name: 'Europe', add: ['db-1'], remove: ['web-1'] });
    expect(changed.error).toBe(false);
    expect(changed.data.group.name).toBe('Europe');
    same(names(changed.data.group.machines), ['cache-1', 'db-1']);
    expect(changed.data.removed).toBe(1);
    same(await (await fresh(web)).tagIds(), []);

    const replaced = await mcpCall(workspace, key, 'update_machine_group', { group: String(eu.id), machines: [] });
    same(replaced.data.group.machines, []);
    expect(await eu.machines().count()).toBe(0);
    expect((await mcpCall(workspace, key, 'update_machine_group', { group: 'Europe' })).text).toContain('nothing to change');
    await mcpCall(workspace, key, 'update_machine_group', { group: 'Europe', machines: [] });
    const recorded = await Activity.query().whereIn('action', ['tag.create', 'tag.update', 'tags.assign']).orderBy('id').get();
    same(
        recorded.map((a) => [a.action, a.subject ?? null, (a.meta as Bag | null)?.via ?? null]),
        [['tag.create', 'EU', 'mcp'], ['tag.update', 'Europe', 'mcp'], ['tags.assign', null, 'mcp'], ['tags.assign', null, 'mcp']],
    );

    const theirs = await machineToolsMachine(await WorkspaceFactory.new().create(), 'theirs');
    const foreign = await Tag.query().forceCreate({ workspace_id: theirs.workspace_id, name: 'Theirs', key: 'theirs' });
    expect((await mcpCall(workspace, key, 'create_machine_group', { name: 'X', machines: [String(theirs.id)] })).text).toContain('No machine');
    expect((await mcpCall(workspace, key, 'update_machine_group', { group: String(foreign.id), name: 'Mine' })).text).toContain('No machine group');
    expect((await mcpCall(workspace, key, 'delete_machine_group', { group: String(foreign.id), confirm: 'Theirs' })).error).toBe(true);
    expect((await fresh(foreign)).name).toBe('Theirs');
    expect(await Tag.query().where('name', 'X').exists()).toBe(false);

    await db.tags().attach(eu.id);
    expect((await mcpCall(workspace, key, 'delete_machine_group', { group: 'Europe' })).text).toContain('confirm');
    expect((await mcpCall(workspace, key, 'delete_machine_group', { group: 'Europe', confirm: 'europe' })).text).toContain('doesn’t match');
    expect(await eu.fresh()).not.toBeNull();
    const deleted = await mcpCall(workspace, key, 'delete_machine_group', { group: 'Europe', confirm: 'Europe' });
    matches(deleted.data, { deleted: { id: eu.id, name: 'Europe' }, machinesUngrouped: 1 });
    expect(await Tag.query().find(eu.id)).toBeNull();
    same(await (await fresh(db)).tagIds(), []);
    expect((await Activity.query().where('action', 'tag.delete').sole()).subject).toBe('Europe');

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'create_machine_group', { name: 'V' })).text).toContain('doesn’t allow that');
});

test('maintenance starts and ends like the maintenance dialog', async () => {
    const [workspace, machine, key] = await machineToolsSetup();

    const started = await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', reason: ' Kernel upgrade ' });
    expect(started.error).toBe(false);
    matches(started.data.maintenance, { reason: 'Kernel upgrade', public: true });
    await machine.refresh();
    expect(machine.inMaintenance()).toBe(true);
    expect(machine.maintenance_until!.between(now().addMinutes(59), now().addMinutes(61))).toBe(true);
    matches((await Activity.query().where('action', 'machine.maintenance').sole()).meta, { minutes: 60, reason: 'Kernel upgrade', via: 'mcp' });

    await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', minutes: 1440, public: false });
    await machine.refresh();
    expect(machine.maintenance_until!.gt(now().addHours(23))).toBe(true);
    expect(machine.maintenance_public).toBe(false);
    expect(machine.maintenance_reason).toBeNull();

    expect((await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', minutes: 45 })).text).toContain('minutes must be one of');
    expect((await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', reason: 'x'.repeat(201) })).error).toBe(true);

    expect((await mcpCall(workspace, key, 'end_maintenance', { machine: 'web-1' })).data.ended).toBe(true);
    expect((await fresh(machine)).inMaintenance()).toBe(false);
    expect(await Activity.query().where('action', 'machine.maintenance_end').count()).toBe(1);
    matches((await mcpCall(workspace, key, 'end_maintenance', { machine: 'web-1' })).data, { ended: false });
    expect(await Activity.query().where('action', 'machine.maintenance_end').count()).toBe(1);

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'start_maintenance', { machine: 'web-1' })).text).toContain('doesn’t allow that');
});

test('maintenance planned and called off through MCP reads as done through MCP', async () => {
    const [workspace, , key] = await machineToolsSetup();

    const planned = await mcpCall(workspace, key, 'start_maintenance', { machine: 'web-1', starts_at: now().addDay().toIso8601String(), reason: 'Disk swap' });
    const id = planned.data.planned.id;
    const scheduled = await Activity.query().where('action', 'machine.maintenance_scheduled').sole();
    matches(scheduled.meta, { via: 'mcp' });
    expect(scheduled.source).toBe('mcp');

    expect((await mcpCall(workspace, key, 'end_maintenance', { machine: 'web-1', planned: id })).data.calledOff).toBe(true);
    matches((await Activity.query().where('action', 'machine.maintenance_cancelled').sole()).meta, { via: 'mcp' });
    expect((await mcpCall(workspace, key, 'end_maintenance', { machine: 'web-1', planned: id })).data.calledOff).toBe(false);
    expect(await Activity.query().where('action', 'machine.maintenance_cancelled').count()).toBe(1);
});

test('reboot_machine needs the name typed and holds alerts while it restarts', async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    expect((await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1' })).text).toContain('confirm');
    expect((await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-2' })).text).toContain('doesn’t match');
    same(machineToolsSent(), []);
    expect(await DaemonJob.query().count()).toBe(0);

    const result = await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' });
    expect(result.error).toBe(false);
    matches(result.data.job, { kind: 'reboot', state: 'queued', machineId: machine.id });
    same(machineToolsSent()[0].command.job, { type: 'reboot' });
    expect(machineToolsSent()[0].command.actor.name).toBe((await ownerOf(workspace)).email);
    await machine.refresh();
    expect(machine.inMaintenance()).toBe(true);
    expect(machine.maintenance_reason).toBe('Restarting after updates');
    expect(machine.maintenance_public).toBe(false);
    matches((await Activity.query().where('action', 'machine.reboot').sole()).meta, { via: 'mcp' });

    await machine.forceFill({ maintenance_until: now().addHours(2), maintenance_reason: 'Planned' }).save();
    await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' });
    expect((await fresh(machine)).maintenance_reason).toBe('Planned');

    await machine.forceFill({ last_seen_at: now().subHour(), maintenance_until: null }).save();
    expect((await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' })).text).toContain('offline');
    expect(await Activity.query().where('action', 'machine.reboot').count()).toBe(2);
    expect((await fresh(machine)).inMaintenance()).toBe(false);

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'reboot_machine', { machine: 'web-1', confirm: 'web-1' })).text).toContain('doesn’t allow that');
});

test('checking for updates and reading the result', async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    expect((await mcpCall(workspace, key, 'get_updates_result', { machine: 'web-1' })).text).toContain('hasn’t been checked');

    const check = await mcpCall(workspace, key, 'check_updates', { machine: 'web-1' });
    expect(check.error).toBe(false);
    matches(check.data, { kind: 'package_updates', check: true, state: 'queued', finished: false, report: null });
    same(machineToolsSent()[0].command.job, { type: 'package_updates', apply: false, security_only: false });
    const jobId = check.data.jobId;

    await DaemonJob.query()
        .whereKey(jobId)
        .update({
            state: 'succeeded',
            log: JSON.stringify(['Reading package lists...', 'Done']),
            result: JSON.stringify({
                manager: 'apt',
                upgradable: ['openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]', 'curl/noble-updates 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]'],
                security: ['openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]'],
                reboot_required: true,
                applied: false,
            }),
        });

    for (const which of [{ job: jobId }, {}]) {
        const result = await mcpCall(workspace, key, 'get_updates_result', { machine: 'web-1', ...which });
        expect(result.error).toBe(false);
        matches(result.data, { jobId, state: 'succeeded', finished: true, log: ['Reading package lists...', 'Done'], canPick: true });
        matches(result.data.report, { manager: 'apt', total: 2, securityCount: 1, rebootRequired: true, applied: false });
        same(result.data.report.packages[0], { name: 'openssl', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true, archs: ['amd64'], services: null });
    }

    const other = await machineToolsMachine(workspace, 'db-1');
    const deploy = await DaemonJob.query().forceCreate({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', state: 'queued' });
    expect((await mcpCall(workspace, key, 'get_updates_result', { machine: 'db-1', job: jobId })).text).toContain('No updates job');
    expect((await mcpCall(workspace, key, 'get_updates_result', { machine: 'web-1', job: deploy.id })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'get_updates_result', { machine: 'web-1', job: 'nope' })).text).toContain('Invalid arguments');

    const viewer = await machineToolsViewer(workspace);
    expect((await mcpCall(workspace, viewer, 'get_updates_result', { machine: 'web-1' })).error).toBe(false);
    expect((await mcpCall(workspace, viewer, 'check_updates', { machine: 'web-1' })).text).toContain('doesn’t allow that');

    config({ 'daemon.commands_enabled': false });
    expect((await mcpCall(workspace, key, 'check_updates', { machine: other.id })).text).toContain('isn’t turned on');
});

test('install_updates confirms, installs one batch at a time, and is recorded', async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1' })).text).toContain('confirm');
    expect(await DaemonJob.query().count()).toBe(0);

    const result = await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1', security_only: true });
    expect(result.error).toBe(false);
    matches(result.data, { kind: 'package_updates', check: false, state: 'queued' });
    same(machineToolsSent()[0].command.job, { type: 'package_updates', apply: true, security_only: true });
    expect(machineToolsSent()[0].command.timeout_secs).toBe(1800);
    matches((await Activity.query().where('action', 'machine.update').sole()).meta, { security_only: true, packages: null, via: 'mcp' });

    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1' })).text).toContain('already being installed');
    await DaemonJob.query().update({ state: 'succeeded' });

    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1', packages: ['--reinstall'] })).text).toContain('can’t start with a dash');
    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1', packages: ['openssh-server-'] })).text).toContain('can’t end with a dash');
    const picked = await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1', security_only: true, packages: ['openssl', 'libc6:amd64', 'openssl'] });
    expect(picked.data.kind).toBe('package_install');
    same(machineToolsSent()[1].command.job, { type: 'package_install', packages: ['openssl', 'libc6:amd64'] });
    matches((await Activity.query().where('action', 'machine.update').latest('id').first())!.meta, { packages: 2, security_only: false });
    await DaemonJob.query().update({ state: 'succeeded' });

    await machine.forceFill({ daemon_version: 'v0.1.0-pre.1' }).save();
    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1', packages: ['openssl'] })).text).toContain('can only install every update');

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'install_updates', { machine: 'web-1', confirm: 'web-1' })).text).toContain('doesn’t allow that');
});

test('install_packages confirms, sends a package_add job of its own, and needs a daemon that can', async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', packages: ['git'] })).text).toContain('confirm');
    expect(await DaemonJob.query().count()).toBe(0);

    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['-y'] })).text).toContain('can’t start with a dash');
    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['nginx-'] })).text).toContain('can’t end with a dash');
    const many = Array.from({ length: 21 }, (_, i) => `pkg${i + 1}`);
    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: many })).error).toBe(true);

    const result = await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['git', 'unzip', 'git'] });
    expect(result.error).toBe(false);
    matches(result.data, { packages: ['git', 'unzip'], state: 'queued' });
    same(machineToolsSent()[0].command.job, { type: 'package_add', packages: ['git', 'unzip'] });
    matches((await Activity.query().where('action', 'machine.packages_add').sole()).meta, { packages: ['git', 'unzip'], via: 'mcp' });

    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['curl'] })).text).toContain('already being installed');
    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1' })).text).toContain('already being installed');
    await DaemonJob.query().update({ state: 'succeeded' });

    await machine.forceFill({ daemon_version: 'v0.1.1-pre.34' }).save();
    expect((await mcpCall(workspace, key, 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['git'] })).text).toContain('too old');

    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'install_packages', { machine: 'web-1', confirm: 'web-1', packages: ['git'] })).text).toContain('doesn’t allow that');
});

test('a finished package_add leaves waiting updates alone and checks again', async () => {
    const [, machine] = await machineToolsSetup();
    await MachinePackageUpdate.query().insert({ machine_id: machine.id, name: 'openssl', installed: '3.0.1', candidate: '3.0.2', security: true, created_at: now(), updated_at: now() });
    Queue.fake();
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_add',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'package_add', packages: ['git'] } },
        result: { manager: 'apt', applied: true, held: [], installed: [{ name: 'git', version: '1:2.43.0' }] },
    });

    await PackageUpdates.ingest(job);

    same(await MachinePackageUpdate.query().where('machine_id', machine.id).pluck('name'), ['openssl']);
    Queue.assertPushed(CheckMachineUpdates);
});

test('rescan_machine asks for a scan once, for anyone, and says when it can’t', async () => {
    machineToolsGateway();
    const [workspace, machine] = await machineToolsSetup();
    const viewer = await machineToolsViewer(workspace);

    const first = await mcpCall(workspace, viewer, 'rescan_machine', { machine: 'web-1' });
    expect(first.error).toBe(false);
    matches(first.data, { started: true, reusedRunningScan: false });
    expect(first.data.job.kind).toBe('discover');
    expect(first.data.job).not.toHaveProperty('result');
    expect(first.data.services.total).toBe(3);
    same(machineToolsSent()[0].command.job, { type: 'discover' });

    const again = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'rescan_machine', { machine: 'web-1' });
    matches(again.data, { started: false, reusedRunningScan: true });
    expect(again.data.job.id).toBe(first.data.job.id);
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(1);

    await machine.forceFill({ last_seen_at: now().subHour() }).save();
    const offline = await mcpCall(workspace, viewer, 'rescan_machine', { machine: 'web-1' });
    expect(offline.error).toBe(false);
    matches(offline.data, { started: false, job: null });
    expect(offline.data.note).toContain('offline');
    expect(offline.data.lastScannedAt).not.toBeNull();
});

test('add_machine gives a one-time install command and its status can be followed', async () => {
    const [workspace, , key] = await machineToolsSetup();

    expect((await mcpCall(workspace, key, 'add_machine')).text).toContain('not published yet');

    config({ 'daemon.install_ready': true, 'daemon.install_url': 'https://serveros.test/install.sh', 'daemon.panel_url': 'https://serveros.test' });
    const result = await mcpCall(workspace, key, 'add_machine');
    expect(result.error).toBe(false);
    expect((result.data.command as string).startsWith("curl -fsSL 'https://serveros.test/install.sh' | sudo bash -s -- --token='")).toBe(true);
    expect(result.data.command).toContain("--panel='https://serveros.test'");
    const match = /--token='([a-f0-9]{64})'/.exec(result.data.command as string)!;
    const enrolment = await DaemonEnrolment.query().sole();
    expect(enrolment.id).toBe(result.data.enrolmentId);
    expect(enrolment.workspace_id).toBe(workspace.id);
    expect(enrolment.token_hash).toBe(createHash('sha256').update(match[1]).digest('hex'));
    expect(enrolment.expires_at!.between(now().addMinutes(14), now().addMinutes(16))).toBe(true);

    const status = async () => (await mcpCall(workspace, key, 'get_machine_connection_status', { enrolment: enrolment.id })).data;
    matches(await status(), { state: 'waiting', machine: null });

    const machine = await MachineFactory.new().for(workspace).create({ name: 'box-1' });
    await enrolment.forceFill({ machine_id: machine.id, used_at: now() }).save();
    matches(await status(), { state: 'enrolled' });
    matches((await status()).machine, { id: machine.id, name: 'box-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory: { services: [], listeners: [{ port: 22 }] } }).save();
    matches(await status(), { state: 'discovered', listeners: 1 });

    await enrolment.forceFill({ machine_id: null, used_at: null, expires_at: now().subMinute() }).save();
    expect((await status()).state).toBe('expired');

    const foreign = await DaemonEnrolment.query().create({ workspace_id: (await WorkspaceFactory.new().create()).id, token_hash: 'a'.repeat(64), expires_at: now().addMinutes(15) });
    expect((await mcpCall(workspace, key, 'get_machine_connection_status', { enrolment: foreign.id })).text).toContain('No machine connection');
    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'add_machine')).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'get_machine_connection_status', { enrolment: enrolment.id })).text).toContain('doesn’t allow that');
});

test('add_machine keeps to the plan’s machine limit', async () => {
    config({ 'daemon.install_ready': true, 'daemon.install_url': 'https://serveros.test/install.sh', 'daemon.panel_url': 'https://serveros.test' });
    const workspace = await WorkspaceFactory.new().trialExpired().create();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'add_machine')).text).toContain('has no plan, so AI apps can');
    expect(await DaemonEnrolment.query().count()).toBe(0);

    await workspace.forceFill({ plan: Plan.Pro, machine_limit_override: 1 }).save();
    expect((await mcpCall(workspace, key, 'add_machine')).error).toBe(false);

    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate.id, { role: 'admin' });
    await DaemonEnrolment.query().update({ user_id: teammate.id });
    expect((await mcpCall(workspace, key, 'add_machine')).text).toContain('reached its machine limit');
});

test('remove_machine needs the name typed, and only reaches this workspace', async () => {
    const [workspace, machine, key] = await machineToolsSetup();
    const theirs = await machineToolsMachine(await WorkspaceFactory.new().create(), 'web-1');

    expect((await mcpCall(workspace, key, 'remove_machine', { machine: 'web-1' })).text).toContain('confirm');
    expect((await mcpCall(workspace, key, 'remove_machine', { machine: 'web-1', confirm: 'WEB-1' })).text).toContain('doesn’t match');
    expect((await mcpCall(workspace, key, 'remove_machine', { machine: String(theirs.id), confirm: 'web-1' })).text).toContain('No machine');
    expect((await mcpCall(workspace, await machineToolsViewer(workspace), 'remove_machine', { machine: 'web-1', confirm: 'web-1' })).text).toContain('doesn’t allow that');
    expect(await Machine.query().count()).toBe(2);

    const result = await mcpCall(workspace, key, 'remove_machine', { machine: 'web-1', confirm: 'web-1' });
    expect(result.error).toBe(false);
    same(result.data.removed, { id: machine.id, name: 'web-1' });
    expect(await Machine.query().find(machine.id)).toBeNull();
    expect(await theirs.fresh()).not.toBeNull();

    const activity = await Activity.query().where('action', 'machine.remove').sole();
    expect(activity.subject).toBe('web-1');
    expect(activity.workspace_id).toBe(workspace.id);
    expect(activity.user_id).toBe(workspace.owner_id);
    matches(activity.meta, { via: 'mcp' });
});

test('get_machine says when the plan has no status pages, and whether the fleet page shows it', async () => {
    const [workspace, machine, key] = await machineToolsSetup(Plan.Essential);
    await (await StatusPage.draftFor(machine)).forceFill({ enabled: true }).save();

    const page = (await mcpCall(workspace, key, 'get_machine', { machine: 'web-1' })).data.statusPage;
    expect(page.planAllows).toBe(false);
    matches(page.own, { enabled: true, live: false });
    expect(page.fleet).toBeNull();
    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'web-1' })).data.updates).toBeNull();

    await workspace.forceFill({ plan: Plan.Business }).save();
    const fleet = new WorkspaceStatusPage();
    fleet.forceFill({ slug: 'acme-status', enabled: true, public: true, machines: [machine.id], workspace_id: workspace.id });
    await fleet.save();
    await machineToolsMachine(workspace, 'db-1');

    matches((await mcpCall(workspace, key, 'get_machine', { machine: 'web-1' })).data.statusPage.fleet, { slug: 'acme-status', live: true, showsThisMachine: true });
    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'db-1' })).data.statusPage.fleet.showsThisMachine).toBe(false);
});

test('server work keeps to the pace the dashboard allows', async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    for (let i = 1; i <= 3; i++) {
        expect((await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' })).error).toBe(false);
    }
    const fourth = await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' });
    expect(fourth.error).toBe(true);
    expect(fourth.text).toContain('3 times in the last minute');
    expect(await DaemonJob.query().where('kind', 'reboot').count()).toBe(3);
    expect(await Activity.query().where('action', 'machine.reboot').count()).toBe(3);

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin.id, { role: 'admin' });
    expect((await mcpCall(workspace, await mcpKey(workspace, admin), 'reboot_machine', { machine: 'web-1', confirm: 'web-1' })).error).toBe(false);

    for (let i = 1; i <= 5; i++) {
        await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'nope' });
    }
    expect((await mcpCall(workspace, key, 'install_updates', { machine: 'web-1', confirm: 'web-1' })).error).toBe(false);

    travel(61).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();
    await DaemonJob.query().whereIn('kind', ['package_updates', 'package_install']).update({ state: 'succeeded' });
    expect((await mcpCall(workspace, key, 'reboot_machine', { machine: 'web-1', confirm: 'web-1' })).error).toBe(false);
});

test('rescan_machine says when the gateway can’t be reached, and reads only this workspace', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ error: 'down' }, 503) });
    const [workspace, , key] = await machineToolsSetup();

    const result = await mcpCall(workspace, key, 'rescan_machine', { machine: 'web-1' });
    expect(result.error).toBe(false);
    matches(result.data, { started: false, job: null });
    expect(result.data.note).toContain('Couldn’t reach the machine');
    expect((await DaemonJob.query().sole()).state).toBe('refused');

    const theirs = await machineToolsMachine(await WorkspaceFactory.new().create(), 'theirs');
    expect((await mcpCall(workspace, key, 'rescan_machine', { machine: String(theirs.id) })).text).toContain('No machine');
    expect(await DaemonJob.query().where('machine_id', theirs.id).exists()).toBe(false);
});

test('a machine in another workspace can’t be changed, put in maintenance or rebooted', async () => {
    machineToolsGateway();
    const [workspace, , key] = await machineToolsSetup();
    const theirs = await machineToolsMachine(await WorkspaceFactory.new().create(), 'theirs');
    const id = String(theirs.id);

    for (const [tool, args] of [
        ['update_machine', { machine: id, name: 'mine' }],
        ['start_maintenance', { machine: id }],
        ['end_maintenance', { machine: id }],
        ['reboot_machine', { machine: id, confirm: 'theirs' }],
        ['install_updates', { machine: id, confirm: 'theirs' }],
        ['check_updates', { machine: id }],
        ['get_updates_result', { machine: id }],
        ['remove_machine_icon', { machine: id }],
    ] as [string, Bag][]) {
        expect((await mcpCall(workspace, key, tool, args)).text, tool).toContain('No machine');
    }

    await theirs.refresh();
    expect(theirs.name).toBe('theirs');
    expect(theirs.inMaintenance()).toBe(false);
    expect(await DaemonJob.query().count()).toBe(0);
    same(machineToolsSent(), []);
    expect(await Activity.query().count()).toBe(0);
});

test('remove_machine says what goes with a machine that receives backups', async () => {
    const [workspace, receiver, key] = await machineToolsSetup();
    const sender = await machineToolsMachine(workspace, 'db-1');
    const destination = new BackupDestination();
    destination.forceFill({ name: 'Vault', type: 'machine', machine_id: receiver.id, workspace_id: workspace.id });
    await destination.save();
    await sender.forceFill({ backup_destination_id: destination.id, backup_schedule: 'daily' }).save();

    const ask = await mcpCall(workspace, key, 'remove_machine', { machine: 'web-1' });
    expect(ask.error).toBe(true);
    expect(ask.text).toContain('backup destination “Vault”');
    expect(ask.text).toContain('db-1 will stop backing up');
    expect(await destination.fresh()).not.toBeNull();

    const result = await mcpCall(workspace, key, 'remove_machine', { machine: 'web-1', confirm: 'web-1' });
    expect(result.error).toBe(false);
    same(result.data.backupDestinationsRemoved, [{ id: destination.id, name: 'Vault' }]);
    same(result.data.machinesWithoutBackupDestination, [{ id: sender.id, name: 'db-1' }]);
    expect(await BackupDestination.query().find(destination.id)).toBeNull();
    expect((await fresh(sender)).backup_destination_id).toBeNull();
});

test("a disk scan says what's using the disk and what's safe to clear", async () => {
    machineToolsGateway();
    const [workspace, machine, key] = await machineToolsSetup();

    const scan = await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1' });
    expect(scan.error).toBe(false);
    matches(scan.data, { state: 'queued', finished: false, suggestions: [] });
    same(machineToolsSent()[0].command.job, { type: 'disk_usage' });

    const gb = 1024 ** 3;
    await DaemonJob.query()
        .whereKey(scan.data.jobId)
        .update({
            state: 'succeeded',
            finished_at: now(),
            result: JSON.stringify({
                path: '/', total: 24 * gb, used: 20 * gb, available: 4 * gb, partial: false, seconds: 3.2,
                dirs: [{ path: '/var/lib/postgresql', bytes: 9 * gb }, { path: '/var/log', bytes: Math.trunc(2.8 * gb) }, { path: '/var/cache/apt', bytes: 330 * 1024 ** 2 }],
                journal: Math.trunc(2.3 * gb),
                docker: [{ kind: 'Images', count: '3', active: '0', size: '1.371GB', reclaimable: '1.371GB (99%)' }, { kind: 'Containers', count: '0', active: '0', size: '0B', reclaimable: '0B' }],
            }),
        });

    const result = await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1', job: scan.data.jobId });
    matches(result.data, { state: 'succeeded', finished: true, available: 4 * gb, journal: Math.trunc(2.3 * gb) });
    same((result.data.suggestions as Bag[]).map((s) => s.command ?? null), ['journalctl --vacuum-size=200M', 'docker system prune -a', 'apt-get clean', null]);
    expect((result.data.suggestions[1].detail as string).startsWith('Images: 1.371GB.')).toBe(true);
    expect((result.data.suggestions[3].title as string).startsWith('Postgres data takes')).toBe(true);
    const db = await machineToolsMachine(workspace, 'db-1');
    expect((await mcpCall(workspace, key, 'get_disk_usage', { machine: db.id, job: scan.data.jobId })).text).toContain('No disk scan');

    await (await MachinePolicies.defaultFor(workspace)).update({ docker_cleanup: false });
    const kept = await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1', job: scan.data.jobId });
    same((kept.data.suggestions as Bag[]).map((s) => s.command ?? null), ['journalctl --vacuum-size=200M', 'apt-get clean', null]);
    expect(kept.data.docker).toHaveLength(2);

    await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1', path: '/var/lib' });
    same(machineToolsSent()[1].command.job, { type: 'disk_usage', path: '/var/lib' });
    expect((await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1', path: '/var/../etc' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1', path: 'var' })).text).toContain('Invalid arguments');

    await machine.forceFill({ daemon_version: 'v0.1.1-pre.18' }).save();
    expect((await mcpCall(workspace, key, 'get_disk_usage', { machine: 'web-1' })).text).toContain('too old');
});
