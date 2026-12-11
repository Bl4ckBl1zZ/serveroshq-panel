/** tests/Feature/AppLoadBalancingTest.php */
import crypto from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { Artisan } from '@/server/console/kernel';
import { Feature } from '@/server/enums/Feature';
import type { Limit } from '@/server/enums/Limit';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Sleep } from '@/server/laravel/sleep';
import { ValidationException } from '@/server/laravel/validation';
import { McpServer } from '@/server/mcp/McpServer';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { entitlements, type Entitlements } from '@/server/models/seams';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { AppLoadBalancing } from '@/server/support/Deploys/LoadBalancing/AppLoadBalancing';
import { CloudflareLoadBalancerDriver } from '@/server/support/Deploys/LoadBalancing/CloudflareLoadBalancerDriver';
import { type DriverAvailability, LoadBalancerDriver } from '@/server/support/Deploys/LoadBalancing/LoadBalancerDriver';
import { LoadBalancerSyncResult } from '@/server/support/Deploys/LoadBalancing/LoadBalancerSyncResult';
import { extensions } from '@/server/support/Extensions/Extensions';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, freezeTime, travel, travelBack, type TestResponse } from '@tests/harness';
import { FakeAws } from '@tests/Support/FakeAws';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';
import { FakeDigitalOcean } from '@tests/Support/FakeDigitalOcean';
import { FakeHetzner } from '@tests/Support/FakeHetzner';
import { FakeVultr } from '@tests/Support/FakeVultr';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const COMMIT = 'a'.repeat(40);

interface Env {
    workspace: Workspace;
    owner: User;
    web: Machine;
    b: Machine;
    edge: Machine;
    project: Project;
    url: string;
    lbUrl: string;
    syncUrl: string;
}

const fresh = async <T extends { fresh(): Promise<T | null> }>(model: T): Promise<T> => (await model.fresh())!;
const lb = (): AppLoadBalancing => AppLoadBalancing.make();
const nodes = (): AppNodes => AppNodes.make();
const firstRow = async (): Promise<AppLoadBalancer> => (await AppLoadBalancer.query().first())!;
const count = (value: object): number => (value instanceof Map ? value.size : Object.keys(value).length);
const keyOf = (value: object): string | undefined => Object.keys(value)[0];
const jobOf = (job: DaemonJob | null | undefined): Bag => ((job?.command ?? {}) as Bag).job as Bag;
const gateway = { '127.0.0.1:8090/*': Http.response({ queued: true }, 202) };

/** The first command sent to the gateway, decoded. */
function firstGatewayPayload(): Bag | null {
    const call = Http.recorded((request: Request) => request.url().endsWith('/commands'))[0];

    return call === undefined ? null : (JSON.parse(call[0].body()) as Bag);
}

async function lbSetup(fakeGateway = true): Promise<Env> {
    config({
        'daemon.commands_enabled': true,
        'daemon.scaling_since': '0.1.1-pre.54',
        'daemon.multi_server_since': '0.1.1-pre.55',
        'daemon.multi_entry_since': '0.1.1-pre.56',
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    if (fakeGateway) {
        Http.fake(gateway);
    }

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const mk = async (name: string, ip: string): Promise<Machine> => {
        const m = await MachineFactory.new().for(workspace).create({ name, ip_address: ip });
        await m.forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.56',
            proxy: 'caddy',
            facts: { cpu_cores: 4, memory_bytes: 8 * 1024 ** 3 },
            memory_used_mb: 1000,
        }).save();

        return m;
    };
    const web = await mk('web-1', '203.0.113.10');
    const b = await mk('worker-b', '203.0.113.11');
    const edge = await mk('edge-1', '203.0.113.20');

    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: web.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        result: { replicas: 2, port: 21000, commit: COMMIT },
        finished_at: now().subHours(1),
        command: { job: {
            type: 'deploy',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: COMMIT,
            port: 3000,
            domains: ['shop.example.com'],
            health: { path: '/up', expected_status: 200 },
        } },
    });
    await live.forceFill({ created_at: now().subHours(1) }).save();

    const project = new Project().forceFill({ name: 'Shop', workspace_id: workspace.id });
    await project.save();
    await new ProjectNode().forceFill({ machine_id: web.id, name: 'shop', kind: 'app', project_id: project.id }).save();
    for (const [m, host] of [[web, 2], [b, 3], [edge, 4]] as const) {
        await new ProjectMachine().forceFill({
            project_id: project.id,
            machine_id: m.id,
            host,
            listen_port: ProjectMachine.FIRST_PORT + host,
            public_key: Buffer.from(String(host).padEnd(32, 'k')).toString('base64'),
            state: 'up',
        }).save();
    }

    await AppRemote.query().forceCreate({
        machine_id: web.id,
        service: 'shop',
        node_machine_id: b.id,
        release_id: live.id,
        replicas: 2,
        target: 2,
        ports: [21001, 21002],
        state: 'serving',
    });

    const url = `${workspace.url()}/machines/${web.id}/apps/shop/scaling`;

    return {
        workspace,
        owner: (await workspace.related<User>('owner'))!,
        web,
        b,
        edge,
        project,
        url,
        lbUrl: url + '/load-balancer',
        syncUrl: url + '/load-balancer/sync',
    };
}

