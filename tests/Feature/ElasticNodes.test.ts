/** tests/Feature/ElasticNodesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { Artisan } from '@/server/console/kernel';
import { Feature } from '@/server/enums/Feature';
import type { Limit } from '@/server/enums/Limit';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { AppRemote } from '@/server/models/AppRemote';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { entitlements, type Entitlements } from '@/server/models/seams';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';
import { ElasticNodes } from '@/server/support/Deploys/ElasticNodes';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, travel } from '@tests/harness';
import { FakeAws } from '@tests/Support/FakeAws';
import { FakeDigitalOcean } from '@tests/Support/FakeDigitalOcean';
import { FakeHetzner } from '@tests/Support/FakeHetzner';
import { FakeVultr } from '@tests/Support/FakeVultr';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const fresh = async (machine: Machine): Promise<Machine> => (await machine.fresh())!;
const rowFresh = async (row: AppElasticNode): Promise<AppElasticNode> => (await row.fresh())!;
const elastic = (): ElasticNodes => ElasticNodes.make();

/** Machine::factory()->for($workspace)->create([...]). */
async function machineIn(workspace: Workspace, attributes: Bag): Promise<Machine> {
    const { name, ...rest } = attributes;
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine.forceFill(rest).save();

    return machine;
}

type ElasticApp = [Workspace, Machine, Project, Integration, FakeHetzner];

async function elasticApp(service = 'api'): Promise<ElasticApp> {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'daemon.scaling_since': '0.1.0',
        'daemon.multi_server_since': '0.1.0',
        'daemon.install_ready': true,
    });

    const hetzner = FakeHetzner.install();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ accepted: true }, 202) });
    Queue.fake([AdvanceIntegrationOperation]);

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const entry = await machineIn(workspace, {
        name: 'entry-1',
        ip_address: '198.51.100.10',
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        daemon_version: '0.9.0',
        proxy: 'caddy',
        memory_used_mb: 800,
        facts: { cpu_cores: 2, memory_bytes: 1024 * 1024 * 1024 },
        inventory: {
            complete: true,
            services: [{ key: 'docker:api1', name: `serveros-${service}-${'a'.repeat(12)}`, kind: 'container', status: 'running' }],
        },
        inventory_scanned_at: now(),
        service_stats: { 'docker:api1': { memUsed: 200 * 1048576 } },
        app_settings: {
            [service]: { scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, user_id: workspace.owner_id } },
        },
    });

    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: entry.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        command: { job: { type: 'deploy', service, repo: 'https://github.com/acme/api', commit: 'a'.repeat(40), domains: ['api.example.com'], health: { path: '/health' }, port: 8080 } },
        result: { commit: 'a'.repeat(40), port: 20100, replicas: 1, copies: [] },
        finished_at: now().subHours(2),
    });

    const project = new Project().forceFill({ name: 'Prod', workspace_id: workspace.id });
    await project.save();
    await new ProjectNode().forceFill({ project_id: project.id, machine_id: entry.id, name: service, kind: 'app' }).save();
    await ProjectMachine.forceCreate({
        project_id: project.id,
        machine_id: entry.id,
        host: 2,
        listen_port: 51820,
        public_key: 'entry-pubkey',
        state: 'up',
    });

    const integration = await Integration.query().create({
        workspace_id: workspace.id,
        provider: 'hetzner',
        label: 'Hetzner Prod',
        fingerprint: 'hz-' + Str.random(8),
        status: Integration.CONNECTED,
        credentials: { token: FakeHetzner.TOKEN },
    });

    return [workspace, entry, project, integration, hetzner];
}

const elasticUrl = (workspace: Workspace, entry: Machine, suffix = ''): string => workspace.url(`/machines/${entry.id}/apps/api/scaling/elastic${suffix}`);

async function saveElastic(workspace: Workspace, entry: Machine, input: Bag) {
    return actingAs(await ownerOf(workspace)).putJson(elasticUrl(workspace, entry), input);
}

async function provisionByHand(workspace: Workspace, entry: Machine) {
    return actingAs(await ownerOf(workspace)).postJson(elasticUrl(workspace, entry, '/provision'));
}

