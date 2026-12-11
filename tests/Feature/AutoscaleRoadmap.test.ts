/** tests/Feature/AutoscaleRoadmapTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { ServiceSample } from '@/server/models/ServiceSample';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

interface Roadmap {
    workspace: Workspace;
    owner: User;
    web: Machine;
    b: Machine;
    c: Machine;
    live: DaemonJob;
    url: string;
}

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const nodes = (): AppNodes => AppNodes.make();
const fresh = async (machine: Machine): Promise<Machine> => (await machine.fresh())!;
/** new ReflectionMethod(AppScaling::class, 'save'): the save behind change(), without its lock. */
const save = (machine: Machine, appName: string, input: Bag, user: User): Promise<unknown> =>
    (AppScaling.make() as unknown as { save: (m: Machine, a: string, i: Bag, u: User) => Promise<unknown> }).save(machine, appName, input, user);

async function roadmapSetup(deployOverrides: Bag = {}): Promise<Roadmap> {
    config({
        'daemon.commands_enabled': true,
        'daemon.scaling_since': '0.1.1-pre.54',
        'daemon.multi_server_since': '0.1.1-pre.55',
        'daemon.multi_entry_since': '0.1.1-pre.56',
        'daemon.compose_scaling_since': '0.1.1-pre.56',
        'daemon.read_only_volumes_since': '0.1.1-pre.56',
        'daemon.shared_storage_since': '0.1.1-pre.56',
        'daemon.coordinated_rollout_since': '0.1.1-pre.56',
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const mk = async (name: string, ip: string): Promise<Machine> => {
        const m = await MachineFactory.new().for(workspace).create({ name, ip_address: ip });
        await m.forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.56',
            proxy: 'caddy',
            facts: { cpu_cores: 2, memory_bytes: 4 * 1024 ** 3 },
            memory_used_mb: 1000,
            inventory: {
                complete: true,
                services: [
                    { key: 'docker:shop-1', name: 'serveros-shop-aaaaaaaaaaaa', status: 'running' },
                    { key: 'docker:shop-2', name: 'serveros-shop-aaaaaaaaaaaa-c2', status: 'running' },
                ],
            },
            inventory_scanned_at: now(),
        }).save();

        return m;
    };
    const web = await mk('web-1', '203.0.113.10');
    const b = await mk('worker-b', '203.0.113.11');
    const c = await mk('worker-c', '203.0.113.12');

    const jobSpec = {
        type: 'deploy',
        service: 'shop',
        repo: 'https://github.com/acme/shop',
        commit: A,
        port: 3000,
        domains: ['shop.example.com'],
        health: { path: '/up', expected_status: 200 },
        limits: { cpu_millis: 1000, memory_mb: 512 },
        ...deployOverrides,
    };

    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: web.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        result: { replicas: 2, port: 21000, commit: A },
        finished_at: now().subHours(1),
        command: { job: jobSpec },
    });
    await live.forceFill({ created_at: now().subHours(1) }).save();

    await web.forceFill({ app_settings: { shop: { limits: { cpus: 1.0, memory_mb: 512 } } } }).save();

    const project = new Project().forceFill({ name: 'Shop', workspace_id: workspace.id });
    await project.save();
    await new ProjectNode().forceFill({ machine_id: web.id, name: 'shop', kind: 'app', project_id: project.id }).save();
    for (const [m, host] of [[web, 2], [b, 3], [c, 4]] as const) {
        await new ProjectMachine().forceFill({
            project_id: project.id,
            machine_id: m.id,
            host,
            listen_port: ProjectMachine.FIRST_PORT + host,
            public_key: Buffer.from(String(host).padEnd(32, 'm')).toString('base64'),
            state: 'up',
        }).save();
    }

    return {
        workspace,
        owner: (await workspace.related<User>('owner'))!,
        web,
        b,
        c,
        live,
        url: workspace.url(`/machines/${web.id}/apps/shop/scaling`),
    };
}