async function lbIntegration(workspace: Workspace, provider: string, credentials: Record<string, string>, meta: Bag = {}): Promise<Integration> {
    return Integration.query().create({
        workspace_id: workspace.id,
        provider,
        label: provider.charAt(0).toUpperCase() + provider.slice(1) + ' Prod',
        credentials,
        fingerprint: Integration.fingerprintOf(provider, credentials),
        meta,
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

/** A Cloudflare fake behind Http, with the gateway faked too. */
function cloudflare(loadBalancingEnabled = true): FakeCloudflare {
    const cf = new FakeCloudflare();
    cf.loadBalancingEnabled = loadBalancingEnabled;
    Http.preventStrayRequests();
    Http.fake({ 'api.cloudflare.com/*': (r: Request) => cf.handle(r), ...gateway });

    return cf;
}

const awsCredentials = { access_key_id: FakeAws.KEY_ID, secret_access_key: FakeAws.SECRET, region: 'us-east-1' };

test('Cloudflare load balancing creates monitor, weighted pool, and zone load balancer, and cleans up on removal', async () => {
    const env = await lbSetup(false);
    const cf = cloudflare();
    const zoneId = cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });

    const res = await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloudflare',
        steering: 'dynamic_latency',
        session_affinity: 'cookie',
        tls_mode: 'dns01',
    });

    res.assertOk()
        .assertJsonPath('loadBalancer.setting.driver', 'cloudflare')
        .assertJsonPath('loadBalancer.mode', CloudflareLoadBalancerDriver.MODE_LB)
        .assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE)
        .assertJsonPath('loadBalancer.hostname', 'shop.example.com');

    expect(count(cf.lbMonitors)).toBe(1);
    expect(Object.values(cf.lbMonitors)[0].path).toBe('/up');
    expect(count(cf.lbPools)).toBe(1);
    expect(Object.values(cf.lbPools)[0].origins).toHaveLength(2);
    expect(Object.values(cf.lbPools)[0].origins[0].weight).toBe(0.5);
    expect(count(cf.loadBalancers[zoneId])).toBe(1);
    expect(Object.values(cf.loadBalancers[zoneId])[0].steering_policy).toBe('dynamic_latency');
    expect(Object.values(cf.loadBalancers[zoneId])[0].session_affinity).toBe('cookie');

    // Secondary node receives multi-entry upstreams job with DNS-01 secretEnv (never persisted in command).
    const job = await DaemonJob.query().where('machine_id', env.b.id).where('kind', 'upstreams').latest().first();
    expect(job).not.toBeNull();
    expect(jobOf(job).edge).toBe(true);
    expect(jobOf(job).tls_mode).toBe('dns01');
    expect(jobOf(job).env ?? {}).not.toHaveProperty('CLOUDFLARE_API_TOKEN');

    const payload = firstGatewayPayload();
    expect(payload).not.toBeNull();
    expect(payload?.command?.job?.env?.CLOUDFLARE_API_TOKEN ?? null).toBe(FakeCloudflare.TOKEN);

    // Removing the load balancer deletes Cloudflare resources cleanly.
    await lb().remove(env.web, 'shop', env.owner);
    expect(cf.lbMonitors).toEqual({});
    expect(cf.lbPools).toEqual({});
    expect(cf.loadBalancers[zoneId]).toEqual({});
    expect(await AppLoadBalancer.query().where('machine_id', env.web.id).exists()).toBe(false);
});

test('Cloudflare automatically falls back to free proxied multi-origin DNS when load balancing is not enabled', async () => {
    const env = await lbSetup(false);
    const cf = cloudflare(false);
    cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });

    const res = await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloudflare',
    });

    res.assertOk()
        .assertJsonPath('loadBalancer.mode', CloudflareLoadBalancerDriver.MODE_DNS)
        .assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);

    const records = cf.recordsNamed('shop.example.com');
    expect(records).toHaveLength(2);
    expect(records.map((r) => r.content).sort()).toEqual(['203.0.113.10', '203.0.113.11']);
    expect(records.every((r) => r.proxied === true)).toBe(true);
});

test('Origin CA cert and key are stored encrypted, hidden from props, and passed transiently to secondary nodes', async () => {
    const env = await lbSetup(false);
    const cf = cloudflare();
    cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });

    const cert = '-----BEGIN CERTIFICATE-----\nTESTCERT\n-----END CERTIFICATE-----';
    const key = '-----BEGIN PRIVATE KEY-----\nTESTKEY\n-----END PRIVATE KEY-----';

    const res = await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloudflare',
        tls_mode: 'origin_ca',
        origin_ca_cert: cert,
        origin_ca_key: key,
    });

    res.assertOk()
        .assertJsonPath('loadBalancer.hasOriginCa', true);
    expect(res.getContent()).not.toContain('TESTCERT');
    expect(res.getContent()).not.toContain('TESTKEY');

    const payload = firstGatewayPayload();
    expect(payload).not.toBeNull();
    expect(payload?.command?.job?.env?.SERVEROS_ORIGIN_CERT ?? null).toBe(cert);
    expect(payload?.command?.job?.env?.SERVEROS_ORIGIN_KEY ?? null).toBe(key);
});

test('Dedicated edge proxy driver pushes WireGuard upstreams to chosen edge machines and clears them on removal', async () => {
    const env = await lbSetup();

    const res = await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'edge_proxy',
        edge_nodes: [env.edge.id],
    });

    res.assertOk()
        .assertJsonPath('loadBalancer.setting.driver', 'edge_proxy')
        .assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE)
        .assertJsonPath('loadBalancer.address', '203.0.113.20');

    const prefix = env.project.prefix();
    const edgeJob = await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').latest().first();
    expect(edgeJob).not.toBeNull();
    expect(jobOf(edgeJob).edge).toBe(true);
    expect(jobOf(edgeJob).domains).toEqual(['shop.example.com']);
    expect(jobOf(edgeJob).remote).toEqual(expect.arrayContaining([`${prefix}.2:21000`, `${prefix}.3:21001`, `${prefix}.3:21002`]));
    expect(jobOf(edgeJob).options).toBeTypeOf('object');

    // Switching back to entry_proxy clears the edge machine's proxy config.
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'entry_proxy',
    })).assertOk();

    const clearJob = await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').whereKeyNot(edgeJob!.id).first();
    expect(jobOf(clearJob).remote).toEqual([]);
    expect(jobOf(clearJob).domains).toEqual([]);
});