test('elastic scaling settings validate, save, list provider options, and preserve across AppScaling saves', async () => {
    const [workspace, entry, , integration] = await elasticApp();
    const owner = await ownerOf(workspace);

    const options = (await actingAs(owner).getJson(elasticUrl(workspace, entry, `/options/${integration.id}`))).assertOk();
    expect((options.json('locations') as Bag[]).map((l) => l.name)).toContain('fsn1');
    expect((options.json('types') as Bag[]).map((t) => t.name)).toContain('cx22');

    // Invalid min > max rejected.
    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 4,
        max_nodes: 2,
    })).assertUnprocessable();

    const saved = (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 0,
        max_nodes: 3,
        idle_minutes: 15,
        hourly_cap: 0.25,
    })).assertOk();

    expect(saved.json('elastic.setting.enabled')).toBe(true);
    expect(saved.json('elastic.setting.location')).toBe('fsn1');
    expect(saved.json('elastic.setting.serverType')).toBe('cx22');
    expect(saved.json('elastic.setting.maxNodes')).toBe(3);
    expect(saved.json('elastic.setting.hourlyCap')).toBe(0.25);

    // Updating AppScaling settings preserves elastic config.
    (await actingAs(owner).putJson(workspace.url(`/machines/${entry.id}/apps/api/scaling`), {
        mode: 'auto',
        min: 1,
        max: 6,
        cpu_target: 65,
    })).assertOk();

    expect(ElasticNodes.setting(await fresh(entry), 'api').enabled).toBe(true);
    expect(ElasticNodes.setting(await fresh(entry), 'api').serverType).toBe('cx22');
});

test('autoscaler provisions a cloud worker when existing machines are out of memory, enrols it into WireGuard, and drains/deletes once idle', async () => {
    const [workspace, entry, project, integration, hetzner] = await elasticApp();

    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 0,
        max_nodes: 2,
        idle_minutes: 10,
    })).assertOk();

    // Seed high CPU samples on entry-1 (which has only 260MB free vs 256MB reserve -> 0 copies fit).
    const ts = now().getTimestamp();
    for (let i = 0; i < 10; i++) {
        await ServiceSample.query().insert({ machine_id: entry.id, service: 'docker:api1', ts: ts - i * 15, cpu: 95.0, mem_used: 200 * 1048576 });
    }

    await Autoscaler.make().run();

    const elasticRow = await AppElasticNode.query().where('machine_id', entry.id).where('service', 'api').first();
    expect(elasticRow).not.toBeNull();
    expect(elasticRow!.state).toBe(AppElasticNode.PROVISIONING);
    expect(elasticRow!.location).toBe('fsn1');
    expect(elasticRow!.server_type).toBe('cx22');

    // Scaling event recorded the provisioning hold instead of refusing for memory.
    const event = await AppScalingEvent.query().where('machine_id', entry.id).where('service', 'api').latest('id').first();
    expect(event).not.toBeNull();
    expect(event!.reason).toContain(elasticRow!.name);

    // Simulate the new cloud server's daemon enrolling and claiming its IntegrationServer.
    const serverRow = await IntegrationServer.query().where('integration_id', integration.id).where('server_id', elasticRow!.server_id).firstOrFail();
    const enrolment = await DaemonEnrolment.query().findOrFail(serverRow.daemon_enrolment_id!);
    const worker = await machineIn(workspace, {
        name: elasticRow!.name,
        ip_address: '203.0.113.55',
        last_seen_at: now(),
        daemon_version: '0.9.0',
        facts: { cpu_cores: 2, memory_total_mb: 4096, memory_available_mb: 3500 },
    });

    await CloudServers.make().claim(enrolment, worker);

    let row = await rowFresh(elasticRow!);
    expect(row.state).toBe(AppElasticNode.JOINING_NETWORK);
    expect(row.node_machine_id).toBe(worker.id);
    expect((await AppScaling.setting(await fresh(entry), 'api')).nodes).toContain(worker.id);

    // Mark worker's project WireGuard membership up and reconcile -> READY.
    const member = (await ProjectMachine.query().where('project_id', project.id).where('machine_id', worker.id).first()) ?? new ProjectMachine();
    await member.forceFill({
        project_id: project.id,
        machine_id: worker.id,
        host: member.host || 3,
        listen_port: member.listen_port || 51820,
        public_key: 'worker-pubkey',
        state: 'up',
    }).save();

    const done = await elastic().reconcile(await fresh(entry), 'api');
    expect(done.ready).toBe(1);
    expect((await rowFresh(row)).state).toBe(AppElasticNode.READY);

    // Worker has 0 copies: first reconcile sets idle_since.
    await elastic().reconcile(await fresh(entry), 'api');
    expect((await rowFresh(row)).idle_since).not.toBeNull();

    // Backdate idle_since past idle_minutes (10) -> worker is cleanly deleted at Hetzner & removed locally.
    row = await rowFresh(row);
    await row.forceFill({ idle_since: now().subMinutes(15) }).save();
    const terminated = await elastic().reconcile(await fresh(entry), 'api');

    expect(terminated.terminated).toBe(1);
    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(await Machine.query().find(worker.id)).toBeNull();
    expect((await AppScaling.setting(await fresh(entry), 'api')).nodes).not.toContain(worker.id);
    expect(hetzner.servers.has(Number(row.server_id))).toBe(false);
});