async function seedSamples(machine: Machine, keys: string[], at: number, cpu: number, memMb: number, minutes = 11): Promise<void> {
    const rows: Bag[] = [];
    for (let ago = minutes * 60; ago >= 0; ago -= 30) {
        for (const key of keys) {
            rows.push({ machine_id: machine.id, service: key, ts: at - ago, cpu, mem_used: memMb * 1048576 });
        }
    }
    await ServiceSample.query().insert(rows);
}

const liveJob = (env: Roadmap): Bag => (env.live.command as Bag).job as Bag;

async function nextRelease(env: Roadmap): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: env.web.id, user_id: env.workspace.owner_id,
        kind: 'deploy', service: 'shop', state: 'succeeded', log: [],
        result: { replicas: 2, port: 21010, commit: B },
        finished_at: now(),
        command: { job: { ...liveJob(env), commit: B } },
    });
}

test('coordinated multi-node rollout stages all nodes before switching traffic together, and aborts safely on failure', async () => {
    const env = await roadmapSetup();
    const { web, b, c } = env;

    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'manual', replicas: 4, nodes: [b.id, c.id], coordinated_rollout: true },
    } } }).save();

    const rowB = await AppRemote.query().create({
        machine_id: web.id, service: 'shop', node_machine_id: b.id,
        release_id: env.live.id, replicas: 1, target: 1, ports: [21001], state: 'serving',
    });
    const rowC = await AppRemote.query().create({
        machine_id: web.id, service: 'shop', node_machine_id: c.id,
        release_id: env.live.id, replicas: 1, target: 1, ports: [21002], state: 'serving',
    });

    // New release deploys on entry machine -> triggers roll() across b and c.
    const next = await nextRelease(env);
    await nodes().jobFinished(next);
    await rowB.refresh();
    await rowC.refresh();
    expect(rowB.state).toBe('rolling');
    expect(rowC.state).toBe('rolling');

    // Node B finishes deploy + expose while Node C is still rolling -> Node B waits in roll_staged (no upstreams pushed yet!).
    const jobB = await DaemonJob.query().findOrFail(rowB.job_id);
    await jobB.forceFill({ state: 'succeeded', result: { port: 22001, copies: [], commit: B } }).save();
    await nodes().jobFinished(jobB);
    await rowB.refresh();
    expect(rowB.state).toBe('roll_exposing');

    const netB = await DaemonJob.query().findOrFail(rowB.job_id);
    await netB.forceFill({ state: 'succeeded' }).save();
    await nodes().networkFinished(netB, env.owner);
    await rowB.refresh();
    expect(rowB.state).toBe('roll_staged');
    expect(rowB.ports).toEqual([21001]);
    expect(rowB.pending_ports).toEqual([22001]);
    expect(await DaemonJob.query().where('machine_id', web.id).where('kind', 'upstreams').count()).toBe(0);

    // Node C finishes deploy + expose -> BOTH switch together in one atomic upstreams job!
    const jobC = await DaemonJob.query().findOrFail(rowC.job_id);
    await jobC.forceFill({ state: 'succeeded', result: { port: 22002, copies: [], commit: B } }).save();
    await nodes().jobFinished(jobC);
    await rowC.refresh();
    const netC = await DaemonJob.query().findOrFail(rowC.job_id);
    await netC.forceFill({ state: 'succeeded' }).save();
    await nodes().networkFinished(netC, env.owner);

    await rowB.refresh();
    await rowC.refresh();
    expect(rowB.state).toBe('swapping');
    expect(rowC.state).toBe('swapping');
    expect(rowB.ports).toEqual([22001]);
    expect(rowC.ports).toEqual([22002]);
    expect(rowB.job_id).toBe(rowC.job_id);
    expect(await DaemonJob.query().where('machine_id', web.id).where('kind', 'upstreams').count()).toBe(1);
});