test('External load balancer driver exposes live origins, DNS records, HAProxy and nginx snippets', async () => {
    const env = await lbSetup();

    const res = await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'external',
    });

    res.assertOk()
        .assertJsonPath('loadBalancer.setting.driver', 'external')
        .assertJsonPath('loadBalancer.details.healthPath', '/up');
    expect(res.json('loadBalancer.details.dnsRecords')).toHaveLength(2);
    for (const part of ['backend serveros_shop', '203.0.113.10:443', '203.0.113.11:443']) expect(res.json('loadBalancer.details.haproxy')).toContain(part);
    for (const part of ['upstream serveros_shop', 'weight=2']) expect(res.json('loadBalancer.details.nginx')).toContain(part);
});

test('Cloud load balancer driver works with Hetzner, DigitalOcean, Vultr, and AWS', async () => {
    // 1. Hetzner
    const env = await lbSetup(false);
    const hetzner = new FakeHetzner();
    Http.preventStrayRequests();
    Http.fake({ 'api.hetzner.cloud/*': (r: Request) => hetzner.handle(r), ...gateway });
    const hzInt = await lbIntegration(env.workspace, 'hetzner', { token: FakeHetzner.TOKEN });
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloud_lb',
        integration_id: hzInt.id,
        region: 'fsn1',
    })).assertOk().assertJsonPath('loadBalancer.mode', 'hetzner').assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(hetzner.loadBalancers.size).toBe(1);
    expect([...hetzner.loadBalancers.values()][0].targets).toHaveLength(2);

    // Sync after removing remote machine removes target from Hetzner LB.
    await AppRemote.query().where('machine_id', env.web.id).delete();
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk();
    expect([...hetzner.loadBalancers.values()][0].targets).toHaveLength(1);

    await lb().remove(env.web, 'shop', env.owner);
    expect(hetzner.loadBalancers.size).toBe(0);

    // 2. DigitalOcean
    const digitalOcean = new FakeDigitalOcean();
    Http.fake({ 'api.digitalocean.com/*': (r: Request) => digitalOcean.handle(r), ...gateway });
    const doInt = await lbIntegration(env.workspace, 'digitalocean', { token: FakeDigitalOcean.TOKEN });
    await IntegrationServer.query().create({ integration_id: doInt.id, machine_id: env.web.id, server_id: '1001', name: 'web-1', details: { location: 'ams3' }, synced_at: now() });
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloud_lb',
        integration_id: doInt.id,
        region: 'ams3',
    })).assertOk().assertJsonPath('loadBalancer.mode', 'digitalocean').assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(digitalOcean.loadBalancers.size).toBe(1);
    expect([...digitalOcean.loadBalancers.values()][0].droplet_ids).toEqual([1001]);
    await lb().remove(env.web, 'shop', env.owner);
    expect(digitalOcean.loadBalancers.size).toBe(0);

    // 3. Vultr
    await IntegrationServer.query().delete();
    const vultr = new FakeVultr();
    Http.fake({ 'api.vultr.com/*': (r: Request) => vultr.handle(r), ...gateway });
    const vInt = await lbIntegration(env.workspace, 'vultr', { api_key: FakeVultr.KEY });
    await IntegrationServer.query().create({ integration_id: vInt.id, machine_id: env.web.id, server_id: 'inst-abc', name: 'web-1', details: { location: 'ams' }, synced_at: now() });
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloud_lb',
        integration_id: vInt.id,
        region: 'ams',
    })).assertOk().assertJsonPath('loadBalancer.mode', 'vultr').assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(count(vultr.loadBalancers)).toBe(1);
    expect(Object.values(vultr.loadBalancers)[0].instances).toEqual(['inst-abc']);
    await lb().remove(env.web, 'shop', env.owner);
    expect(vultr.loadBalancers).toEqual({});

    // 4. AWS (ALB + TargetGroup + Listener with full SigV4 verification)
    const aws = new FakeAws();
    Http.fake({ '*.amazonaws.com*': (r: Request) => aws.handle(r), ...gateway });
    const awsInt = await lbIntegration(env.workspace, 'aws', awsCredentials);
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloud_lb',
        integration_id: awsInt.id,
        region: 'us-east-1',
    })).assertOk().assertJsonPath('loadBalancer.mode', 'aws').assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(count(aws.loadBalancers['us-east-1'])).toBe(1);
    expect(count(aws.targetGroups['us-east-1'])).toBe(1);
    expect(count(aws.listeners['us-east-1'])).toBe(1);
    await lb().remove(env.web, 'shop', env.owner);
    expect(aws.loadBalancers['us-east-1']).toEqual({});
    expect(aws.targetGroups['us-east-1']).toEqual({});
});