test('elastic provisioning enforces max_nodes and hourly_cap, and never auto-deletes a worker hosting another app', async () => {
    const [workspace, entry, , integration] = await elasticApp();

    // Set a tight hourly cap (0.001) smaller than cx22's hourly price (~0.007).
    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 0,
        max_nodes: 3,
        idle_minutes: 5,
        hourly_cap: 0.001,
    })).assertOk();

    (await provisionByHand(workspace, entry)).assertUnprocessable().assertJsonValidationErrors(['elastic']);

    // Raise hourly cap and cap max_nodes at 1: first manual provision succeeds, second is blocked.
    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 0,
        max_nodes: 1,
        idle_minutes: 5,
        hourly_cap: 5.0,
    })).assertOk();

    (await provisionByHand(workspace, entry)).assertCreated();
    (await provisionByHand(workspace, entry)).assertUnprocessable();

    // If a ready elastic worker also has another app deployed on it, idle teardown skips it.
    const row = await AppElasticNode.query().firstOrFail();
    const worker = await machineIn(workspace, {
        name: row.name,
        last_seen_at: now(),
        daemon_version: '0.9.0',
        app_settings: { 'other-app': { scaling: { mode: 'off' } } },
    });
    await row.forceFill({ node_machine_id: worker.id, state: AppElasticNode.READY, idle_since: now().subHours(1) }).save();

    const done = await elastic().reconcile(await fresh(entry), 'api');
    expect(done.terminated).toBe(0);
    expect((await rowFresh(row)).state).toBe(AppElasticNode.READY);
    expect((await rowFresh(row)).idle_since).toBeNull();
});

test('terminating a busy elastic worker drains its copies before deleting the cloud server', async () => {
    const [workspace, entry, project, integration] = await elasticApp();

    const worker = await machineIn(workspace, { name: 'sos-api-abc123', last_seen_at: now(), daemon_version: '0.9.0' });
    await ProjectMachine.forceCreate({ project_id: project.id, machine_id: worker.id, host: 4, listen_port: 51820, public_key: 'worker-pk', state: 'up' });
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id,
        service: 'api',
        integration_id: integration.id,
        node_machine_id: worker.id,
        server_id: '42',
        name: worker.name,
        location: 'fsn1',
        server_type: 'cx22',
        state: AppElasticNode.READY,
    });
    const remote = await AppRemote.forceCreate({
        machine_id: entry.id,
        service: 'api',
        node_machine_id: worker.id,
        replicas: 2,
        target: 2,
        ports: [20100, 20101],
        state: 'serving',
    });

    // Manual delete starts draining instead of killing live traffic.
    (await actingAs(await ownerOf(workspace)).deleteJson(elasticUrl(workspace, entry, `/${row.id}`))).assertOk();

    expect((await rowFresh(row)).state).toBe(AppElasticNode.DRAINING);
    expect(await Machine.query().find(worker.id)).not.toBeNull();

    // Once copies finish draining, reconcile deletes the cloud server.
    await remote.delete();
    const done = await elastic().reconcile(await fresh(entry), 'api');
    expect(done.terminated).toBe(1);
    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(await Machine.query().find(worker.id)).toBeNull();
});