test('coordinated rollout aborts cleanly and keeps staged siblings on live release when one node fails', async () => {
    const env = await roadmapSetup();
    const { web, b, c } = env;

    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'manual', replicas: 4, nodes: [b.id, c.id], coordinated_rollout: true },
    } } }).save();

    const releaseId = crypto.randomUUID();
    const rowB = await AppRemote.query().create({
        machine_id: web.id, service: 'shop', node_machine_id: b.id,
        release_id: releaseId, replicas: 1, target: 1, ports: [21001], pending_ports: [22001], state: 'roll_staged',
    });
    const jobC = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: c.id, user_id: env.workspace.owner_id,
        kind: 'deploy', service: 'shop', state: 'failed', error: { message: 'Health check timed out' }, log: [],
    });
    const rowC = await AppRemote.query().create({
        machine_id: web.id, service: 'shop', node_machine_id: c.id,
        release_id: releaseId, replicas: 1, target: 1, ports: [21002], job_id: jobC.id, state: 'rolling',
    });

    await nodes().jobFinished(jobC);
    await rowB.refresh();
    await rowC.refresh();

    const retireJob = await DaemonJob.query().where('machine_id', b.id).where('kind', 'retire').first();
    expect(rowC.state).toBe('evicting');
    expect(rowB.state).toBe('serving');
    expect(rowB.release_id).toBeNull();
    expect(rowB.ports).toEqual([21001]);
    expect(rowB.pending_ports).toBeNull();
    expect(retireJob).not.toBeNull();
    expect(((retireJob!.command as Bag).job as Bag).rollback ?? false).toBe(true);
});

test('autoscaler scales up on memory %, RPS/copy, or p95 latency and only scales down when all enabled triggers are cool', async () => {
    const env = await roadmapSetup();
    const { web } = env;
    const at = now().getTimestamp();

    // 1. Memory trigger fires even when CPU is low (10% CPU, 90% memory vs 75% target).
    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, memory_target: 75, max_step: 2 },
    } } }).save();
    await seedSamples(web, ['docker:shop-1', 'docker:shop-2'], at, 5.0, 460);

    let decision = (await Autoscaler.make().decide(web, 'shop', at))!;
    expect(decision.action).toBe('up');
    expect(decision.to).toBe(3);
    expect(decision.reason.english()).toContain('Memory averaged');

    // 2. RPS trigger fires when traffic exceeds rps_target (1200 req/min / 60 / 2 copies = 10 RPS/copy vs 6 target).
    await ServiceSample.query().delete();
    await seedSamples(web, ['docker:shop-1', 'docker:shop-2'], at, 5.0, 120);
    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, rps_target: 6 },
    } } }).save();
    await TrafficRollup.query().create({
        machine_id: web.id, site: TrafficRollup.siteOf('shop'),
        bucket: Math.floor((at - 60) / 60) * 60, seconds: 60, requests: 1200, p95_ms: 45.0,
    });

    decision = (await Autoscaler.make().decide(web, 'shop', at))!;
    expect(decision.action).toBe('up');
    expect(decision.reason.english()).toContain('Traffic averaged');

    // 3. p95 latency trigger fires when p95 > target.
    await TrafficRollup.query().delete();
    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, p95_target_ms: 200 },
    } } }).save();
    await TrafficRollup.query().create({
        machine_id: web.id, site: TrafficRollup.siteOf('shop'),
        bucket: Math.floor((at - 60) / 60) * 60, seconds: 60, requests: 120, p95_ms: 350.0,
    });

    decision = (await Autoscaler.make().decide(web, 'shop', at))!;
    expect(decision.action).toBe('up');
    expect(decision.reason.english()).toContain('p95 response time');

    // 4. Scale-down holds when CPU is cool (5%) but memory is still warm (70% * 2/1 = 140% > 75% * 0.9).
    await ServiceSample.query().delete();
    await TrafficRollup.query().delete();
    await seedSamples(web, ['docker:shop-1', 'docker:shop-2'], at, 5.0, 358);
    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, memory_target: 75 },
    } } }).save();

    decision = (await Autoscaler.make().decide(web, 'shop', at))!;
    expect(decision.action).toBe('hold');
});