test('Extensions can register a custom load balancer driver (for partner providers) and workspace feature gate is enforced', async () => {
    const env = await lbSetup();

    class PartnerDriver extends LoadBalancerDriver {
        synced = 0;

        key(): string {
            return 'partner_lb';
        }

        name(): string {
            return 'Partner Native LB';
        }

        description(): string {
            return 'Managed native partner load balancer.';
        }

        async available(): Promise<DriverAvailability> {
            return { usable: true, reason: null, details: { native: true } };
        }

        async sync(): Promise<LoadBalancerSyncResult> {
            this.synced++;

            return new LoadBalancerSyncResult({ state: AppLoadBalancer.ACTIVE, mode: 'partner_native', address: 'lb.partner.example' });
        }
    }
    const custom = new PartnerDriver();

    extensions().addLoadBalancerDriver(custom);

    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'partner_lb',
    })).assertOk()
        .assertJsonPath('loadBalancer.setting.driver', 'partner_lb')
        .assertJsonPath('loadBalancer.address', 'lb.partner.example');
    expect(custom.synced).toBe(1);

    // Feature::LoadBalancing entitlement check blocks when disabled by Entitlements.
    const inner = entitlements();
    app.instance('entitlements', {
        active: (w: Workspace) => inner.active(w),
        has: (w: Workspace, feature: Feature) => (feature === Feature.LoadBalancing ? false : inner.has(w, feature)),
        limit: (w: Workspace, limit: Limit) => inner.limit(w, limit),
    } satisfies Entitlements);

    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'external',
    })).assertUnprocessable();

    // Explicit sync also respects Feature::LoadBalancing entitlement.
    (await actingAs(env.owner).postJson(env.syncUrl))
        .assertOk()
        .assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);

    // MCP/API log redactor hides origin_ca_key and origin_ca_cert.
    const redacted = McpServer.redact({
        driver: 'cloudflare',
        origin_ca_key: '-----BEGIN PRIVATE KEY-----secret-----END PRIVATE KEY-----',
        origin_ca_cert: '-----BEGIN CERTIFICATE-----cert-----END CERTIFICATE-----',
    }) as Bag;
    expect(redacted.origin_ca_key).toBe('[hidden]');
    expect(redacted.origin_ca_cert).toBe('[hidden]');
});

/** A finished job, as the gateway reports it. */
async function lbJob(machine: Machine, kind: string, job: Bag, result: Bag = {}, state = 'succeeded'): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: (await machine.related<Workspace>('workspace'))!.owner_id,
        kind,
        service: 'shop',
        state,
        log: [],
        command: { job },
        result,
        finished_at: now(),
    });
}

/** The edge's newest list: one still on its way first. */
async function lbEdgeJob(edge: Machine): Promise<DaemonJob | null> {
    const jobs = await DaemonJob.query().where('machine_id', edge.id).where('kind', 'upstreams').get();
    const newestFirst = (list: DaemonJob[]) => [...list].sort((a, b) => (b.created_at?.getTimestamp() ?? 0) - (a.created_at?.getTimestamp() ?? 0));

    return newestFirst(jobs.filter((job) => job.state === 'queued'))[0] ?? newestFirst(jobs)[0] ?? null;
}

async function lbHetzner(env: Env): Promise<[FakeHetzner, Integration]> {
    const hetzner = new FakeHetzner();
    Http.preventStrayRequests();
    Http.fake({ 'api.hetzner.cloud/*': (r: Request) => hetzner.handle(r), ...gateway });
    const integration = await lbIntegration(env.workspace, 'hetzner', { token: FakeHetzner.TOKEN });
    (await actingAs(env.owner).putJson(env.lbUrl, {
        driver: 'cloud_lb',
        integration_id: integration.id,
        region: 'fsn1',
    })).assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);

    return [hetzner, integration];
}

test('an entry deploy with every copy on the entry sends its new ports to the edge proxies', async () => {
    const env = await lbSetup();
    await AppRemote.query().delete();
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id] })).assertOk();
    const prefix = env.project.prefix();
    expect(jobOf(await lbEdgeJob(env.edge)).remote).toEqual([`${prefix}.2:21000`]);

    const live = (await DaemonJob.query().where('machine_id', env.web.id).where('kind', 'deploy').first())!;
    await DaemonJob.query().where('kind', 'upstreams').update({ state: 'succeeded' });
    const deploy = await lbJob(env.web, 'deploy', jobOf(live), { replicas: 1, port: 22000, commit: COMMIT });
    await nodes().jobFinished(deploy);

    expect(jobOf(await lbEdgeJob(env.edge)).remote).toEqual([`${prefix}.2:22000`]);
});

test('the entry ports load balancers send to include a scale finished after the live deploy', async () => {
    const env = await lbSetup();
    expect(await AppLoadBalancing.entryPorts(env.web, 'shop')).toEqual([21000]);

    travel(1).minutes();
    await lbJob(env.web, 'scale', { type: 'scale', service: 'shop', replicas: 3 }, { replicas: 3, port: 21000, copies: [{ port: 21005 }, { port: 21006 }] });
    expect(await AppLoadBalancing.entryPorts(env.web, 'shop')).toEqual([21000, 21005, 21006]);

    // A scale of copies on another machine says nothing about the entry's.
    travel(1).minutes();
    await lbJob(env.web, 'scale', { type: 'scale', service: 'shop', replicas: 1, elsewhere: true }, { replicas: 1, port: 29999 });
    expect(await AppLoadBalancing.entryPorts(env.web, 'shop')).toEqual([21000, 21005, 21006]);
});