test('elastic scaling respects the workspace ElasticScaling feature entitlement', async () => {
    const [workspace, entry, , integration] = await elasticApp();

    const inner = entitlements();
    app.instance('entitlements', {
        active: (w: Workspace) => inner.active(w),
        has: (w: Workspace, feature: Feature) => (feature === Feature.ElasticScaling ? false : inner.has(w, feature)),
        limit: (w: Workspace, limit: Limit) => inner.limit(w, limit),
    } satisfies Entitlements);

    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
    })).assertUnprocessable().assertJsonValidationErrors(['elastic']);
});

test('elastic warm standby min_nodes provisions automatically and supports DigitalOcean, Vultr, and AWS accounts', async () => {
    const [workspace, entry] = await elasticApp();
    const owner = await ownerOf(workspace);

    // Install fakes for DigitalOcean, Vultr, and AWS.
    FakeDigitalOcean.install();
    FakeVultr.install();
    FakeAws.install();

    const providers = [
        { provider: 'digitalocean', label: 'DO Prod', credentials: { token: FakeDigitalOcean.TOKEN }, meta: {}, location: 'fra1', type: 's-2vcpu-4gb' },
        { provider: 'vultr', label: 'Vultr Prod', credentials: { api_key: FakeVultr.KEY }, meta: {}, location: 'ewr', type: 'vc2-2c-4gb' },
        { provider: 'aws', label: 'AWS Prod', credentials: { access_key_id: FakeAws.KEY_ID, secret_access_key: FakeAws.SECRET }, meta: { regions: ['us-east-1'] }, location: 'us-east-1', type: 't3.small' },
    ];

    for (const c of providers) {
        await AppElasticNode.query().delete();
        const int = await Integration.query().create({
            workspace_id: workspace.id,
            provider: c.provider,
            label: c.label,
            fingerprint: c.provider + '-' + Str.random(8),
            status: Integration.CONNECTED,
            credentials: c.credentials,
            meta: c.meta,
        });

        // Saving with min_nodes=1 triggers warm standby provisioning automatically.
        (await saveElastic(workspace, entry, {
            enabled: true,
            integration_id: int.id,
            location: c.location,
            server_type: c.type,
            min_nodes: 1,
            max_nodes: 2,
            idle_minutes: 15,
        })).assertOk();

        const row = await AppElasticNode.query().where('integration_id', int.id).first();
        expect(row, `${c.provider} failed to provision warm standby worker`).not.toBeNull();
        expect(row!.state).toBe(AppElasticNode.PROVISIONING);
        expect(row!.location).toBe(c.location);
        expect(row!.server_type).toBe(c.type);

        // Clean deletion through provider API.
        expect(await elastic().terminate(row!, owner, 'test')).toBe(true);
        expect((await rowFresh(row!)).state).toBe(AppElasticNode.TERMINATED);
    }
});