test('read-only volumes allow scaling automatically, while read-write volumes require explicit shared storage confirmation', async () => {
    // Read-only volume -> allowed out of the box.
    const ro = await roadmapSetup({ volumes: [{ name: 'config', path: '/etc/app', read_only: true }] });
    (await actingAs(ro.owner).putJson(ro.url, { mode: 'manual', replicas: 3 })).assertOk().assertJsonPath('setting.replicas', 3);

    // Read-write volume -> refused until shared_storage is explicitly confirmed.
    const rw = await roadmapSetup({ volumes: [{ name: 'uploads', path: '/data' }] });
    (await actingAs(rw.owner).putJson(rw.url, { mode: 'manual', replicas: 3 })).assertUnprocessable();

    (await actingAs(rw.owner).putJson(rw.url, { mode: 'manual', replicas: 3, shared_storage: true }))
        .assertOk().assertJsonPath('setting.sharedStorage', true);

    const scaleJob = await DaemonJob.query().where('machine_id', rw.web.id).where('kind', 'scale').latest().first();
    expect(((scaleJob!.command as Bag).job as Bag).shared_storage ?? null).toBe(true);
});

test('Compose apps allow scaling a chosen stateless service while refusing database services', async () => {
    const env = await roadmapSetup({ compose_file: 'compose.yaml' });

    // Without compose_service -> refused with guidance.
    (await actingAs(env.owner).putJson(env.url, { mode: 'manual', replicas: 3 })).assertUnprocessable();

    // Database service name -> refused.
    (await actingAs(env.owner).putJson(env.url, { mode: 'manual', replicas: 3, compose_service: 'postgres' })).assertUnprocessable();

    // Stateless web/API service -> allowed and passed through to the scale job.
    (await actingAs(env.owner).putJson(env.url, { mode: 'manual', replicas: 3, compose_service: 'web' }))
        .assertOk().assertJsonPath('setting.composeService', 'web');

    const scaleJob = await DaemonJob.query().where('machine_id', env.web.id).where('kind', 'scale').latest().first();
    expect(((scaleJob!.command as Bag).job as Bag).compose_service ?? null).toBe('web');
});

test('autoscaler at 1 copy with memory and RPS targets never throws DivisionByZeroError', async () => {
    const env = await roadmapSetup();
    const { web } = env;
    const at = now().getTimestamp();

    // Only 1 copy running on entry machine, min=1, with memory + RPS + p95 targets enabled.
    await env.live.forceFill({ result: { replicas: 1, port: 21000, commit: A } }).save();
    await web.forceFill({
        inventory: {
            complete: true,
            services: [{ key: 'docker:shop-1', name: `serveros-shop-${'a'.repeat(12)}`, kind: 'container', status: 'running' }],
        },
        app_settings: { shop: {
            limits: { cpus: 1.0, memory_mb: 512 },
            scaling: { mode: 'auto', min: 1, max: 4, cpu_target: 70, memory_target: 75, rps_target: 50, p95_target_ms: 200 },
        } },
    }).save();

    await seedSamples(web, ['docker:shop-1'], at, 10.0, 120);
    await TrafficRollup.query().create({
        machine_id: web.id, site: TrafficRollup.siteOf('shop'),
        bucket: Math.floor((at - 60) / 60) * 60, seconds: 60, requests: 300, p95_ms: 40.0,
    });

    const decision = await Autoscaler.make().decide(web, 'shop', at);
    expect(decision).not.toBeNull();
    expect(decision!.action).toBe('hold');
    expect(decision!.from).toBe(1);
});

test('a Compose app’s copies are its scaled service’s containers, named by Compose', async () => {
    const env = await roadmapSetup({ compose_file: 'compose.yaml' });
    const { web } = env;
    await web.forceFill({
        inventory: { complete: true, services: [
            { key: 'docker:web-1', name: 'serveros-shop-web-1', status: 'running' },
            { key: 'docker:web-2', name: 'serveros-shop-web-2', status: 'running' },
            { key: 'docker:web-3', name: '/x1', compose_service: 'web', compose_project: 'shop', status: 'running' },
            { key: 'docker:db-1', name: 'serveros-shop-postgres-1', status: 'running' },
            { key: 'docker:other', name: 'serveros-blog-web-1', status: 'running' },
            { key: 'docker:web-4', name: 'serveros-shop-web-4', status: 'exited' },
        ] },
        app_settings: { shop: { scaling: { mode: 'auto', min: 1, max: 4, cpu_target: 70, compose_service: 'web' } } },
    }).save();

    expect(await AppScaling.containers(web, 'shop')).toEqual(['docker:web-1', 'docker:web-2', 'docker:web-3']);
});