test('a machine switching versions keeps its old copies until every edge proxy has moved to the new ones', async () => {
    const env = await lbSetup();
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id] })).assertOk();
    await DaemonJob.query().where('kind', 'upstreams').update({ state: 'succeeded' });
    const prefix = env.project.prefix();

    const row = (await AppRemote.query().where('node_machine_id', env.b.id).first())!;
    const entryList = await lbJob(env.web, 'upstreams', { type: 'upstreams', service: 'shop', remote: [`${prefix}.3:21011`, `${prefix}.3:21012`] });
    await row.forceFill({ state: 'swapping', ports: [21011, 21012], old_ports: [21001, 21002], job_id: entryList.id }).save();

    // The entry's proxy moved: the edge is told, and the old copies wait for it.
    await nodes().jobFinished(entryList);
    const edgeJob = await lbEdgeJob(env.edge);
    expect((await fresh(row)).state).toBe('unrouting');
    expect(jobOf(edgeJob).remote).toEqual(expect.arrayContaining([`${prefix}.3:21011`, `${prefix}.3:21012`]));
    expect(jobOf(edgeJob).remote).not.toContain(`${prefix}.3:21001`);
    expect(await DaemonJob.query().where('machine_id', env.b.id).where('kind', 'retire').exists()).toBe(false);

    // Once the edge says it took the list, the old version goes.
    await DaemonJob.query().where('kind', 'upstreams').where('machine_id', '!=', env.web.id).update({ state: 'succeeded', finished_at: now() });
    await nodes().jobFinished(await fresh(edgeJob!));
    expect((await fresh(row)).state).toBe('retiring');
    expect(await DaemonJob.query().where('machine_id', env.b.id).where('kind', 'retire').exists()).toBe(true);
});

test('a version switch waits only for its own app’s proxies, not another workspace’s app of the same name', async () => {
    const env = await lbSetup();
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id] })).assertOk();
    await DaemonJob.query().where('kind', 'upstreams').update({ state: 'succeeded' });
    const prefix = env.project.prefix();

    // An unrelated app, also called shop, has an edge list on its way in another workspace.
    const stranger = await MachineFactory.new().for(await WorkspaceFactory.new().create()).create();
    await stranger.forceFill({ last_seen_at: now() }).save();
    await lbJob(stranger, 'upstreams', { type: 'upstreams', service: 'shop', edge: true, domains: ['shop.other.test'], remote: ['10.9.0.2:3000'] }, {}, 'queued');

    const row = (await AppRemote.query().where('node_machine_id', env.b.id).first())!;
    const entryList = await lbJob(env.web, 'upstreams', { type: 'upstreams', service: 'shop', remote: [`${prefix}.3:21011`, `${prefix}.3:21012`] });
    await row.forceFill({ state: 'swapping', ports: [21011, 21012], old_ports: [21001, 21002], job_id: entryList.id }).save();
    await nodes().jobFinished(entryList);
    const edgeJob = await lbEdgeJob(env.edge);
    expect((await fresh(row)).state).toBe('unrouting');

    await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').update({ state: 'succeeded', finished_at: now() });
    await nodes().jobFinished(await fresh(edgeJob!));

    expect((await fresh(row)).state).toBe('retiring');
    expect(await DaemonJob.query().where('machine_id', stranger.id).where('state', 'queued').exists()).toBe(true);
});

test('a failed cloud load balancer sync keeps the IDs of the load balancer it bills for', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const before = await firstRow();
    expect(before.external_id).not.toBeNull();

    // Every origin stops reporting: nothing to send to, so the sync fails.
    await Machine.query().whereIn('id', [env.web.id, env.b.id]).update({ last_seen_at: now().subHours(1) });
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);

    const after = await fresh(before);
    expect(after.external_id).toBe(before.external_id);
    expect(after.integration_id).toBe(before.integration_id);
    expect(after.region).toBe('fsn1');
    expect(hetzner.loadBalancers.size).toBe(1);
});

test('switching drivers stops when the old cloud load balancer cannot be deleted', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();
    hetzner.failNext('DELETE', 'load_balancers/' + row.external_id, 403);

    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'entry_proxy' }))
        .assertUnprocessable().assertJsonValidationErrors('driver');

    expect((await fresh(row)).driver).toBe('cloud_lb');
    expect((await fresh(row)).external_id).toBe(row.external_id);
    expect(hetzner.loadBalancers.size).toBe(1);
    expect(AppLoadBalancing.setting(await fresh(env.web), 'shop').driver).toBe('cloud_lb');

    // Once the provider answers, the switch goes through and the old one is deleted.
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'entry_proxy' })).assertOk();
    expect(hetzner.loadBalancers.size).toBe(0);
});

test('an AWS load balancer that fails part way is undone, or kept to delete later when undoing fails', async () => {
    const env = await lbSetup(false);
    const aws = new FakeAws();
    Http.preventStrayRequests();
    Http.fake({ '*.amazonaws.com*': (r: Request) => aws.handle(r), ...gateway });
    const awsInt = await lbIntegration(env.workspace, 'aws', awsCredentials);
    const save = async (): Promise<TestResponse> =>
        (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloud_lb', integration_id: awsInt.id, region: 'us-east-1' })).assertOk();

    // The listener fails: the load balancer and target group made before it are deleted again.
    aws.failElb = { CreateListener: 1 };
    (await save()).assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);
    expect(aws.loadBalancers['us-east-1']).toEqual({});
    expect(aws.targetGroups['us-east-1']).toEqual({});

    // The listener fails and so does undoing: what's left is saved, not forgotten.
    aws.failElb = { CreateListener: 1, DeleteLoadBalancer: 1 };
    (await save()).assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);
    const row = await firstRow();
    const leftLb = keyOf(aws.loadBalancers['us-east-1']);
    expect(leftLb).toBeDefined();
    expect(row.external_id).toBe(leftLb);
    expect(row.pool_id).toBe(keyOf(aws.targetGroups['us-east-1']));
    expect((row.config as Bag).partial ?? null).toBe(true);

    // The next sync deletes it and makes a whole one.
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(count(aws.loadBalancers['us-east-1'])).toBe(1);
    expect(aws.loadBalancers['us-east-1']).not.toHaveProperty([leftLb!]);
    expect(count(aws.targetGroups['us-east-1'])).toBe(1);
    expect(count(aws.listeners['us-east-1'])).toBe(1);
    expect(((await fresh(row)).config as Bag).partial ?? null).toBeNull();
});