test('elastic workers protect against cross-workspace transfers, shared workloads, and provisioning timeouts', async () => {
    const [workspace, entry, project, integration] = await elasticApp();
    const owner = await ownerOf(workspace);

    // 1. Provisioning timeout moves worker to cleanup_pending, expires enrolment, and deletes server.
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id,
        service: 'api',
        integration_id: integration.id,
        server_id: '99999',
        name: 'sos-api-timedout',
        location: 'fsn1',
        server_type: 'cx22',
        state: AppElasticNode.PROVISIONING,
    });
    await row.forceFill({ created_at: now().subMinutes(60), updated_at: now().subMinutes(60) }).save();
    const enrolment = await DaemonEnrolment.forceCreate({
        workspace_id: workspace.id,
        user_id: workspace.owner_id,
        token_hash: crypto.createHash('sha256').update('tok-timeout').digest('hex'),
        expires_at: now().addHour(),
    });
    await IntegrationServer.forceCreate({
        integration_id: integration.id,
        server_id: '99999',
        name: 'sos-api-timedout',
        daemon_enrolment_id: enrolment.id,
        synced_at: now(),
    });

    await elastic().reconcile(await fresh(entry), 'api');
    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect((await enrolment.fresh())!.expires_at!.isPast()).toBe(true);

    // 2. Manual terminate never deletes a worker that hosts another workload.
    const sharedWorker = await machineIn(workspace, { name: 'sos-api-shared', last_seen_at: now() });
    await new ProjectNode().forceFill({ project_id: project.id, machine_id: sharedWorker.id, name: 'billing', kind: 'app' }).save();
    const sharedRow = await AppElasticNode.forceCreate({
        machine_id: entry.id,
        service: 'api',
        integration_id: integration.id,
        node_machine_id: sharedWorker.id,
        server_id: '88888',
        name: 'sos-api-shared',
        location: 'fsn1',
        server_type: 'cx22',
        state: AppElasticNode.READY,
    });

    expect(await elastic().terminate(sharedRow, owner, 'manual')).toBe(true);
    expect((await rowFresh(sharedRow)).state).toBe(AppElasticNode.TERMINATED);
    expect(await Machine.query().find(sharedWorker.id)).not.toBeNull();

    // 3. Moving an elastic worker to another workspace revokes the old workspace's deletion authority.
    const otherWorkspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const movedWorker = await machineIn(workspace, { name: 'sos-api-moved', last_seen_at: now() });
    const movedRow = await AppElasticNode.forceCreate({
        machine_id: entry.id,
        service: 'api',
        integration_id: integration.id,
        node_machine_id: movedWorker.id,
        server_id: '77777',
        name: 'sos-api-moved',
        location: 'fsn1',
        server_type: 'cx22',
        state: AppElasticNode.READY,
    });

    await MoveMachines.make().move([movedWorker], otherWorkspace, owner);
    expect((await rowFresh(movedRow)).state).toBe(AppElasticNode.TERMINATED);
    expect((await rowFresh(movedRow)).node_machine_id).toBeNull();
});

test('deleting the app’s machine while a worker’s server can’t be deleted keeps the worker to delete later', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    hetzner.server(42, 'sos-api-abc123', '203.0.113.42');
    const worker = await machineIn(workspace, { name: 'sos-api-abc123', last_seen_at: now(), daemon_version: '0.9.0' });
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id, node_machine_id: worker.id,
        server_id: '42', name: worker.name, location: 'fsn1', server_type: 'cx22', state: AppElasticNode.READY,
    });
    hetzner.failNext('DELETE', 'servers/42', 403);

    await entry.delete();

    const kept = await AppElasticNode.query().find(row.id);
    expect(kept).not.toBeNull();
    expect(kept!.machine_id).toBeNull();
    expect(kept!.state).toBe(AppElasticNode.CLEANUP_PENDING);
    expect(hetzner.servers.has(42)).toBe(true);

    const done = await elastic().reconcileAll();
    expect(done.terminated).toBe(1);
    expect((await rowFresh(kept!)).state).toBe(AppElasticNode.TERMINATED);
    expect(hetzner.servers.has(42)).toBe(false);
    expect(await Machine.query().find(worker.id)).toBeNull();
});