test('traffic counts requests the machines with copies serve directly behind Cloudflare, cloud or external load balancers', async () => {
    const env = await roadmapSetup();
    const { web } = env;
    const at = now().getTimestamp();
    await AppRemote.query().create({ machine_id: web.id, service: 'shop', node_machine_id: env.b.id, replicas: 2, target: 2, ports: [21001, 21002], state: 'serving' });
    for (const m of [web, env.b]) {
        await TrafficRollup.query().create({ machine_id: m.id, site: TrafficRollup.siteOf('shop'), bucket: Math.floor((at - 60) / 60) * 60, seconds: 60, requests: 1200, p95_ms: 40.0 });
    }

    // Behind the entry's own proxy only its requests count: the worker's proxy serves none.
    expect((await Autoscaler.traffic(web, 'shop', 4, at)).rps).toBe(5.0);

    await web.forceFill({ app_settings: { shop: { scaling: { mode: 'auto', min: 1, max: 6, cpu_target: 70, lb: { driver: 'external' } } } } }).save();
    expect((await Autoscaler.traffic(web, 'shop', 4, at)).rps).toBe(10.0);
});

test('a scaling save keeps load balancer settings saved after it read the machine', async () => {
    const env = await roadmapSetup();
    const stale = await fresh(env.web);

    // A load balancer save commits in between.
    await AppScaling.changeSettings(await fresh(env.web), 'shop', (settings) => {
        settings.scaling = { ...((settings.scaling as Bag | undefined) ?? {}), lb: { driver: 'external' } };

        return settings;
    });

    await save(stale, 'shop', { mode: 'manual', replicas: await AppScaling.total(stale, 'shop') }, env.owner);

    const settings = ((await fresh(env.web)).app_settings as Bag).shop as Bag;
    expect(settings.scaling.lb?.driver ?? null).toBe('external');
    expect(settings.scaling.mode).toBe('manual');
    expect(settings.limits).toEqual({ cpus: 1, memory_mb: 512 });
});

test('turning scaling off keeps the load balancer and cloud worker settings when the scale job is refused', async () => {
    const env = await roadmapSetup();
    const lb = { driver: 'external', config: { address: 'lb.example.com' } };
    const elastic = { enabled: true, integration_id: 7, max: 3 };
    await AppScaling.changeSettings(await fresh(env.web), 'shop', (settings) => {
        settings.scaling = { mode: 'manual', replicas: 2, user_id: 1, lb, elastic };

        return settings;
    });
    const row = await AppLoadBalancer.query().create({
        machine_id: env.web.id, workspace_id: env.workspace.id, service: 'shop',
        driver: 'external', state: 'active',
    });
    // $this->partialMock(DaemonJobQueue::class): queue() throws, the rest is the real queue.
    class Offline extends DaemonJobQueue {
        override async queue(): Promise<DaemonJob> {
            throw new RuntimeException('The machine is offline.');
        }
    }
    app.instance(DaemonJobQueue.phpClass, new Offline());

    await expect(save(await fresh(env.web), 'shop', { mode: 'off' }, env.owner)).rejects.toBeInstanceOf(ValidationException);

    const scaling = (((await fresh(env.web)).app_settings as Bag).shop as Bag).scaling ?? {};
    expect(scaling.mode ?? null).toBe('manual');
    expect(scaling.lb ?? null).toEqual(lb);
    expect(scaling.elastic ?? null).toEqual(elastic);
    expect(await AppLoadBalancer.query().find(row.id)).not.toBeNull();
});