test('Cloudflare saves each monitor and pool as it makes them, so a later failure keeps them', async () => {
    const env = await lbSetup(false);
    const cf = cloudflare();
    const zoneId = cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });
    cf.failNext('POST', `zones/${zoneId}/load_balancers`, 500);

    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloudflare' }))
        .assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);

    const row = await firstRow();
    expect(count(cf.lbMonitors)).toBe(1);
    expect(count(cf.lbPools)).toBe(1);
    expect(row.monitor_id).toBe(keyOf(cf.lbMonitors));
    expect(row.pool_id).toBe(keyOf(cf.lbPools));

    // Retried, it reuses them instead of making another monitor and pool.
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    expect(count(cf.lbMonitors)).toBe(1);
    expect(count(cf.lbPools)).toBe(1);
});

test('a load balancer whose machine is deleted while its removal fails is kept and removed later', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();
    hetzner.failNext('DELETE', 'load_balancers/' + row.external_id, 403);

    await env.web.delete();

    const kept = await AppLoadBalancer.query().find(row.id);
    expect(kept).not.toBeNull();
    expect(kept!.machine_id).toBeNull();
    expect(kept!.workspace_id).toBe(env.workspace.id);
    expect(kept!.state).toBe(AppLoadBalancer.REMOVING);
    expect(hetzner.loadBalancers.size).toBe(1);

    expect(await lb().retryRemovals()).toBe(1);
    expect(hetzner.loadBalancers.size).toBe(0);
    expect(await AppLoadBalancer.query().find(row.id)).toBeNull();
});

test('a failed removal carries on at the next sync instead of handing its resources to the default driver', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();
    hetzner.failNext('DELETE', 'load_balancers/' + row.external_id, 403);

    // Scaling goes off: its load balancer setting goes, but the provider refuses the delete.
    await AppScaling.changeSettings(env.web, 'shop', (settings) => {
        const { scaling: _gone, ...rest } = settings;

        return rest;
    });
    await lb().remove(env.web, 'shop', env.owner);
    expect((await fresh(row)).state).toBe(AppLoadBalancer.REMOVING);
    expect((await fresh(row)).external_id).toBe(row.external_id);

    await lb().syncIfActive(await fresh(env.web), 'shop', env.owner);

    expect(hetzner.loadBalancers.size).toBe(0);
    expect(await AppLoadBalancer.query().find(row.id)).toBeNull();
});

test('Cloudflare cleanup keeps IDs when Cloudflare refuses a delete, and only ignores not found', async () => {
    const env = await lbSetup(false);
    const cf = cloudflare();
    cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloudflare' })).assertOk()
        .assertJsonPath('loadBalancer.mode', CloudflareLoadBalancerDriver.MODE_LB);
    const row = await firstRow();
    cf.failNext('DELETE', 'accounts/' + (row.config as Bag).account_id + '/load_balancers/pools/' + row.pool_id, 403, FakeCloudflare.error(10000, 'Authentication error'));

    await lb().remove(env.web, 'shop', env.owner);

    const kept = await row.fresh();
    expect(kept).not.toBeNull();
    expect(kept!.state).toBe(AppLoadBalancer.REMOVING);
    expect(kept!.pool_id).toBe(row.pool_id);
    expect(kept!.monitor_id).toBe(row.monitor_id);
    expect(count(cf.lbPools)).toBe(1);

    // Retried, the zone load balancer it deleted already is not found and ignored, the rest goes.
    expect(await lb().retryRemovals()).toBe(1);
    expect(cf.lbPools).toEqual({});
    expect(cf.lbMonitors).toEqual({});
});

test('a Cloudflare rate limit or outage while checking for load balancing keeps the zone load balancer', async () => {
    Sleep.fake();
    const env = await lbSetup(false);
    const cf = cloudflare();
    const zoneId = cf.zone('example.com');
    await lbIntegration(env.workspace, 'cloudflare', { token: FakeCloudflare.TOKEN }, { zones: 1 });
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloudflare' })).assertOk()
        .assertJsonPath('loadBalancer.mode', CloudflareLoadBalancerDriver.MODE_LB);
    const row = await firstRow();

    await Cache.flush();
    for (let attempt = 1; attempt <= 3; attempt++) {
        cf.failNext('GET', 'accounts/acc1/load_balancers/pools', 503);
    }
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk()
        .assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED)
        .assertJsonPath('loadBalancer.mode', CloudflareLoadBalancerDriver.MODE_LB);

    expect(count(cf.loadBalancers[zoneId])).toBe(1);
    expect(count(cf.lbPools)).toBe(1);
    expect(count(cf.lbMonitors)).toBe(1);
    expect(cf.recordsNamed('shop.example.com')).toEqual([]);
    expect((await fresh(row)).external_id).toBe(row.external_id);
});