test('a pending worker cleanup keeps the server when another app was deployed there meanwhile', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    hetzner.server(42, 'sos-api-abc123', '203.0.113.42');
    const worker = await machineIn(workspace, { name: 'sos-api-abc123', last_seen_at: now(), daemon_version: '0.9.0' });
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id, node_machine_id: worker.id,
        server_id: '42', name: worker.name, location: 'fsn1', server_type: 'cx22', state: AppElasticNode.READY,
    });
    hetzner.failNext('DELETE', 'servers/42', 403);
    await entry.delete();
    expect((await rowFresh(row)).state).toBe(AppElasticNode.CLEANUP_PENDING);

    // Another app's copy lands on the worker before cleanup retries.
    const other = await machineIn(workspace, { name: 'entry-2', last_seen_at: now(), daemon_version: '0.9.0' });
    await AppRemote.forceCreate({
        machine_id: other.id, service: 'web', node_machine_id: worker.id,
        replicas: 1, target: 1, ports: [20100], state: 'serving',
    });

    await elastic().reconcileAll();

    expect(hetzner.servers.has(42)).toBe(true);
    expect(await Machine.query().find(worker.id)).not.toBeNull();
    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(String((await rowFresh(row)).error ?? '')).toContain('retained');
    expect(await AppRemote.query().where('node_machine_id', worker.id).count()).toBe(1);
});

/** Servers the fake Hetzner was asked to create. */
function elasticServersCreated(hetzner: FakeHetzner): number {
    return hetzner.called('POST').filter((c) => c === 'POST servers').length;
}

test('review 203-1: no cloud worker is made while cloud workers or the daemon gates are off, and one that never joins is still deleted', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    const provision = () => provisionByHand(workspace, entry);

    // Settings saved switched off still name the account, region and size.
    (await saveElastic(workspace, entry, { enabled: false, integration_id: integration.id, location: 'fsn1', server_type: 'cx22' })).assertOk();
    (await provision()).assertUnprocessable().assertJsonPath('errors.elastic.0', 'Turn cloud workers on for api first.');

    // Switched on, but scaling is off.
    (await saveElastic(workspace, entry, { enabled: true, integration_id: integration.id, location: 'fsn1', server_type: 'cx22' })).assertOk();
    await AppScaling.changeSettings(await fresh(entry), 'api', (settings) => {
        (settings.scaling as Bag).mode = 'off';

        return settings;
    });
    (await provision()).assertUnprocessable().assertJsonPath('errors.elastic.0', 'Turn scaling on for api first: cloud workers run its copies.');

    // On, but no daemon release runs copies yet, as in production today.
    await AppScaling.changeSettings(await fresh(entry), 'api', (settings) => {
        (settings.scaling as Bag).mode = 'auto';

        return settings;
    });
    config({ 'daemon.scaling_since': null, 'daemon.multi_server_since': null });
    (await provision()).assertUnprocessable().assertJsonPath('errors.elastic.0', (m: string) => m.includes('can’t run copies on cloud workers yet'));
    expect(elasticServersCreated(hetzner)).toBe(0);
    expect(await AppElasticNode.query().count()).toBe(0);

    // A worker made before (or by an older panel) that never joins is
    // deleted by the cleanup, which doesn't wait for scaling_since.
    hetzner.server(77, 'sos-api-stuck', '203.0.113.77');
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id,
        server_id: '77', name: 'sos-api-stuck', location: 'fsn1', server_type: 'cx22',
        state: AppElasticNode.PROVISIONING,
    });
    await row.forceFill({ created_at: now().subHours(2), updated_at: now().subHours(2) }).save();
    await Artisan.call('apps:autoscale');
    expect((await rowFresh(row)).state).toBe(AppElasticNode.PROVISIONING);
    await Artisan.call('apps:cloud-cleanup');

    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(hetzner.servers.has(77)).toBe(false);
    expect((await rowFresh(row)).failed_at).not.toBeNull();
});

