/** tests/Feature/Mcp/AppScalingToolsTest.php */
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Scopes } from '@/server/mcp/Scopes';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { Project } from '@/server/models/Project';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, getJson, withHeader, type TestResponse } from '@tests/harness';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';
import { FakeHetzner } from '@tests/Support/FakeHetzner';

async function scalingApiSetup(): Promise<[Workspace, Machine, Integration, Integration, string, FakeHetzner, FakeCloudflare]> {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'daemon.scaling_since': '0.1.0',
        'daemon.multi_server_since': '0.1.0',
        'daemon.multi_entry_since': '0.1.0',
        'daemon.install_ready': true,
    });

    const hetzner = FakeHetzner.install();
    const cf = FakeCloudflare.install();
    cf.zone('example.com');
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    Queue.fake([AdvanceIntegrationOperation]);

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.10' });
    await machine.forceFill({
        uid: Str.uuid(),
        last_seen_at: now(),
        daemon_version: '0.9.0',
        proxy: 'caddy',
        memory_used_mb: 500,
        facts: { cpu_cores: 4, memory_bytes: 8 * 1024 ** 3 },
        inventory: {
            complete: true,
            services: [{ key: 'docker:shop1', name: `serveros-shop-${'a'.repeat(12)}`, kind: 'container', status: 'running' }],
        },
        inventory_scanned_at: now(),
    }).save();

    await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: {
            type: 'deploy',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: 'a'.repeat(40),
            port: 3000,
            domains: ['shop.example.com'],
            health: { path: '/up', expected_status: 200 },
        } },
        result: { replicas: 1, port: 21000, commit: 'a'.repeat(40), copies: [] },
        finished_at: now().subHours(1),
    });

    const project = new Project().forceFill({ name: 'Shop', workspace_id: workspace.id });
    await project.save();
    await new ProjectNode().forceFill({ project_id: project.id, machine_id: machine.id, name: 'shop', kind: 'app' }).save();
    await new ProjectMachine().forceFill({
        project_id: project.id,
        machine_id: machine.id,
        host: 2,
        listen_port: 51820,
        public_key: 'web-pk',
        state: 'up',
    }).save();

    const hz = await Integration.query().create({
        workspace_id: workspace.id,
        provider: 'hetzner',
        label: 'Hetzner Prod',
        fingerprint: `hz-${Str.random(8)}`,
        status: Integration.CONNECTED,
        credentials: { token: FakeHetzner.TOKEN },
    });

    const cfInt = await Integration.query().create({
        workspace_id: workspace.id,
        provider: 'cloudflare',
        label: 'Cloudflare Prod',
        fingerprint: `cf-${Str.random(8)}`,
        status: Integration.CONNECTED,
        credentials: { token: FakeCloudflare.TOKEN },
        meta: { zones: 1 },
    });

    const [, key] = await McpToken.issueKey(workspace, (await workspace.related<User>('owner'))!, 'API', [...Scopes.ALL], McpToken.API);

    return [workspace, machine, hz, cfInt, key, hetzner, cf];
}

test('API v1 and MCP tools inspect and update scaling, load balancing, and elastic cloud workers', async () => {
    const [, machine, hz, , key] = await scalingApiSetup();
    const call = (method: string, path: string, body: Record<string, unknown> = {}): Promise<TestResponse> =>
        withHeader('Authorization', `Bearer ${key}`).json(method, `/api/v1/${path}`, body);

    // 1. Get scaling state.
    (await call('GET', `machines/${machine.id}/apps/shop/scaling`))
        .assertOk()
        .assertJsonPath('data.app', 'shop')
        .assertJsonPath('data.scaling.setting.mode', 'off');

    // 2. Enable automatic scaling with memory/RPS/p95 triggers.
    (await call('PUT', `machines/${machine.id}/apps/shop/scaling`, {
        mode: 'auto',
        min: 1,
        max: 6,
        cpu_target: 70,
        memory_target: 80,
        rps_target: 150,
        p95_target_ms: 250,
    })).assertOk()
        .assertJsonPath('data.scaling.setting.mode', 'auto')
        .assertJsonPath('data.scaling.setting.memoryTarget', 80)
        .assertJsonPath('data.scaling.setting.rpsTarget', 150)
        .assertJsonPath('data.scaling.setting.p95TargetMs', 250);

    // 3. Configure & sync Cloudflare load balancer.
    (await call('PUT', `machines/${machine.id}/apps/shop/load-balancer`, {
        driver: 'cloudflare',
        steering: 'dynamic_latency',
        tls_mode: 'dns01',
    })).assertOk()
        .assertJsonPath('data.loadBalancer.setting.driver', 'cloudflare')
        .assertJsonPath('data.loadBalancer.state', 'active');

    (await call('POST', `machines/${machine.id}/apps/shop/load-balancer/sync`))
        .assertOk()
        .assertJsonPath('data.loadBalancer.state', 'active');

    // 4. Configure elastic cloud workers, provision one, and remove it.
    (await call('PUT', `machines/${machine.id}/apps/shop/elastic`, {
        enabled: true,
        integration_id: hz.id,
        location: 'fsn1',
        server_type: 'cx22',
        min_nodes: 0,
        max_nodes: 3,
        idle_minutes: 15,
        hourly_cap: 1.5,
    })).assertOk()
        .assertJsonPath('data.elastic.setting.enabled', true)
        .assertJsonPath('data.elastic.setting.location', 'fsn1');

    const provisioned = (await call('POST', `machines/${machine.id}/apps/shop/elastic/workers`)).assertOk();
    const workerId = provisioned.json('data.worker.id') as number;
    expect(Number.isInteger(workerId)).toBe(true);
    expect((await AppElasticNode.query().find(workerId))?.state).toBe(AppElasticNode.PROVISIONING);

    (await call('DELETE', `machines/${machine.id}/apps/shop/elastic/workers/${workerId}`))
        .assertOk()
        .assertJsonPath('data.deletedNow', true);
    expect((await AppElasticNode.query().find(workerId))?.state).toBe(AppElasticNode.TERMINATED);

    // 5. OpenAPI document includes the new routes.
    const spec = (await getJson('/api/v1/openapi.json')).assertOk().json() as { paths: Record<string, unknown> };
    for (const path of [
        '/machines/{machine}/apps/{app}/scaling',
        '/machines/{machine}/apps/{app}/load-balancer',
        '/machines/{machine}/apps/{app}/load-balancer/sync',
        '/machines/{machine}/apps/{app}/elastic',
        '/machines/{machine}/apps/{app}/elastic/workers',
        '/machines/{machine}/apps/{app}/elastic/workers/{worker}',
    ]) {
        expect(spec.paths).toHaveProperty([path]);
    }
});