test('cloud load balancers follow protocol and health check changes', async () => {
    const env = await lbSetup(false);
    const [hetzner, integration] = await lbHetzner(env);
    const first = Number((await firstRow()).external_id);
    expect(hetzner.loadBalancers.get(first)!.services[0].health_check.http.path).toBe('/up');

    // The deploy's health check moves: the service checks the new path.
    const live = (await DaemonJob.query().where('machine_id', env.web.id).where('kind', 'deploy').first())!;
    await live.forceFill({ command: { job: { ...jobOf(live), health: { path: '/healthz', expected_status: 200 } } } }).save();
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk();
    expect(hetzner.loadBalancers.get(first)!.services[0].health_check.http.path).toBe('/healthz');

    // HTTP to TCP: a TCP service on 443 replaces the HTTP one on 80.
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloud_lb', integration_id: integration.id, region: 'fsn1', protocol: 'tcp' }))
        .assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    const lbs = [...hetzner.loadBalancers.values()];
    expect(lbs).toHaveLength(1);
    expect(hetzner.loadBalancers.has(first)).toBe(false);
    expect(lbs[0].services[0].protocol).toBe('tcp');
    expect(lbs[0].services[0].listen_port).toBe(443);

    // AWS too: the target group's health check path follows the deploy.
    const aws = new FakeAws();
    Http.fake({
        '*.amazonaws.com*': (r: Request) => aws.handle(r),
        'api.hetzner.cloud/*': (r: Request) => hetzner.handle(r),
        ...gateway,
    });
    const awsInt = await lbIntegration(env.workspace, 'aws', awsCredentials);
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'cloud_lb', integration_id: awsInt.id, region: 'us-east-1', protocol: 'http' }))
        .assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.ACTIVE);
    await live.forceFill({ command: { job: { ...jobOf(live), health: { path: '/ready', expected_status: 200 } } } }).save();
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk();
    expect(Object.values(aws.targetGroups['us-east-1'])[0].HealthCheckPath).toBe('/ready');
});

test('removing edge proxies clears only edges this app was sent to', async () => {
    const env = await lbSetup();
    // The entry itself is picked too: refused, so nothing of the app's was sent there.
    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.web.id, env.edge.id] }))
        .assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.DEGRADED);

    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'entry_proxy' })).assertOk();

    const cleared = async (m: Machine) => (await DaemonJob.query().where('machine_id', m.id).where('kind', 'upstreams').get())
        .filter((job) => (jobOf(job).edge ?? false) && Array.isArray(jobOf(job).domains) && jobOf(job).domains.length === 0);
    expect(await cleared(env.web)).toHaveLength(0);
    expect(await cleared(env.edge)).toHaveLength(1);
});

test('an edge proxy is never given an app name another machine’s app holds there', async () => {
    const env = await lbSetup();
    const other = await MachineFactory.new().for(env.workspace).create({ name: 'other-entry' });
    await AppLoadBalancer.query().create({
        machine_id: other.id, service: 'shop', driver: 'edge_proxy',
        state: AppLoadBalancer.ACTIVE, config: { edge_nodes: [env.edge.id], synced_edge_nodes: [env.edge.id] },
    });

    (await actingAs(env.owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id] }))
        .assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);
    expect(await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').exists()).toBe(false);

    // Copies of another machine's app by that name on the edge are refused too.
    await AppLoadBalancer.query().where('machine_id', other.id).delete();
    await AppRemote.query().forceCreate({ machine_id: other.id, service: 'shop', node_machine_id: env.edge.id, replicas: 1, target: 1, ports: [25000], state: 'serving' });
    (await actingAs(env.owner).postJson(env.syncUrl)).assertOk().assertJsonPath('loadBalancer.state', AppLoadBalancer.FAILED);
    expect(await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').exists()).toBe(false);
});

/**
 * Sleep::fake(syncWithCarbon: true) for a lock wait: the clock stays put while the lock's own
 * wait jumps 5 seconds a check, so a 20 second wait gives up at once.
 */
async function withoutLockWaits<T>(work: () => Promise<T>): Promise<T> {
    freezeTime();
    const realNow = Date.now.bind(Date);
    let jumped = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + (jumped += 5000));
    try {
        return await work();
    } finally {
        spy.mockRestore();
        travelBack();
    }
}

/**
 * Turns scaling off while a load balancer sync tries to run during the
 * scale request, the window between clearing the setting and removing
 * the row. The request is then refused, or goes through.
 */
async function lbTurnOffWithRacingSync(env: Env, refuse: boolean): Promise<void> {
    const owner = env.owner;
    await AppScaling.changeSettings(await fresh(env.web), 'shop', (settings) => ({
        ...settings,
        scaling: { ...((settings.scaling as Bag | undefined) ?? {}), mode: 'manual', replicas: 2 },
    }));
    const real = DaemonJobQueue.make();
    let raced = false;
    let racing = false;
    // test()->partialMock(DaemonJobQueue::class): queue() races a sync once, the rest is the real queue.
    class RacingQueue extends DaemonJobQueue {
        override async queue(...args: Parameters<DaemonJobQueue['queue']>): Promise<DaemonJob> {
            if (racing) {
                return real.queue(...args);
            }
            if (!raced) {
                raced = racing = true;
                try {
                    await withoutLockWaits(async () => lb().syncIfActive(await fresh(env.web), 'shop', owner));
                } finally {
                    racing = false;
                }
            }
            if (refuse) {
                throw new RuntimeException('The machine is offline.');
            }

            return real.queue(...args);
        }
    }
    const mock = app.instance(DaemonJobQueue.phpClass, new RacingQueue());

    // new ReflectionMethod(AppScaling::class, 'save'): the private save, on an AppScaling holding the mock.
    const scaling = new AppScaling(mock) as unknown as { save(machine: Machine, app: string, input: Bag, user: User): Promise<unknown> };
    const run = async () => scaling.save(await fresh(env.web), 'shop', { mode: 'off' }, owner);
    if (refuse) {
        await expect(run()).rejects.toBeInstanceOf(ValidationException);
    } else {
        await run();
    }
    expect(raced).toBe(true);
}