test('review 203-2: a worker that never comes up is counted, so the backoff pauses the replacements', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();

    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 1,
        max_nodes: 2,
    })).assertOk();
    expect(elasticServersCreated(hetzner)).toBe(1);

    // The pass that gives up on a worker doesn't make the next one.
    const timeOut = () => AppElasticNode.query().where('state', AppElasticNode.PROVISIONING).update({ created_at: now().subMinutes(46) });
    await timeOut();
    await elastic().reconcile(await fresh(entry), 'api');
    expect(elasticServersCreated(hetzner)).toBe(1);

    // Each failure counts: after three in a row, no more are made.
    for (let i = 0; i < 8; i++) {
        await timeOut();
        await elastic().reconcile(await fresh(entry), 'api');
    }

    const rows = await AppElasticNode.query().orderBy('id').get();
    expect(elasticServersCreated(hetzner)).toBe(3);
    expect(rows.filter((r) => r.state === AppElasticNode.TERMINATED)).toHaveLength(3);
    expect(rows.filter((r) => r.failed_at !== null)).toHaveLength(3);
    expect(rows.every((r) => String(r.error ?? '').includes('Timed out'))).toBe(true);
    const paused = await elastic().provision(await fresh(entry), 'api', await ownerOf(workspace), 'min_nodes');
    expect(paused.created).toBe(false);
    expect(paused.reason).toContain('the last 3 failed to come up');
});

test('review 203-3b: moving the app machine keeps deleting a worker server whose deletion was still pending', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    hetzner.server(4242, 'sos-api-pending', '198.51.100.42');
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id,
        service: 'api',
        integration_id: integration.id,
        server_id: '4242',
        name: 'sos-api-pending',
        location: 'fsn1',
        server_type: 'cx22',
        state: AppElasticNode.CLEANUP_PENDING,
        error: 'Hetzner said 503',
    });

    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await MoveMachines.make().move([await fresh(entry)], other, await ownerOf(workspace));
    expect((await rowFresh(row)).state).toBe(AppElasticNode.CLEANUP_PENDING);
    expect((await rowFresh(row)).machine_id).toBeNull();

    await elastic().reconcileAll();

    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(hetzner.servers.has(4242)).toBe(false);
});

test('moving the app machine deletes its workers that still ran its copies, even before the copies are stopped', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    hetzner.server(43, 'sos-api-busy', '203.0.113.43');
    const worker = await machineIn(workspace, { name: 'sos-api-busy', last_seen_at: now(), daemon_version: '0.9.0' });
    const row = await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id, node_machine_id: worker.id,
        server_id: '43', name: 'sos-api-busy', location: 'fsn1', server_type: 'cx22', state: AppElasticNode.READY,
    });
    await AppRemote.forceCreate({
        machine_id: entry.id, service: 'api', node_machine_id: worker.id,
        replicas: 2, target: 2, ports: [20100, 20101], state: 'serving',
    });

    await MoveMachines.make().move([await fresh(entry)], await WorkspaceFactory.new().onPlan(Plan.Pro).create(), await ownerOf(workspace));
    await elastic().reconcileAll();

    expect((await rowFresh(row)).state).toBe(AppElasticNode.TERMINATED);
    expect(hetzner.servers.has(43)).toBe(false);
});

test('cloud worker settings are checked against the provider, and only people who manage machines list its options', async () => {
    const [workspace, entry, , integration] = await elasticApp();
    const save = (withInput: Bag) => saveElastic(workspace, entry, { enabled: true, integration_id: integration.id, location: 'fsn1', server_type: 'cx22', ...withInput });
    (await save({ location: 'mars1' })).assertUnprocessable().assertJsonValidationErrors('location');
    (await save({ server_type: 'cx9999' })).assertUnprocessable().assertJsonValidationErrors('server_type');
    (await save({ image: 'no-such-system' })).assertUnprocessable().assertJsonValidationErrors('image');
    (await save({})).assertOk();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).getJson(elasticUrl(workspace, entry, `/options/${integration.id}`))).assertForbidden();
});

test("a cloud account that still runs an app's workers or load balancers can't be disconnected", async () => {
    const [workspace, entry, , integration] = await elasticApp();
    await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id,
        server_id: '9', name: 'sos-api-x', location: 'fsn1', server_type: 'cx22', state: AppElasticNode.READY,
    });
    const owner = await ownerOf(workspace);
    const disconnect = () => actingAs(owner).delete(workspace.url(`/integrations/${integration.id}`), { confirm: integration.label });

    (await disconnect()).assertSessionHasErrors('confirm');
    expect(await Integration.query().find(integration.id)).not.toBeNull();

    await AppElasticNode.query().update({ state: AppElasticNode.TERMINATED });
    (await disconnect()).assertSessionHasNoErrors();
    expect(await Integration.query().find(integration.id)).toBeNull();
});