test('review 203-4: read-only volumes, shared storage and coordinated rollouts wait for a daemon release that has them', async () => {
    const gatesOff = (): void => config({
        'daemon.read_only_volumes_since': null,
        'daemon.shared_storage_since': null,
        'daemon.coordinated_rollout_since': null,
    });

    // A read-only volume counts as read-write: an older daemon mounts it so.
    const ro = await roadmapSetup({ volumes: [{ name: 'config', path: '/etc/app', read_only: true }] });
    gatesOff();
    (await actingAs(ro.owner).putJson(ro.url, { mode: 'manual', replicas: 3 })).assertUnprocessable();

    // Shared storage and coordinated rollouts can't be turned on.
    const rw = await roadmapSetup({ volumes: [{ name: 'uploads', path: '/data' }] });
    gatesOff();
    (await actingAs(rw.owner).putJson(rw.url, { mode: 'manual', replicas: 3, shared_storage: true }))
        .assertUnprocessable().assertJsonPath('errors.shared_storage.0', 'Copies on shared storage aren’t available yet: no ServerOS daemon release has them.');
    const plain = await roadmapSetup();
    gatesOff();
    (await actingAs(plain.owner).putJson(plain.url, { mode: 'manual', replicas: 2, coordinated_rollout: true }))
        .assertUnprocessable().assertJsonPath('errors.coordinated_rollout.0', 'Staging a release on every machine first isn’t available yet: no ServerOS daemon release has it.');
    // A release has it, but not this machine's: then updating helps.
    config({ 'daemon.coordinated_rollout_since': '0.1.1-pre.99' });
    (await actingAs(plain.owner).putJson(plain.url, { mode: 'manual', replicas: 2, coordinated_rollout: true }))
        .assertUnprocessable().assertJsonPath('errors.coordinated_rollout.0', (m: string) => m.includes('serverosd update'));
    config({ 'daemon.coordinated_rollout_since': null });

    // No job carries one of them to a daemon without it.
    const web = await fresh(plain.web);
    const owner = plain.owner;
    const queue = DaemonJobQueue.make();
    const refused: Record<string, Bag> = {
        deploy: { ...liveJob(plain), volumes: [{ name: 'config', path: '/etc/app', read_only: true }] },
        scale: { type: 'scale', service: 'shop', replicas: 2, shared_storage: true },
        retire: { type: 'retire', service: 'shop', rollback: true },
    };
    for (const [kind, job] of Object.entries(refused)) {
        await expect(queue.queue(web, owner, kind, job, 'shop')).rejects.toThrow(RuntimeException);
        await expect(queue.queue(web, owner, kind, job, 'shop')).rejects.toThrow('available yet');
    }
    expect(await DaemonJob.query().where('machine_id', web.id).whereIn('kind', ['scale', 'retire']).exists()).toBe(false);

    // Once a release has them, the same jobs go.
    config({ 'daemon.shared_storage_since': '0.1.1-pre.56', 'daemon.coordinated_rollout_since': '0.1.1-pre.56' });
    expect((await queue.queue(web, owner, 'retire', refused.retire, 'shop')).kind).toBe('retire');
});

test('a coordinated rollout moves one machine at a time while a machine\'s daemon can\'t take a staged release back', async () => {
    const env = await roadmapSetup();
    config({ 'daemon.coordinated_rollout_since': '0.1.1-pre.99' });
    const { web } = env;
    await web.forceFill({ app_settings: { shop: {
        limits: { cpus: 1.0, memory_mb: 512 },
        scaling: { mode: 'manual', replicas: 4, nodes: [env.b.id, env.c.id], coordinated_rollout: true },
    } } }).save();
    for (const [i, node] of [env.b, env.c].entries()) {
        await AppRemote.query().create({
            machine_id: web.id, service: 'shop', node_machine_id: node.id,
            release_id: env.live.id, replicas: 1, target: 1, ports: [21001 + i], state: 'serving',
        });
    }
    const next = await nextRelease(env);
    await nodes().jobFinished(next);
    const rowB = await AppRemote.query().where('node_machine_id', env.b.id).firstOrFail();
    const jobB = await DaemonJob.query().findOrFail(rowB.job_id);
    await jobB.forceFill({ state: 'succeeded', result: { port: 22001, copies: [], commit: B } }).save();
    await nodes().jobFinished(jobB);
    const netB = await DaemonJob.query().findOrFail((await rowB.fresh())!.job_id);
    await netB.forceFill({ state: 'succeeded' }).save();
    await nodes().networkFinished(netB, env.owner);

    // Not staged to wait for c: b moves over on its own.
    expect((await rowB.fresh())!.state).toBe('swapping');
});