test('a sync during a refused turn-off of scaling leaves the cloud load balancer and its row alone', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();

    await lbTurnOffWithRacingSync(env, true);

    expect((await fresh(row)).driver).toBe('cloud_lb');
    expect((await fresh(row)).external_id).toBe(row.external_id);
    expect(hetzner.loadBalancers.size).toBe(1);
    expect(AppLoadBalancing.setting(await fresh(env.web), 'shop').driver).toBe('cloud_lb');
});

test('a sync during an accepted turn-off of scaling can’t hide the cloud load balancer from its removal', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);

    await lbTurnOffWithRacingSync(env, false);

    expect(hetzner.loadBalancers.size).toBe(0);
    expect(await AppLoadBalancer.query().exists()).toBe(false);
});

test('a sync after the load balancer setting was cleared elsewhere takes the old cloud load balancer down first', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();
    await AppScaling.changeSettings(await fresh(env.web), 'shop', (settings) => {
        const scaling = { ...((settings.scaling as Bag | undefined) ?? {}) };
        delete scaling.lb;

        return { ...settings, scaling };
    });

    // The provider fails: the row keeps its IDs, marked for removal.
    hetzner.failNext('DELETE', 'load_balancers/' + row.external_id, 403);
    await lb().syncIfActive(await fresh(env.web), 'shop', env.owner);
    expect((await fresh(row)).state).toBe(AppLoadBalancer.REMOVING);
    expect((await fresh(row)).external_id).toBe(row.external_id);
    expect(hetzner.loadBalancers.size).toBe(1);

    // Next time it answers, and the load balancer is deleted.
    await lb().syncIfActive(await fresh(env.web), 'shop', env.owner);
    expect(hetzner.loadBalancers.size).toBe(0);
});

test('a sync that waited on the lock uses the load balancer saved meanwhile, not the one its machine copy knew', async () => {
    const env = await lbSetup(false);
    const stale = await fresh(env.web);
    expect(AppLoadBalancing.setting(stale, 'shop').driver).toBe('entry_proxy');

    // Another request saves a cloud load balancer while this sync waits.
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();

    await lb().sync(stale, 'shop', env.owner);

    expect(hetzner.loadBalancers.size).toBe(1);
    expect((await fresh(row)).driver).toBe('cloud_lb');
    expect((await fresh(row)).external_id).toBe(row.external_id);
});

test('a version switch waits for an edge taken off the list until its jobs land', async () => {
    const env = await lbSetup();
    const edge2 = await MachineFactory.new().for(env.workspace).create({ name: 'edge-2', ip_address: '203.0.113.21' });
    await edge2.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.56', proxy: 'caddy' }).save();
    await new ProjectMachine().forceFill({
        project_id: env.project.id, machine_id: edge2.id, host: 5,
        listen_port: ProjectMachine.FIRST_PORT + 5, public_key: Buffer.from('5'.padEnd(32, 'k')).toString('base64'), state: 'up',
    }).save();
    const owner = env.owner;
    (await actingAs(owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id, edge2.id] })).assertOk();
    await DaemonJob.query().where('kind', 'upstreams').update({ state: 'succeeded' });
    const prefix = env.project.prefix();

    const row = (await AppRemote.query().where('node_machine_id', env.b.id).first())!;
    const entryList = await lbJob(env.web, 'upstreams', { type: 'upstreams', service: 'shop', remote: [`${prefix}.3:21011`, `${prefix}.3:21012`] });
    await row.forceFill({ state: 'swapping', ports: [21011, 21012], old_ports: [21001, 21002], job_id: entryList.id }).save();
    await nodes().jobFinished(entryList);
    expect((await fresh(row)).state).toBe('unrouting');
    expect((await lbEdgeJob(edge2))!.state).toBe('queued');

    // edge-2 is taken off the list while its update is still on its way.
    (await actingAs(owner).putJson(env.lbUrl, { driver: 'edge_proxy', edge_nodes: [env.edge.id] })).assertOk();

    // edge-1 lands: edge-2 still routes, maybe to the old version.
    await DaemonJob.query().where('machine_id', env.edge.id).where('kind', 'upstreams').update({ state: 'succeeded', finished_at: now() });
    await nodes().jobFinished(await fresh((await lbEdgeJob(env.edge))!));
    expect((await fresh(row)).state).toBe('unrouting');
    expect(await DaemonJob.query().where('machine_id', env.b.id).where('kind', 'retire').exists()).toBe(false);

    // Once edge-2's jobs land too, the old version goes.
    await DaemonJob.query().where('machine_id', edge2.id).where('kind', 'upstreams').update({ state: 'succeeded', finished_at: now() });
    await nodes().jobFinished(await fresh((await lbEdgeJob(edge2))!));
    expect((await fresh(row)).state).toBe('retiring');
});

test('review 203-3: moving the app machine to another workspace keeps its billed cloud load balancer to take down', async () => {
    const env = await lbSetup(false);
    const [hetzner] = await lbHetzner(env);
    const row = await firstRow();
    expect(hetzner.loadBalancers.size).toBe(1);

    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await MoveMachines.make().move([await fresh(env.web)], other, env.owner);

    // Kept for the old workspace, whose account made it, and marked to go.
    const kept = await row.fresh();
    expect(kept).not.toBeNull();
    expect(kept!.machine_id).toBeNull();
    expect(kept!.workspace_id).toBe(env.workspace.id);
    expect(kept!.state).toBe(AppLoadBalancer.REMOVING);
    expect(kept!.external_id).toBe(row.external_id);

    await Artisan.call('apps:cloud-cleanup');

    expect(hetzner.loadBalancers.size).toBe(0);
    expect(await AppLoadBalancer.query().count()).toBe(0);
    expect(hetzner.called('DELETE').filter((c) => c.startsWith('DELETE load_balancers'))).not.toEqual([]);
});