/** Cloud workers for api on, with one kept warm, as the review's backoff tests set them. */
async function elasticWarmOne(workspace: Workspace, entry: Machine, integration: Integration): Promise<void> {
    (await saveElastic(workspace, entry, {
        enabled: true,
        integration_id: integration.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 1,
        max_nodes: 2,
    })).assertOk();
}

/** As the scheduler goes: a worker fails 45 minutes after it was made, and the next pass makes another. */
async function failRound(entry: Machine): Promise<void> {
    travel(46).minutes();
    await elastic().reconcile(await fresh(entry), 'api');
    travel(1).minutes();
    await elastic().reconcile(await fresh(entry), 'api');
}

test('review 203-5: with real timeouts, workers that never come up pause after 3 in a row, and stay paused', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    await elasticWarmOne(workspace, entry, integration);

    for (let i = 0; i < 10; i++) await failRound(entry);

    expect(elasticServersCreated(hetzner)).toBe(3);
    expect(await AppElasticNode.query().whereNotNull('failed_at').count()).toBe(3);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);
    expect((await elastic().props(await fresh(entry), 'api')).paused).toBe(true);
    expect((await elastic().props(await fresh(entry), 'api')).failuresBeforePause).toBe(ElasticNodes.FAILURES_BEFORE_PAUSE);
});

test('a pause ends when someone adds a worker by hand or saves the settings again', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    await elasticWarmOne(workspace, entry, integration);
    const failAll = async () => {
        for (let i = 0; i < 3; i++) await failRound(entry);
    };
    await failAll();
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);
    expect(elasticServersCreated(hetzner)).toBe(3);

    // By hand: the button makes one, and the count starts again.
    travel(1).minutes();
    (await provisionByHand(workspace, entry)).assertCreated();
    expect(elasticServersCreated(hetzner)).toBe(4);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(false);

    // Three more fail: paused again, until the settings are saved.
    await failAll();
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);
    const made = elasticServersCreated(hetzner);
    travel(1).minutes();
    await elasticWarmOne(workspace, entry, integration);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(false);
    expect(elasticServersCreated(hetzner)).toBe(made + 1);
});

test('a worker that comes up breaks a run of failures', async () => {
    const [, entry, , integration] = await elasticApp();
    const worker = (failed: unknown, ready: unknown) => AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id,
        server_id: String(crypto.randomInt(1000, 999999)), name: 'sos-api-' + Str.random(6), location: 'fsn1', server_type: 'cx22',
        state: AppElasticNode.TERMINATED, failed_at: failed, ready_at: ready,
    });
    await worker(now(), null);
    await worker(now(), null);
    await worker(null, now());
    await worker(now(), null);
    await worker(now(), null);
    // Still being made: counts neither way.
    await AppElasticNode.forceCreate({
        machine_id: entry.id, service: 'api', integration_id: integration.id,
        server_id: '5', name: 'sos-api-new', location: 'fsn1', server_type: 'cx22', state: AppElasticNode.PROVISIONING,
    });
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(false);

    // One that came up and failed later still came up.
    await worker(now(), now());
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(false);

    await worker(now(), null);
    await worker(now(), null);
    await worker(now(), null);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);
});

test('a click on add worker that makes no server leaves the pause on', async () => {
    const [workspace, entry, , integration, hetzner] = await elasticApp();
    await elasticWarmOne(workspace, entry, integration);
    for (let i = 0; i < 3; i++) await failRound(entry);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);

    // The provider refuses the click: 422 "Hetzner says this project has reached a limit".
    hetzner.failNext('POST', 'servers', 403, { error: { code: 'resource_limit_exceeded', message: 'server limit reached' } });
    (await provisionByHand(workspace, entry)).assertUnprocessable();

    for (let i = 0; i < 5; i++) await failRound(entry);

    expect(await AppElasticNode.query().count()).toBe(3);
    expect(await ElasticNodes.paused(await fresh(entry), 'api')).toBe(true);
});
