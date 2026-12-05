/** tests/Feature/AppNodesTest.php */
import crypto from 'node:crypto';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { db, transaction } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { FinishAppCopiesStep } from '@/server/jobs/FinishAppCopiesStep';
import { Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { AppRemote } from '@/server/models/AppRemote';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, pestTest, travel, withHeaders, matchArray } from '@tests/harness';
import { withQueryLog } from '@tests/Support/logs/queryLog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const NODES_COMMIT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NODES_NEXT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SERVICE_TOOLS = 'App\\Mcp\\Tools\\ServiceTools';

interface Nodes {
    workspace: Workspace;
    owner: User;
    web: Machine;
    b: Machine;
    c: Machine;
    project: Project;
    live: DaemonJob;
    url: string;
}

const key32 = (n: number): string => Buffer.alloc(32, n).toString('base64');
const only = (row: Bag | null, keys: string[]): Bag => Object.fromEntries(keys.map((key) => [key, row?.[key]]));
const fresh = async (machine: Machine): Promise<Machine> => (await machine.fresh())!;
const nodes = (): AppNodes => AppNodes.make();
const autoscaler = (): Autoscaler => Autoscaler.make();
const ownerOfMachine = async (machine: Machine): Promise<number> => (await machine.related<Workspace>('workspace'))!.owner_id as number;
const latestReason = async (): Promise<string> => (await AppScalingEvent.query().latest('id').first())!.reason as string;

async function nodesSetup(version = '0.1.1-pre.55'): Promise<Nodes> {
    config({
        'daemon.commands_enabled': true, 'daemon.scaling_since': '0.1.1-pre.54', 'daemon.multi_server_since': '0.1.1-pre.55',
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = async (name: string, memoryGb: number, usedMb: number): Promise<Machine> => {
        const m = await MachineFactory.new().for(workspace).create({ name, ip_address: `203.0.113.${crypto.randomInt(2, 251)}` });
        await m.forceFill({
            uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, proxy: 'caddy',
            facts: { cpu_cores: 4, memory_bytes: memoryGb * 1024 ** 3 }, memory_used_mb: usedMb,
        }).save();

        return m;
    };
    // web has little room left; b has the most, c some.
    const web = await machine('web-1', 4, 3000);
    const b = await machine('worker-b', 16, 1000);
    const c = await machine('worker-c', 8, 1000);

    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], result: { replicas: 1, port: 21000, commit: NODES_COMMIT }, finished_at: now().subHours(1),
        command: { job: {
            type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: NODES_COMMIT, port: 3000,
            env: { APP_KEY: 'base64:secret' }, domains: ['shop.example.com'], health: { path: '/up', expected_status: 200 },
            release_command: 'php artisan migrate --force', post_deploy_command: 'php artisan queue:restart',
            limits: { cpu_millis: 1000, memory_mb: 512 },
        } },
    });
    await live.forceFill({ created_at: now().subHours(1) }).save();
    const settings = structuredClone(web.app_settings ?? {}) as Bag;
    settings.shop = { limits: { cpus: 1.0, memory_mb: 512 } };
    await web.forceFill({ app_settings: settings }).save();

    const project = new Project().forceFill({ name: 'Shop', workspace_id: workspace.id });
    await project.save();
    await new ProjectNode().forceFill({ machine_id: web.id, name: 'shop', kind: 'app', project_id: project.id }).save();
    for (const [m, host] of [[web, 2], [b, 3], [c, 4]] as const) {
        await new ProjectMachine().forceFill({
            project_id: project.id, machine_id: m.id, host, listen_port: 51820, state: 'up', public_key: key32(host),
        }).save();
    }

    return {
        workspace, owner: (await workspace.related<User>('owner'))!, web, b, c, project, live,
        url: `${workspace.url()}/machines/${web.id}/apps/shop/scaling`,
    };
}

interface NodeCommand {
    machine: string;
    job: Bag;
}

function nodeCommands(type: string | null = null): NodeCommand[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => ({ machine: request.url().split('/')[4] ?? '', job: JSON.parse(request.body()).command.job as Bag }))
        .filter((command) => type === null || command.job.type === type);
}

const last = <T>(list: T[], filter: (item: T) => boolean = () => true): T | undefined => list.filter(filter).at(-1);
const exposedOn = (node: Machine): unknown => last(nodeCommands('network'), (c) => c.machine === node.uid)?.job.expose;

/** Finishes the newest job of `kind` on a machine, as its daemon would answer, and runs the panel's follow-ups. */
async function finishNodeJob(machine: Machine, kind: string, result: Bag = {}, state = 'succeeded', error: Bag | null = null): Promise<DaemonJob> {
    let job = await DaemonJob.query().where('machine_id', machine.id).where('kind', kind).whereIn('state', ['queued', 'running']).latest().first();
    expect(job, `no ${kind} job on ${machine.name}`).not.toBeNull();
    await job!.forceFill({ state, result, error, finished_at: now() }).save();
    job = (await job!.fresh())!;
    if (kind === 'network') {
        await app.make<ProjectNetwork>('App\\Support\\Projects\\ProjectNetwork', () => new ProjectNetwork()).jobFinished(job);
    } else {
        await nodes().jobFinished(job);
    }

    return job;
}

const remoteRow = (node: Machine): Promise<AppRemote | null> => AppRemote.query().where('node_machine_id', node.id).first();

async function servingRow(web: Machine, node: Machine, live: DaemonJob, ports: number[] = [23001]): Promise<AppRemote> {
    return AppRemote.query().forceCreate({
        machine_id: web.id, service: 'shop', node_machine_id: node.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: ports.length, target: ports.length, ports, state: 'serving',
    });
}

/** The app's live release on its machine, as the machine lists it. */
async function liveContainer(web: Machine): Promise<void> {
    await web.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
        { key: 'docker:web000000001', name: `serveros-shop-${NODES_COMMIT.slice(0, 12)}`, kind: 'app', manager: 'docker', status: 'running', ports: [], origin: 'created', details: { managed: 'true' } },
    ] } }).save();
}

async function scaleShop(web: Machine, scaling: Bag): Promise<void> {
    const settings = structuredClone(web.app_settings ?? {}) as Bag;
    settings.shop = { ...settings.shop, scaling };
    await web.forceFill({ app_settings: settings }).save();
}

const firstShopJob = async (web: Machine | null = null): Promise<Bag> => {
    const query = DaemonJob.query().where('service', 'shop');
    if (web !== null) query.where('machine_id', web.id);

    return ((await query.oldest().first())!.command as Bag).job as Bag;
};

/** The app's machine deploys the next version, with `spec` changed. */
async function deployNext(web: Machine, spec: Bag = {}): Promise<DaemonJob> {
    const deploy = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: await ownerOfMachine(web), kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], result: { replicas: 1, port: 21100, commit: NODES_NEXT }, finished_at: now(),
        command: { job: { ...(await firstShopJob(web)), commit: NODES_NEXT, ...spec } },
    });
    await nodes().jobFinished(deploy);

    return deploy;
}

function stoppedOn(node: Machine): boolean {
    return nodeCommands('scale').some((c) => c.machine === node.uid && c.job.replicas === 0 && (c.job.elsewhere ?? false) === true);
}

function lastUpstreams(): string[] {
    return (last(nodeCommands('upstreams'))?.job.remote as string[] | undefined) ?? [];
}

const scaleJob = (replicas: number): Bag => ({ type: 'scale', service: 'shop', replicas, drain_secs: AppScaling.DRAIN_SECS, elsewhere: true });

/** web's copy at `cpu` over the last two minutes, every 15 seconds. */
function cpuSamples(web: Machine, cpu: number): Bag[] {
    const samples: Bag[] = [];
    for (let ago = 0; ago <= 120; ago += 15) {
        samples.push({ machine_id: web.id, service: 'docker:web000000001', ts: now().getTimestamp() - ago, cpu });
    }

    return samples;
}

test('copies go to the machine with the most room, and are added to the proxy only once that machine offers them', async () => {
    const { owner, web, b, project, url } = await nodesSetup();

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [b.id] })).assertOk();

    // web has no room (4 GB, 3 GB used): both new copies go to b.
    const deploy = nodeCommands('deploy');
    expect(deploy).toHaveLength(1);
    expect(deploy[0].machine).toBe(b.uid);
    const spec = deploy[0].job;
    expect(spec).toMatchObject({ service: 'shop', commit: NODES_COMMIT, elsewhere: true, keep_previous: false, replicas: 2, snapshot_before: false });
    for (const key of ['domains', 'release_command', 'post_deploy_command', 'https']) expect(spec).not.toHaveProperty(key);
    expect(spec.env).toEqual({ APP_KEY: 'base64:secret' });
    expect(spec.limits).toEqual({ cpu_millis: 1000, memory_mb: 512 });
    expect((await remoteRow(b))!.state).toBe('starting');
    expect(nodeCommands('upstreams')).toEqual([]);
    expect(await latestReason()).toBe('Set to 3 copies. 2 on worker-b.');

    // b answers with its ports: it offers them on the project network.
    await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [{ container: 'serveros-shop-aaaaaaaaaaaa-c2', port: 23002 }], replicas: 2 });
    expect(only(await remoteRow(b), ['state', 'pending_ports', 'replicas'])).toEqual({ state: 'exposing', pending_ports: [23001, 23002], replicas: 2 });
    expect(exposedOn(b)).toEqual([{ port: 23001, target: '127.0.0.1:23001' }, { port: 23002, target: '127.0.0.1:23002' }]);
    expect(nodeCommands('upstreams')).toEqual([]);

    // Offered: web's proxy sends to them, and they serve once it says so.
    await finishNodeJob(b, 'network', { public_key: key32(3) });
    const prefix = project.prefix();
    expect((await remoteRow(b))!.state).toBe('adding');
    expect(await AppScaling.changing(await fresh(web), 'shop')).toBe(true);
    expect(nodeCommands('upstreams')).toHaveLength(1);
    expect(nodeCommands('upstreams')[0]).toEqual({ machine: web.uid, job: { type: 'upstreams', service: 'shop', remote: [`${prefix}.3:23001`, `${prefix}.3:23002`] } });
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(b))!.state).toBe('serving');
    expect(await AppScaling.total(await fresh(web), 'shop')).toBe(3);
});

test('copies the proxy never took are not counted as serving: they’re taken out again, then stopped', async () => {
    const { owner, web, b } = await nodesSetup();

    await nodes().setTarget(web, 'shop', b, 1, owner);
    await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [], replicas: 1 });
    await finishNodeJob(b, 'network', { public_key: key32(3) });
    await finishNodeJob(web, 'upstreams', {}, 'failed', { message: 'caddy reload failed' });

    // It may have half applied: a list without them goes, and they stop once it's taken.
    expect(only(await remoteRow(b), ['state', 'replicas', 'error'])).toEqual({ state: 'evicting', replicas: 0, error: 'caddy reload failed' });
    expect(last(nodeCommands('upstreams'))!.job.remote).toEqual([]);
    expect(nodeCommands('scale').filter((c) => c.job.replicas === 0)).toEqual([]);
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(b))!.state).toBe('failed');
    expect(last(nodeCommands('scale'))).toMatchObject({ machine: b.uid });
    expect(await AppScaling.total(await fresh(web), 'shop')).toBe(1);
});

test('fewer copies on a machine are taken out of the proxy before they stop, and 0 removes the machine', async () => {
    const { owner, web, b, project, live } = await nodesSetup();
    const prefix = project.prefix();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 2, target: 2, ports: [23001, 23002], state: 'serving' });

    await nodes().setTarget(web, 'shop', b, 1, owner);
    expect((await remoteRow(b))!.state).toBe('draining');
    expect(nodeCommands('upstreams')[0].job.remote).toEqual([`${prefix}.3:23001`]);
    expect(nodeCommands('scale')).toEqual([]);
    await finishNodeJob(web, 'upstreams');
    expect(nodeCommands('scale')[0]).toEqual({ machine: b.uid, job: scaleJob(1) });
    await finishNodeJob(b, 'scale', { port: 23001, copies: [], replicas: 1 });
    expect(only(await remoteRow(b), ['state', 'ports', 'replicas'])).toEqual({ state: 'serving', ports: [23001], replicas: 1 });

    await nodes().setTarget(web, 'shop', b, 0, owner);
    expect((await remoteRow(b))!.state).toBe('removing');
    expect(last(nodeCommands('upstreams'))!.job.remote).toEqual([]);
    await finishNodeJob(web, 'upstreams');
    expect(last(nodeCommands('scale'))!.job.replicas).toBe(0);
    await finishNodeJob(b, 'scale', { replicas: 0 });
    expect(await remoteRow(b)).toBeNull();
    expect(exposedOn(b)).toEqual([]);
});

test('a new version on the app’s machine is followed on the others without a gap: start beside, offer, swap, retire', async () => {
    const { workspace, web, b, project, live } = await nodesSetup();
    const prefix = project.prefix();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 1, target: 1, ports: [23001], state: 'serving' });

    // web deploys the next version.
    const deploy = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], result: { replicas: 1, port: 21100, commit: NODES_NEXT }, finished_at: now(),
        command: { job: { ...(await firstShopJob()), commit: NODES_NEXT } },
    });
    await nodes().jobFinished(deploy);

    const roll = last(nodeCommands('deploy'))!.job;
    expect(roll).toMatchObject({ commit: NODES_NEXT, keep_previous: true, replicas: 1, elsewhere: true });
    expect((await remoteRow(b))!.state).toBe('rolling');

    await finishNodeJob(b, 'deploy', { commit: NODES_NEXT, port: 23500, copies: [], replicas: 1 });
    expect((await remoteRow(b))!.state).toBe('roll_exposing');
    // Both versions offered until the swap.
    expect(exposedOn(b)).toEqual([{ port: 23001, target: '127.0.0.1:23001' }, { port: 23500, target: '127.0.0.1:23500' }]);
    await finishNodeJob(b, 'network', { public_key: key32(3) });
    expect(only(await remoteRow(b), ['state', 'ports', 'old_ports'])).toEqual({ state: 'swapping', ports: [23500], old_ports: [23001] });
    expect(last(nodeCommands('upstreams'))!.job.remote).toEqual([`${prefix}.3:23500`]);

    await finishNodeJob(web, 'upstreams');
    expect(last(nodeCommands('retire'))).toEqual({ machine: b.uid, job: { type: 'retire', service: 'shop' } });
    await finishNodeJob(b, 'retire', { stopped: ['serveros-shop-aaaaaaaaaaaa'], removed: [] });
    expect(only(await remoteRow(b), ['state', 'commit', 'old_ports'])).toEqual({ state: 'serving', commit: NODES_NEXT, old_ports: null });
    expect(exposedOn(b)).toEqual([{ port: 23500, target: '127.0.0.1:23500' }]);
});

test('a machine that fails a step, or stops reporting, is taken out of the proxy and the log says why', async () => {
    const { workspace, owner, web, b, c, project, live } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id, c.id] });
    const prefix = project.prefix();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 1, target: 1, ports: [23001], state: 'serving' });
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: c.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 1, target: 1, ports: [24001], state: 'serving' });

    // A scale up on c fails: its copy there stops being sent requests.
    await nodes().setTarget(web, 'shop', c, 2, owner);
    await finishNodeJob(c, 'scale', {}, 'failed', { phase: 'memory', message: 'none fit' });
    // Out of the proxy first; stopped only once that's done.
    expect(only(await remoteRow(c), ['state', 'ports', 'error'])).toEqual({ state: 'evicting', ports: [], error: 'none fit' });
    expect(last(nodeCommands('upstreams'))!.job.remote).toEqual([`${prefix}.3:23001`]);
    expect(await latestReason()).toBe('Copies on worker-c: none fit');
    expect(nodeCommands('scale').filter((cmd) => cmd.job.replicas === 0)).toEqual([]);
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(c))!.state).toBe('failed');
    expect(last(nodeCommands('scale'))).toEqual({ machine: c.uid, job: scaleJob(0) });

    // b goes quiet.
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    expect(await nodes().checkNodes()).toBe(1);
    expect((await remoteRow(b))!.state).toBe('lost');
    expect(last(nodeCommands('upstreams'))!.job.remote).toEqual([]);
    expect(await AppScaling.total(await fresh(web), 'shop')).toBe(1);
});

test('machines outside the app’s project, or with an old daemon, are refused, as is an app in no project', async () => {
    const { workspace, owner, b, url } = await nodesSetup();
    const other = await MachineFactory.new().for(workspace).create({ name: 'elsewhere' });

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [other.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'Pick machines of the app’s project whose private network is up.' });
    await b.forceFill({ daemon_version: '0.1.1-pre.54' }).save();
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [b.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'worker-b’s daemon is too old to run copies for another machine. It updates itself, or run “sudo serverosd update” on the server.' });

    await ProjectNode.query().delete();
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [b.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'Copies on other machines share a project’s private network. Add shop to a project first.' });
    expect(nodeCommands('deploy')).toEqual([]);
});

test('the autoscaler counts every machine’s copies, their CPU together, and spills over to the machine with room', async () => {
    const { workspace, web, b, c, live } = await nodesSetup();
    await scaleShop(web, { mode: 'auto', min: 1, max: 8, cpu_target: 60, user_id: workspace.owner_id, nodes: [b.id, c.id] });
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 1, target: 1, ports: [23001], state: 'serving' });

    // One copy on each of web and b, each at 120% of its CPU.
    const seed = async (machine: Machine, key: string, name: string, cpu: number) => {
        await machine.forceFill({ inventory: { services: [{ key, name, kind: 'app', status: 'running', details: [] }] },
            service_stats: { [key]: { cpu, memUsed: 200 * 1024 * 1024 } } }).save();
        const rows: Bag[] = [];
        for (let ago = 0; ago <= 600; ago += 15) rows.push({ machine_id: machine.id, service: key, ts: now().getTimestamp() - ago, cpu });
        await ServiceSample.query().insert(rows);
    };
    await seed(web, 'docker:web000000001', 'serveros-shop-aaaaaaaaaaaa', 30.0);
    const copy = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: b.id, kind: 'deploy', service: 'shop', state: 'succeeded', log: [],
        trigger: AppNodes.TRIGGER, result: { replicas: 1 }, finished_at: now().subHours(1), command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: NODES_COMMIT, elsewhere: true } },
    });
    await copy.forceFill({ created_at: now().subHours(1) }).save();
    await seed(b, 'docker:b00000000001', 'serveros-shop-aaaaaaaaaaaa', 30.0);

    const { result: decision, queries } = await withQueryLog(async () => (await autoscaler().decide(await fresh(web), 'shop'))!);
    // The copies elsewhere are read once, not for every question about them.
    // The port's builder wraps the wheres in parentheses: PHP's `where "machine_id" = ?` reads `where ("machine_id" = ?` here.
    const remotes = queries.filter((sql) => sql.includes('from "app_remotes" where ("machine_id" = ?')).length;
    expect(remotes).toBe(1);
    expect(decision.reason.english().startsWith('CPU averaged')).toBe(true);
    expect(decision).toMatchObject({ action: 'up', from: 2, to: 4 });
    expect(decision.metrics!.cpu).toEqual(120);

    // web has no room: b, with the most, gets both new copies.
    await autoscaler().run();
    expect(last(nodeCommands('scale'))).toEqual({ machine: b.uid, job: scaleJob(3) });
    expect((await latestReason()).endsWith('3 on worker-b.')).toBe(true);

    // While b changes, everything holds.
    expect((await autoscaler().decide(await fresh(web), 'shop'))!.reason.english()).toBe('Holding steady: the last change is still being made.');
});

test('copies started elsewhere that fail after their job succeeded count as a failed scale up', async () => {
    const { workspace, web, b } = await nodesSetup();
    await scaleShop(web, { mode: 'auto', min: 1, max: 8, cpu_target: 60, user_id: workspace.owner_id, nodes: [b.id] });
    await liveContainer(web);
    await web.forceFill({ service_stats: { 'docker:web000000001': { cpu: 30.0, memUsed: 200 * 1024 * 1024 } } }).save();
    const samples: Bag[] = [];
    for (let ago = 0; ago <= 600; ago += 15) samples.push({ machine_id: web.id, service: 'docker:web000000001', ts: now().getTimestamp() - ago, cpu: 30.0 });
    await ServiceSample.query().insert(samples);

    await autoscaler().run();
    expect(last(nodeCommands('deploy'))!.machine).toBe(b.uid);
    // b starts them, but can't offer them on the network.
    await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [], replicas: 1 });
    await finishNodeJob(b, 'network', {}, 'failed', { message: 'wg not found' });
    expect((await remoteRow(b))!.state).toBe('failed');

    travel(61).seconds();
    await web.forceFill({ last_seen_at: now() }).save();
    await ServiceSample.query().insert({ machine_id: web.id, service: 'docker:web000000001', ts: now().getTimestamp(), cpu: 30.0 });
    expect((await autoscaler().decide(await fresh(web), 'shop'))!.reason.english()
        .endsWith('Holding steady: the last scale-up failed, so it waits 2 minutes before trying again.')).toBe(true);
});

test('a copy that stopped on the app’s own machine is started again there, counting the copies elsewhere', async () => {
    const { workspace, web, b, live } = await nodesSetup();
    await scaleShop(web, { mode: 'auto', min: 1, max: 8, cpu_target: 60, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);
    // web ran two copies; it lists one now.
    const scaled = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: web.id, kind: 'scale', service: 'shop', state: 'succeeded', log: [],
        result: { replicas: 2 }, finished_at: now().subMinutes(10), command: { job: { type: 'scale', service: 'shop', replicas: 2 } } });
    await scaled.forceFill({ created_at: now().subMinutes(10) }).save();
    await liveContainer(web);
    await web.forceFill({ inventory_scanned_at: now() }).save();

    matchArray(await autoscaler().decide(await fresh(web), 'shop'), { action: 'up', from: 3, to: 4, metrics: { restart: true } });
    await autoscaler().run();
    expect(nodeCommands('scale').map((c) => [c.machine, c.job.replicas])).toEqual([[web.uid, 2]]);
});

test('the Scaling tab lists the project’s other machines and what runs on each', async () => {
    const { owner, web, b, url, live } = await nodesSetup();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 2, target: 2, ports: [23001, 23002], state: 'serving' });

    const response = (await actingAs(owner).getJson(url)).assertOk();
    expect(response.json('inProject')).toBe(true);
    expect(response.json('running')).toBe(3);
    expect(response.json('here')).toBe(1);
    expect(Object.fromEntries((response.json('nodes') as Bag[]).map((n) => [n.name, [n.copies, n.state, n.usable]]))).toEqual({
        'worker-b': [2, 'serving', true],
        'worker-c': [0, null, true],
    });
});

test('a step that can’t go on stops waiting: a failed network job, or a job that never answers', async () => {
    const { workspace, owner, web, b, c } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id, c.id] });

    await nodes().setTarget(web, 'shop', b, 1, owner);
    await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [], replicas: 1 });
    expect((await remoteRow(b))!.state).toBe('exposing');
    await finishNodeJob(b, 'network', {}, 'failed', { message: 'wg not found' });
    expect(only(await remoteRow(b), ['state', 'error'])).toEqual({ state: 'failed', error: 'wg not found' });
    // Whatever started there is stopped again.
    expect(last(nodeCommands('scale'))).toMatchObject({ machine: b.uid });
    expect(last(nodeCommands('scale'))!.job.replicas).toBe(0);
    expect(await AppScaling.changing(web, 'shop')).toBe(false);

    // c's deploy finishes without the panel hearing of it.
    await nodes().setTarget(web, 'shop', c, 1, owner);
    await DaemonJob.query().where('machine_id', c.id).where('kind', 'deploy').update({ state: 'succeeded', updated_at: now().subMinutes(5) });
    expect(await AppScaling.changing(web, 'shop')).toBe(true);
    await nodes().checkNodes();
    expect((await remoteRow(c))!.state).toBe('failed');
    expect(await AppScaling.changing(web, 'shop')).toBe(false);
});

test('more copies on a machine that runs an older version start beside it and swap, never stopping what’s sent requests', async () => {
    const { owner, web, b } = await nodesSetup();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: 'cccccccccccccccccccccccccccccccccccccccc',
        release_id: crypto.randomUUID(), replicas: 1, target: 1, ports: [23001], state: 'serving' });

    await nodes().setTarget(web, 'shop', b, 3, owner);
    expect(nodeCommands('scale')).toEqual([]);
    expect(last(nodeCommands('deploy'))!.job).toMatchObject({ keep_previous: true, replicas: 3, commit: NODES_COMMIT });
    expect((await remoteRow(b))!.state).toBe('rolling');
});

test('a machine running its own app of the same name, or an app machine with an old daemon, is refused', async () => {
    const { owner, web, b, url } = await nodesSetup();
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: b.id, kind: 'deploy', service: 'shop', state: 'succeeded', log: [],
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/other', commit: NODES_NEXT } },
    });
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [b.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'worker-b runs an app of its own called shop, which copies would replace.' });

    await web.forceFill({ daemon_version: '0.1.1-pre.54' }).save();
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [b.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'web-1’s daemon is too old to share shop’s requests with other machines. It updates itself, or run “sudo serverosd update” on the server.' });
    expect(nodeCommands('deploy')).toEqual([]);
});

test('stopping or removing the app stops its copies on other machines', async () => {
    const { owner, web, b, live } = await nodesSetup();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: b.id, commit: NODES_COMMIT, release_id: live.id,
        replicas: 2, target: 2, ports: [23001, 23002], state: 'serving' });

    await nodes().forget(web, 'shop', owner);
    expect(await AppRemote.query().count()).toBe(0);
    // Started again, the app sends to its own copies only.
    expect(last(nodeCommands('upstreams'))).toEqual({ machine: web.uid, job: { type: 'upstreams', service: 'shop', remote: [] } });
    expect(nodeCommands('scale')[0]).toEqual({ machine: b.uid, job: scaleJob(0) });
    expect(exposedOn(b)).toEqual([]);
});

test('a machine moved to another workspace takes no copies with it, and leaves none of its own behind', async () => {
    const { workspace, owner, web, b, c, project, live } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id, c.id] });
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);
    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    // A machine with copies moves: the app's proxy stops sending to them, then they stop.
    await MoveMachines.make().move([await fresh(b)], other, owner);
    expect((await remoteRow(b))!.state).toBe('removing');
    expect((await remoteRow(c))!.state).toBe('serving');
    expect(stoppedOn(b)).toBe(false);
    expect(lastUpstreams()).toEqual([`${project.prefix()}.4:24001`]);
    expect(((await fresh(web)).app_settings as Bag).shop.scaling.nodes).toEqual([c.id]);
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(b)).toBe(true);
    await finishNodeJob(b, 'scale', { replicas: 0 });
    expect(await remoteRow(b)).toBeNull();

    // The app's machine moves, and keeps serving: its copies on machines it leaves stop once its proxy stops sending to them, and what it picked is cleared.
    await MoveMachines.make().move([await fresh(web)], other, owner);
    expect((await remoteRow(c))!.state).toBe('removing');
    expect(stoppedOn(c)).toBe(false);
    expect(lastUpstreams()).toEqual([]);
    expect(((await fresh(web)).app_settings as Bag).shop.scaling).not.toHaveProperty('nodes');
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(c)).toBe(true);
    await finishNodeJob(c, 'scale', { replicas: 0 });
    expect(await AppRemote.query().count()).toBe(0);
});

test('copies on a machine that’s in another workspace now are never sent the next version', async () => {
    const { owner, web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await b.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();

    await deployNext(web);
    expect(nodeCommands('deploy').filter((c) => c.machine === b.uid)).toEqual([]);
    expect(await remoteRow(b)).toBeNull();
    expect(lastUpstreams()).toEqual([]);
    await expect(nodes().setTarget(web, 'shop', await fresh(b), 1, owner)).rejects.toThrow(RuntimeException);
    await expect(nodes().setTarget(web, 'shop', await fresh(b), 1, owner)).rejects.toThrow('worker-b is in another workspace.');
});

pestTest<[Bag, Bag[] | null]>('an app that stops being safe to copy has its copies taken away at its next deploy, not updated', {
    'a volume': [{ volumes: [{ name: 'data', path: '/data' }] }, null],
    'no domain': [{ domains: [] }, null],
    'a schedule': [{}, [{ id: 'nightly', command: 'php artisan report', cron: '0 3 * * *' }]],
}, async (spec, schedules) => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    if (schedules !== null) {
        const settings = structuredClone(web.app_settings) as Bag;
        settings.shop.schedules = schedules;
        await web.forceFill({ app_settings: settings }).save();
    }

    await deployNext(web, spec);
    expect(nodeCommands('deploy').filter((c) => c.machine === b.uid)).toEqual([]);
    expect((await remoteRow(b))!.state).toBe('removing');
    expect(lastUpstreams()).toEqual([]);
    expect((await latestReason()).startsWith('Copies on worker-b are stopped rather than updated. ')).toBe(true);
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(b)).toBe(true);
    await finishNodeJob(b, 'scale', { replicas: 0 });
    expect(await remoteRow(b)).toBeNull();
});

pestTest<[string]>('every way of stopping or removing the app stops its copies elsewhere and clears its proxy', [
    ['stopping it'], ['removing it'], ['stop_service'], ['remove_service'], ['removing its environment'], ['removing it from the project'], ['removing the project'], ['deleting its machine'],
], async (how) => {
    config({ 'mcp.groups': [SERVICE_TOOLS] });
    const { workspace, owner, web, b, project, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live);
    const base = workspace.url();
    const node = await ProjectNode.query().sole();
    const name = `serveros-shop-${NODES_COMMIT.slice(0, 12)}`;
    let stagingId = 0;
    if (how === 'removing its environment') {
        await project.production();
        const staging = await project.environments().create({ name: 'Staging', position: 1 });
        stagingId = staging.id as number;
        await node.forceFill({ environment_id: staging.id }).save();
    }

    switch (how) {
        case 'stopping it':
            (await actingAs(owner).postJson(`${base}/machines/${web.id}/services/app:shop/actions`, { action: 'stop' })).assertStatus(202);
            break;
        case 'removing it':
            (await actingAs(owner).postJson(`${base}/machines/${web.id}/services/app:shop/actions`, { action: 'remove', confirm: name })).assertStatus(202);
            break;
        case 'stop_service':
            expect((await mcpCall(workspace, await mcpKey(workspace), 'stop_service', { machine: 'web-1', service: 'docker:web000000001', confirm: name })).error).toBe(false);
            break;
        case 'remove_service':
            expect((await mcpCall(workspace, await mcpKey(workspace), 'remove_service', { machine: 'web-1', service: 'docker:web000000001', confirm: name })).error).toBe(false);
            break;
        case 'removing its environment':
            (await actingAs(owner).delete(`${base}/projects/${project.uid}/environments/${stagingId}`, { remove_services: false })).assertSessionHasNoErrors();
            break;
        case 'removing it from the project':
            (await actingAs(owner).delete(`${base}/projects/${project.uid}/nodes/${node.id}`)).assertSessionHasNoErrors();
            break;
        case 'removing the project':
            (await actingAs(owner).delete(`${base}/projects/${project.uid}`)).assertSessionHasNoErrors();
            break;
        case 'deleting its machine':
            (await actingAs(owner).delete(`${base}/machines/${web.id}`)).assertRedirect();
            break;
    }

    if (how !== 'deleting its machine') {
        expect(last(nodeCommands('upstreams'))).toEqual({ machine: web.uid, job: { type: 'upstreams', service: 'shop', remote: [] } });
    }
    // An app that leaves its project keeps serving: its copies stop once its proxy stops sending to them,
    // and it can't use the project's machines any more.
    if (['removing its environment', 'removing it from the project', 'removing the project'].includes(how)) {
        expect((await remoteRow(b))!.state).toBe('removing');
        expect(stoppedOn(b)).toBe(false);
        expect(((await fresh(web)).app_settings as Bag).shop.scaling).not.toHaveProperty('nodes');
        await finishNodeJob(web, 'upstreams');
        expect(stoppedOn(b)).toBe(true);
        await finishNodeJob(b, 'scale', { replicas: 0 });
    }
    expect(await AppRemote.query().count()).toBe(0);
    expect(stoppedOn(b)).toBe(true);
});

test('removing the app however it was removed stops its copies elsewhere, with its scaling and log', async () => {
    const { workspace, owner, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live);
    await AppScaling.record(web, 'shop', 'up', 1, 2, 'earlier');

    // A removal the panel only hears of when it's done.
    const job = await DaemonJobQueue.make().queue(await fresh(web), owner, 'service_remove', { type: 'service_remove', service: 'docker:web000000001', delete_data: false, delete_adopted_volumes: false }, 'docker:web000000001');
    expect(stoppedOn(b)).toBe(false);
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${web.uid}/ingest`, {
        envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', log: ['ok'], result: [] } }],
    })).assertOk();

    expect(await AppRemote.query().count()).toBe(0);
    expect(stoppedOn(b)).toBe(true);
    expect(((await fresh(web)).app_settings as Bag).shop ?? {}).not.toHaveProperty('scaling');
    expect(await AppScalingEvent.query().count()).toBe(0);
});

test('stopping the app leaves its copies elsewhere alone when the stop can’t be sent', async () => {
    const { workspace, owner, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live);
    // $this->mock(DaemonJobQueue::class): unavailable() answers null, queue() throws.
    class GatewayDown extends DaemonJobQueue {
        override async unavailable(): Promise<string | null> {
            return null;
        }

        override async queue(): Promise<DaemonJob> {
            throw new RuntimeException('The gateway is down.');
        }
    }
    app.instance(DaemonJobQueue.phpClass, new GatewayDown());

    (await actingAs(owner).postJson(`${workspace.url()}/machines/${web.id}/services/app:shop/actions`, { action: 'stop' }))
        .assertStatus(503).assertJson({ error: 'The gateway is down.' });
    expect((await remoteRow(b))!.state).toBe('serving');
    expect(await AppScaling.stoppedByHand(await fresh(web), 'shop')).toBe(false);
});

test('deleting a machine with copies takes them out of the app’s proxy, and no machine picks it any more', async () => {
    const { workspace, owner, web, b, c, project, live } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id, c.id] });
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);

    (await actingAs(owner).delete(`${workspace.url()}/machines/${b.id}`)).assertRedirect();
    expect(await remoteRow(c)).not.toBeNull();
    expect(await AppRemote.query().count()).toBe(1);
    expect(last(nodeCommands('upstreams'))).toEqual({ machine: web.uid, job: { type: 'upstreams', service: 'shop', remote: [`${project.prefix()}.4:24001`] } });
    // Nothing is sent to a machine being deleted.
    expect(nodeCommands().filter((cmd) => cmd.machine === b.uid)).toEqual([]);
    expect(((await fresh(web)).app_settings as Bag).shop.scaling.nodes).toEqual([c.id]);
});

test('an app stopped by hand stays stopped: the autoscaler starts no copies until it’s started or deployed again', async () => {
    const { workspace, owner, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'auto', min: 3, max: 6, cpu_target: 60, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);
    const actions = `${workspace.url()}/machines/${web.id}/services/app:shop/actions`;

    (await actingAs(owner).postJson(actions, { action: 'stop' })).assertStatus(202);
    const held = 'Holding steady: the app was stopped. Start it again to scale it.';
    expect(await AppScaling.total(await fresh(web), 'shop')).toBe(1);
    expect(await autoscaler().decide(await fresh(web), 'shop')).toMatchObject({ action: 'hold' });
    expect((await autoscaler().decide(await fresh(web), 'shop'))!.reason.english()).toBe(held);
    await autoscaler().run();
    expect(nodeCommands('deploy')).toEqual([]);

    // Started again, it's scaled again: below its minimum, it gets copies.
    (await actingAs(owner).postJson(actions, { action: 'start' })).assertStatus(202);
    expect(await autoscaler().decide(await fresh(web), 'shop')).toMatchObject({ action: 'up', to: 3 });

    // So is a new version, deployed after a stop.
    (await actingAs(owner).postJson(actions, { action: 'stop' })).assertStatus(202);
    expect(await AppScaling.stoppedByHand(await fresh(web), 'shop')).toBe(true);
    await deployNext(web);
    expect(await AppScaling.stoppedByHand(await fresh(web), 'shop')).toBe(false);
});

test('copies are stopped without a plan, but none are started', async () => {
    const { workspace, owner, web, b, c, live } = await nodesSetup();
    await servingRow(web, b, live);
    await workspace.forceFill({ plan: null, billing_interval: null, trial_ends_at: now().subDays(1) }).save();

    await nodes().forget(await fresh(web), 'shop', owner);
    expect(stoppedOn(b)).toBe(true);
    expect(await DaemonJobQueue.needsPlan(await fresh(c), 'scale', { type: 'scale', service: 'shop', replicas: 2, elsewhere: true })).toContain('Deploys need a plan');
    expect(await DaemonJobQueue.needsPlan(await fresh(c), 'scale', { type: 'scale', service: 'shop', replicas: 0 })).toContain('Deploys need a plan');
    await expect(nodes().setTarget(await fresh(web), 'shop', await fresh(c), 1, owner)).rejects.toThrow(RuntimeException);
    await expect(nodes().setTarget(await fresh(web), 'shop', await fresh(c), 1, owner)).rejects.toThrow('Deploys need a plan');
});

test('copies elsewhere are drained to fewer without a plan, but not added to', async () => {
    const { workspace, owner, web, b, live } = await nodesSetup();
    await servingRow(web, b, live, [23001, 23002]);
    await workspace.forceFill({ plan: null, billing_interval: null, trial_ends_at: now().subDays(1) }).save();

    await nodes().setTarget(await fresh(web), 'shop', await fresh(b), 1, owner);
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(b))!.state).toBe('shrinking');
    expect(last(nodeCommands('scale'))).toMatchObject({ machine: b.uid });
    expect(last(nodeCommands('scale'))!.job.replicas).toBe(1);
    await finishNodeJob(b, 'scale', { port: 23001, copies: [], replicas: 1 });
    expect(only(await remoteRow(b), ['state', 'replicas'])).toEqual({ state: 'serving', replicas: 1 });
    expect(await DaemonJobQueue.needsPlan(await fresh(b), 'scale', { type: 'scale', service: 'shop', replicas: 2, elsewhere: true })).toContain('Deploys need a plan');
    expect(await DaemonJobQueue.needsPlan(await fresh(b), 'scale', { type: 'scale', service: 'other', replicas: 0, elsewhere: true })).toBeNull();
});

test('a lost machine leaves the proxy once the app’s machine can be told, and stays tracked until it says so', async () => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    await web.forceFill({ last_seen_at: now().subMinutes(5) }).save();

    // The app's machine is offline too: nothing can be sent, and it's owed.
    await nodes().checkNodes();
    expect(only(await remoteRow(b), ['state', 'proxy_owed'])).toEqual({ state: 'lost', proxy_owed: true });
    expect(nodeCommands('upstreams')).toEqual([]);

    await web.forceFill({ last_seen_at: now() }).save();
    await nodes().checkNodes();
    expect(nodeCommands('upstreams')).toHaveLength(1);
    expect(lastUpstreams()).toEqual([]);
    expect((await remoteRow(b))!.job_id).not.toBeNull();

    // The daemon fails it: owed again, and sent again.
    await finishNodeJob(web, 'upstreams', {}, 'failed', { message: 'caddy reload failed' });
    expect(only(await remoteRow(b), ['state', 'proxy_owed', 'job_id'])).toEqual({ state: 'lost', proxy_owed: true, job_id: null });
    await nodes().checkNodes();
    expect(nodeCommands('upstreams')).toHaveLength(2);
    await finishNodeJob(web, 'upstreams');
    expect(only(await remoteRow(b), ['state', 'proxy_owed', 'job_id'])).toEqual({ state: 'lost', proxy_owed: false, job_id: null });
    await nodes().checkNodes();
    expect(nodeCommands('upstreams')).toHaveLength(2);
});

test('copies the proxy may still send to keep running until it says it stopped, however often that takes', async () => {
    const { owner, web, b, c, live } = await nodesSetup();
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);

    // Removing the last copies on b: the list without them fails, so they keep running.
    await nodes().setTarget(web, 'shop', b, 0, owner);
    await finishNodeJob(web, 'upstreams', {}, 'failed', { message: 'caddy reload failed' });
    expect((await remoteRow(b))!.state).toBe('evicting');
    expect(stoppedOn(b)).toBe(false);
    await finishNodeJob(web, 'upstreams', {}, 'failed', { message: 'caddy reload failed' });
    expect(only(await remoteRow(b), ['state', 'proxy_owed'])).toEqual({ state: 'failed', proxy_owed: true });
    expect(stoppedOn(b)).toBe(false);

    // Next minute it goes again, and once it's taken they stop.
    await nodes().checkNodes();
    expect((await remoteRow(b))!.state).toBe('evicting');
    await finishNodeJob(web, 'upstreams');
    expect(only(await remoteRow(b), ['state', 'proxy_owed'])).toEqual({ state: 'failed', proxy_owed: false });
    expect(stoppedOn(b)).toBe(true);
});

test('one list goes to the proxy at a time, and a change made meanwhile goes once it’s done', async () => {
    const { owner, web, b, c, project, live } = await nodesSetup();
    await servingRow(web, b, live, [23001, 23002]);
    await servingRow(web, c, live, [24001]);
    const prefix = project.prefix();

    await nodes().setTarget(web, 'shop', b, 1, owner);
    await nodes().setTarget(web, 'shop', c, 0, owner);
    expect(nodeCommands('upstreams')).toHaveLength(1);
    expect(only(await remoteRow(c), ['state', 'proxy_owed', 'job_id'])).toEqual({ state: 'removing', proxy_owed: true, job_id: null });

    await finishNodeJob(web, 'upstreams');
    expect(nodeCommands('upstreams')).toHaveLength(2);
    expect(lastUpstreams()).toEqual([`${prefix}.3:23001`]);
    expect((await remoteRow(b))!.state).toBe('shrinking');
    expect(only(await remoteRow(c), ['state', 'proxy_owed'])).toEqual({ state: 'removing', proxy_owed: false });
    expect(stoppedOn(c)).toBe(false);
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(c)).toBe(true);
});

pestTest<[string]>('copies taken away while a list is on its way to the proxy go with the next one', [['its machine is deleted'], ['its machine moves away']], async (how) => {
    const { owner, web, b, c, project, live } = await nodesSetup();
    await servingRow(web, b, live, [23001, 23002]);
    await servingRow(web, c, live, [24001]);
    const prefix = project.prefix();

    // A list is on its way: b down to one copy.
    await nodes().setTarget(web, 'shop', b, 1, owner);
    expect(lastUpstreams()).toEqual([`${prefix}.3:23001`, `${prefix}.4:24001`]);

    // c's copies go meanwhile, without a row left to say so.
    if (how === 'its machine is deleted') {
        await c.delete();
    } else {
        await c.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();
        await deployNext(web);
    }
    expect(await remoteRow(c)).toBeNull();
    expect(nodeCommands('upstreams')).toHaveLength(1);

    // The list on its way still sends to c: once it's applied, one without c goes.
    await finishNodeJob(web, 'upstreams');
    expect(nodeCommands('upstreams')).toHaveLength(2);
    expect(lastUpstreams()).toEqual([`${prefix}.3:23001`]);
});

test('a list that never finishes is sent again with what changed while it was on its way', async () => {
    const { owner, web, b, c, project, live } = await nodesSetup();
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);

    await nodes().pushUpstreams(web, 'shop', owner);
    await c.delete();
    expect(nodeCommands('upstreams')).toHaveLength(1);

    // The panel never hears back, and the list goes quiet.
    await DaemonJob.query().where('kind', 'upstreams').update({ created_at: now().subHours(1), updated_at: now().subHours(1) });
    await nodes().checkNodes();
    expect(nodeCommands('upstreams')).toHaveLength(2);
    expect(lastUpstreams()).toEqual([`${project.prefix()}.3:23001`]);

    // Up to date now: nothing more goes.
    await finishNodeJob(web, 'upstreams');
    await nodes().checkNodes();
    expect(nodeCommands('upstreams')).toHaveLength(2);
});

test('moving copies to another machine starts the new ones before the old ones go', async () => {
    const { workspace, owner, web, b, c, project, live, url } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);
    const prefix = project.prefix();

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [c.id] })).assertOk();
    expect(last(nodeCommands('deploy'))!.machine).toBe(c.uid);
    expect(only(await remoteRow(b), ['state', 'target'])).toEqual({ state: 'replacing', target: 0 });
    expect(nodeCommands('upstreams')).toEqual([]);
    expect(await latestReason()).toContain('0 on worker-b once the new copies serve');

    await finishNodeJob(c, 'deploy', { commit: NODES_COMMIT, port: 24001, copies: [{ port: 24002 }], replicas: 2 });
    await finishNodeJob(c, 'network', { public_key: key32(4) });
    // Both serve for a moment, then b is taken out.
    expect(lastUpstreams()).toEqual([`${prefix}.3:23001`, `${prefix}.3:23002`, `${prefix}.4:24001`, `${prefix}.4:24002`]);
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(c))!.state).toBe('serving');
    expect((await remoteRow(b))!.state).toBe('removing');
    expect(lastUpstreams()).toEqual([`${prefix}.4:24001`, `${prefix}.4:24002`]);
});

test('copies waiting for their replacements are kept when those don’t start', async () => {
    const { workspace, owner, web, b, c, live, url } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [c.id] })).assertOk();
    await finishNodeJob(c, 'deploy', {}, 'failed', { message: 'build failed' });
    expect(only(await remoteRow(b), ['state', 'target', 'replicas'])).toEqual({ state: 'serving', target: 2, replicas: 2 });
    expect(await latestReason()).toBe('Copies on worker-b were kept: the copies meant to replace them didn’t start.');
    expect(nodeCommands('upstreams')).toEqual([]);
});

test('copies waiting for their replacements are kept when those take longer than the wait allows', async () => {
    const { workspace, owner, web, b, c, live, url } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [c.id] })).assertOk();
    travel(AppNodes.REPLACE_WITHIN - 60).seconds();
    await DaemonJob.query().where('machine_id', c.id).where('kind', 'deploy').update({ updated_at: now() });
    await nodes().resume(await fresh(web), 'shop', owner);
    expect((await remoteRow(b))!.state).toBe('replacing');

    // c's deploy is still building half an hour on.
    travel(120).seconds();
    await DaemonJob.query().where('machine_id', c.id).where('kind', 'deploy').update({ updated_at: now() });
    await nodes().resume(await fresh(web), 'shop', owner);
    expect(only(await remoteRow(b), ['state', 'target', 'replicas'])).toEqual({ state: 'serving', target: 2, replicas: 2 });
    expect((await remoteRow(c))!.state).toBe('starting');
    expect(await latestReason()).toBe('Copies on worker-b were kept: the copies meant to replace them took longer than 30 minutes.');
    expect(nodeCommands('upstreams')).toEqual([]);
});

test('a machine lost before copies began waiting for their replacements doesn’t keep them', async () => {
    const { workspace, owner, web, b, c, live, url, project } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);
    // d was lost an hour ago, and the list that took it out went quiet.
    const d = await MachineFactory.new().for(workspace).create({ name: 'worker-d' });
    const quiet = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: web.id, kind: 'upstreams', service: 'shop', state: 'running', log: [],
        command: { job: { type: 'upstreams', service: 'shop', remote: [`${project.prefix()}.3:23001`, `${project.prefix()}.3:23002`] } } });
    await quiet.forceFill({ created_at: now().subHours(1), updated_at: now().subHours(1) }).save();
    await AppRemote.query().forceCreate({ machine_id: web.id, service: 'shop', node_machine_id: d.id, replicas: 1, target: 1, ports: [],
        state: 'lost', job_id: quiet.id, failed_at: now().subHours(1) });

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [c.id] })).assertOk();
    // d's list is sent again meanwhile.
    await nodes().checkNodes();
    expect(await AppRemote.query().where('node_machine_id', d.id).value('job_id')).not.toBe(quiet.id);

    await finishNodeJob(c, 'deploy', { commit: NODES_COMMIT, port: 24001, copies: [{ port: 24002 }], replicas: 2 });
    await finishNodeJob(c, 'network', { public_key: key32(4) });
    await finishNodeJob(web, 'upstreams');
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(c))!.state).toBe('serving');
    expect((await remoteRow(b))!.state).toBe('removing');
});

test('copies kept after their replacements didn’t start follow a deploy made while they waited', async () => {
    const { workspace, owner, web, b, c, live, url } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await servingRow(web, b, live, [23001, 23002]);

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3, nodes: [c.id] })).assertOk();
    // A new version while b waits: b isn't serving, so it isn't moved over yet.
    await deployNext(web);
    expect(nodeCommands('deploy').filter((cmd) => cmd.machine === b.uid)).toEqual([]);

    await finishNodeJob(c, 'deploy', {}, 'failed', { message: 'build failed' });
    expect((await remoteRow(b))!.state).toBe('rolling');
    expect(last(nodeCommands('deploy'), (cmd) => cmd.machine === b.uid)!.job).toMatchObject({ commit: NODES_NEXT, keep_previous: true, replicas: 2 });
});

test('copies that failed or were lost are no longer started where the proxy may still list them', async () => {
    const { owner, web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    await web.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    await nodes().checkNodes();
    expect(only(await remoteRow(b), ['state', 'proxy_owed'])).toEqual({ state: 'lost', proxy_owed: true });

    // b is back before web's proxy could be told it's gone.
    await b.forceFill({ last_seen_at: now() }).save();
    await expect(nodes().setTarget(web, 'shop', await fresh(b), 1, owner))
        .rejects.toThrow('shop’s copies on worker-b are still being taken out of its proxy. Try again in a moment.');
    await web.forceFill({ last_seen_at: now() }).save();
    await nodes().checkNodes();
    expect((await remoteRow(b))!.job_id).not.toBeNull();
    await expect(nodes().setTarget(await fresh(web), 'shop', await fresh(b), 1, owner)).rejects.toThrow('still being taken out of its proxy');

    // Once it's out: new copies start.
    await finishNodeJob(web, 'upstreams');
    expect((await nodes().setTarget(await fresh(web), 'shop', await fresh(b), 1, owner))?.kind).toBe('deploy');
    expect((await remoteRow(b))!.state).toBe('starting');
});

test('copies that failed or were lost on a machine no longer picked are forgotten once the proxy is told', async () => {
    const { workspace, web, b, c, live } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [c.id] });
    await (await servingRow(web, b, live)).forceFill({ state: 'failed', replicas: 0, ports: [] }).save();
    await (await servingRow(web, c, live, [24001])).forceFill({ state: 'failed', replicas: 0, ports: [] }).save();

    // b isn't picked any more: it goes. c is, so it's tried again by the next change.
    await nodes().checkNodes();
    expect(await remoteRow(b)).toBeNull();
    expect((await remoteRow(c))!.state).toBe('failed');
    expect(await ProjectNetwork.copyMachines((await AppNodes.project(web, 'shop'))!)).toEqual([c.id]);

    // A lost one that isn't picked waits for its machine to report again, then is stopped and forgotten.
    const lost = await servingRow(web, b, live);
    await lost.forceFill({ state: 'lost', replicas: 1, ports: [] }).save();
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    await nodes().checkNodes();
    expect((await remoteRow(b))!.state).toBe('lost');
    expect(stoppedOn(b)).toBe(false);
    await b.forceFill({ last_seen_at: now() }).save();
    await nodes().checkNodes();
    expect(await remoteRow(b)).toBeNull();
    expect(stoppedOn(b)).toBe(true);
});

test('two apps of the same name from different machines never share a machine for copies', async () => {
    const { workspace, owner, web, b, c, url } = await nodesSetup();
    // c runs an app called shop of its own, with copies on b.
    await AppRemote.query().forceCreate({ machine_id: c.id, service: 'shop', node_machine_id: b.id, replicas: 1, target: 1, ports: [25001], state: 'serving' });

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2, nodes: [b.id] })).assertUnprocessable()
        .assertJsonValidationErrors({ nodes: 'worker-b runs copies of another machine’s app called shop, which these would replace.' });
    expect(((await actingAs(owner).getJson(url)).json('nodes') as Bag[]).find((n) => n.name === 'worker-b'))
        .toMatchObject({ usable: false, reason: 'runs another machine’s shop' });

    // Picked before the other came: it gets no copies there.
    await scaleShop(web, { mode: 'manual', replicas: 1, user_id: workspace.owner_id, nodes: [b.id] });
    expect((await AppScaling.plan(await fresh(web), 'shop', 3)).nodes.has(b.id)).toBe(false);
});

test('the Scaling tab says why a machine can’t be picked, and lists one picked before that can’t be any more', async () => {
    const { workspace, owner, web, b, c, url } = await nodesSetup();
    await scaleShop(web, { mode: 'manual', replicas: 1, user_id: workspace.owner_id, nodes: [c.id] });
    await b.forceFill({ daemon_version: '0.1.1-pre.54' }).save();
    await ProjectMachine.query().where('machine_id', c.id).update({ state: 'failed' });

    const list = Object.fromEntries(((await actingAs(owner).getJson(url)).assertOk().json('nodes') as Bag[]).map((n) => [n.name, n]));
    expect(list['worker-b']).toMatchObject({ usable: false, reason: 'daemon too old' });
    expect(list['worker-c']).toMatchObject({ usable: false, reason: 'private network not up', copies: 0 });

    // So it can be unpicked.
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 1, nodes: [] })).assertOk();
    expect((await AppScaling.setting(await fresh(web), 'shop')).nodes).toEqual([]);
});

test('a copy missing from some of the CPU readings counts at its last one, not as missing', async () => {
    const { web, b, c, live } = await nodesSetup();
    await liveContainer(web);
    const name = `serveros-shop-${NODES_COMMIT.slice(0, 12)}`;
    await b.forceFill({ inventory: { services: Object.entries({ 'docker:b1': name, 'docker:b2': `${name}-c2`, 'docker:b3': `${name}-c3` })
        .map(([key, container]) => ({ key, name: container, kind: 'app', status: 'running', details: [] })) } }).save();
    await servingRow(web, b, live, [23001, 23002, 23003]);
    // c's copies failed: they're not counted.
    await c.forceFill({ inventory: { services: [{ key: 'docker:c1', name, kind: 'app', status: 'running', details: [] }] } }).save();
    await (await servingRow(web, c, live, [24001])).forceFill({ state: 'failed' }).save();
    const at = now().getTimestamp() - (now().getTimestamp() % 60);
    const rows: Bag[] = [];
    for (let ago = 0; ago < 120; ago += 15) {
        // web's copy at its whole CPU every 15 seconds; b's three idle copies every 30; c's busy one.
        rows.push({ machine_id: web.id, service: 'docker:web000000001', ts: at - ago, cpu: 25.0 });
        rows.push({ machine_id: c.id, service: 'docker:c1', ts: at - ago, cpu: 25.0 });
        if (ago % 30 === 0) {
            for (const key of ['docker:b1', 'docker:b2', 'docker:b3']) rows.push({ machine_id: b.id, service: key, ts: at - ago, cpu: 0.0 });
        }
    }
    await ServiceSample.query().insert(rows);

    const groups = await Autoscaler.groups(await fresh(web), 'shop');
    expect(groups.map(([machine, keys]) => [machine.name, keys])).toEqual([
        ['web-1', ['docker:web000000001']],
        ['worker-b', ['docker:b1', 'docker:b2', 'docker:b3']],
    ]);
    expect(await Autoscaler.utilization(web, 'shop', groups, at - 200)).toEqual(25.0);
});

test('a project’s network takes only machines its own apps run copies on', async () => {
    const { workspace, web, b, project, live } = await nodesSetup();
    await servingRow(web, b, live);
    // web runs an app of another project too.
    const blog = new Project().forceFill({ name: 'Blog', workspace_id: workspace.id });
    await blog.save();
    await new ProjectNode().forceFill({ machine_id: web.id, name: 'blog', kind: 'app', project_id: blog.id }).save();

    expect(await ProjectNetwork.copyMachines(project)).toEqual([b.id]);
    expect(await ProjectNetwork.copyMachines(blog)).toEqual([]);
});

test('changing only the machines it may use is logged, with their names', async () => {
    const { owner, b, url } = await nodesSetup();

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 1, nodes: [b.id] })).assertOk();
    expect((await Activity.query().where('action', 'app.scaling').latest('id').first())!.meta).toMatchObject({ mode: 'manual', replicas: 1, nodes: ['worker-b'] });

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 1, nodes: [] })).assertOk();
    expect(await Activity.query().where('action', 'app.scaling').count()).toBe(2);
    expect((await Activity.query().where('action', 'app.scaling').latest('id').first())!.meta).not.toHaveProperty('nodes');
});

/** The copies on `node` as it lists them, made by an elsewhere deploy `ago` minutes ago: `running` of `copies` running. */
async function copiesOn(node: Machine, copies = 2, running: number | null = null, ago = 10): Promise<DaemonJob> {
    const deploy = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: node.id, user_id: await ownerOfMachine(node), kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], trigger: AppNodes.TRIGGER, finished_at: now().subMinutes(ago),
        result: { commit: NODES_COMMIT, port: 23001, replicas: copies },
        command: { job: { ...(await firstShopJob()), elsewhere: true, replicas: copies } },
    });
    await deploy.forceFill({ created_at: now().subMinutes(ago) }).save();
    const services: Bag[] = [];
    for (let n = 1; n <= (running ?? copies); n++) {
        services.push({ key: `docker:node0000000${n}`, name: `serveros-shop-${NODES_COMMIT.slice(0, 12)}${n > 1 ? `-c${n}` : ''}`,
            kind: 'app', manager: 'docker', status: 'running', ports: [], origin: 'created', details: { managed: 'true' } });
    }
    await node.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services }, inventory_scanned_at: now() }).save();

    return deploy;
}

pestTest<[string]>('a copy can’t be stopped, removed or deployed from its own machine’s side: that names the app’s machine', [
    ['stopping it on the page'], ['removing it on the page'], ['stop_service'], ['remove_service'], ['deploying it there'], ['trying its deploy again'],
], async (how) => {
    config({ 'mcp.groups': [SERVICE_TOOLS] });
    const { workspace, owner, web, b, live } = await nodesSetup();
    await servingRow(web, b, live, [23001, 23002]);
    const copy = await copiesOn(b);
    const actions = `${workspace.url()}/machines/${b.id}/services/docker:node00000001/actions`;
    const name = `serveros-shop-${NODES_COMMIT.slice(0, 12)}`;
    const said = 'shop on worker-b is a copy of shop on web-1, which keeps it in step. Change it on web-1, or take it off worker-b on that app’s Scaling tab.';

    switch (how) {
        case 'stopping it on the page':
            (await actingAs(owner).postJson(actions, { action: 'stop' })).assertStatus(409).assertJsonPath('error', said);
            break;
        case 'removing it on the page':
            (await actingAs(owner).postJson(actions, { action: 'remove', confirm: name })).assertStatus(409).assertJsonPath('error', said);
            break;
        case 'stop_service':
        case 'remove_service': {
            const result = await mcpCall(workspace, await mcpKey(workspace), how, { machine: 'worker-b', service: 'docker:node00000001', confirm: name });
            expect(result).toMatchObject({ error: true });
            expect(result.text).toContain(said);
            break;
        }
        case 'deploying it there':
            await expect(DaemonJobQueue.make().deploy(b, owner, { ...((live.command as Bag).job as Bag) })).rejects.toThrow(said);
            break;
        case 'trying its deploy again':
            await expect(DaemonJobQueue.make().retry(copy, owner)).rejects.toThrow(said);
            break;
    }

    // Nothing went to the machine, and the copies still serve.
    expect(nodeCommands().filter((cmd) => cmd.machine === b.uid)).toEqual([]);
    expect(only(await remoteRow(b), ['state', 'ports'])).toEqual({ state: 'serving', ports: [23001, 23002] });
    // The app's own machine still changes them.
    await nodes().setTarget(web, 'shop', await fresh(b), 0, owner);
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(b)).toBe(true);
});

pestTest<[Bag]>('a machine marked lost that reports again gets its copies back, by hand or on auto', {
    'by hand': [{ mode: 'manual', replicas: 3 }],
    'on auto': [{ mode: 'auto', min: 1, max: 3, cpu_target: 60 }],
}, async (scaling) => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await web.forceFill({ inventory_scanned_at: now() }).save();
    await scaleShop(web, { ...scaling, user_id: workspace.owner_id, nodes: [b.id] });
    const row = await servingRow(web, b, live, [23001, 23002]);
    // It went quiet, and its proxy was told.
    await row.forceFill({ state: 'lost', ports: [], proxy_owed: false, job_id: null, failed_at: now().subMinutes(5) }).save();
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();

    // Still quiet: nothing.
    await autoscaler().run();
    expect(nodeCommands('deploy')).toEqual([]);

    await b.forceFill({ last_seen_at: now() }).save();
    // On auto, web's one copy at 150% of its CPU: three would do.
    await ServiceSample.query().insert(cpuSamples(web, 37.5));
    await autoscaler().run();
    const deploy = last(nodeCommands('deploy'))!;
    expect(deploy.machine).toBe(b.uid);
    expect(deploy.job).toMatchObject({ elsewhere: true, replicas: 2, keep_previous: false });
    expect((await remoteRow(b))!.state).toBe('starting');
    expect(only(await AppScalingEvent.query().latest('id').first(), ['action', 'from_replicas', 'to_replicas', 'reason']))
        .toEqual({ action: 'up', from_replicas: 1, to_replicas: 3, reason: 'worker-b is reporting again: starting its copies there again.' });

    // Through the usual steps: offered, then listed.
    await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23011, copies: [{ container: 'serveros-shop-aaaaaaaaaaaa-c2', port: 23012 }], replicas: 2 });
    await finishNodeJob(b, 'network', { public_key: key32(3) });
    await finishNodeJob(web, 'upstreams');
    expect(only(await remoteRow(b), ['state', 'ports'])).toEqual({ state: 'serving', ports: [23011, 23012] });
    expect(await AppScaling.total(await fresh(web), 'shop')).toBe(3);
});

test('copies that stop on a machine that keeps reporting are started again there, three times in half an hour', async () => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    const row = await servingRow(web, b, live, [23001, 23002]);
    await row.forceFill({ updated_at: now().subMinutes(10) }).saveQuietly();
    // b lists one of its two copies, but only just after they started: too early to tell.
    await copiesOn(b, 2, 1, 1);
    await autoscaler().run();
    expect(nodeCommands('scale')).toEqual([]);

    // Well after.
    await DaemonJob.query().where('machine_id', b.id).update({ finished_at: now().subMinutes(10) });
    await autoscaler().run();
    expect(nodeCommands('scale')).toEqual([{ machine: b.uid, job: scaleJob(2) }]);
    expect((await remoteRow(b))!.state).toBe('starting');
    expect(await latestReason()).toBe('1 of the app’s copies on worker-b stopped: starting it again.');
    // Its proxy goes on sending to it until the restarted copies are listed again.
    await finishNodeJob(b, 'scale', { port: 23001, copies: [{ container: 'serveros-shop-aaaaaaaaaaaa-c2', port: 23002 }], replicas: 2 });
    await finishNodeJob(b, 'network', { public_key: key32(3) });
    await finishNodeJob(web, 'upstreams');
    expect(only(await remoteRow(b), ['state', 'ports'])).toEqual({ state: 'serving', ports: [23001, 23002] });

    // They keep stopping: after three starts in half an hour it holds.
    for (let n = 1; n <= 2; n++) {
        await AppScaling.record(web, 'shop', 'up', 2, 3, 'restart', { restart: true, node: b.id, copies: 2 });
    }
    await (await remoteRow(b))!.forceFill({ updated_at: now().subMinutes(10) }).saveQuietly();
    await DaemonJob.query().where('machine_id', b.id).update({ finished_at: now().subMinutes(10) });
    await b.forceFill({ inventory_scanned_at: now() }).save();
    const decision = (await autoscaler().decide(await fresh(web), 'shop'))!;
    expect(decision.action).toBe('hold');
    expect(decision.reason.english()).toBe('Holding steady: copies on worker-b stopped again after being started 3 times in 30 minutes. Check the app’s logs there.');
});

test('when the panel hears from no machine it’s the one that’s late: nothing is marked lost until every machine had time to report again', async () => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await Machine.query().update({ last_seen_at: now().subMinutes(5) });

    expect(await nodes().checkNodes()).toBe(0);
    expect(only(await remoteRow(b), ['state', 'ports'])).toEqual({ state: 'serving', ports: [23001] });
    expect(nodeCommands('upstreams')).toEqual([]);
    expect(await latestReason())
        .toBe('Holding steady: the panel went a while without hearing from any machine, which points at the panel, not them. Their copies stay in the proxy until it hears from them again.');

    // Reports get through again: b still gets LOST_AFTER to be heard.
    await web.forceFill({ last_seen_at: now() }).save();
    expect(await nodes().checkNodes()).toBe(0);
    expect((await remoteRow(b))!.state).toBe('serving');
    travel(AppNodes.LOST_AFTER + 1).seconds();
    await web.forceFill({ last_seen_at: now() }).save();
    expect(await nodes().checkNodes()).toBe(1);
    expect((await remoteRow(b))!.state).toBe('lost');
});

test('a small install that really loses most of its machines isn’t held: other workspaces’ machines don’t count either', async () => {
    const { web, b, c, live } = await nodesSetup();
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);
    // Two of three went quiet, and so did every machine of another workspace.
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    await c.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    for (let n = 1; n <= 6; n++) {
        await (await MachineFactory.new().create()).forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subMinutes(5) }).save();
    }

    expect(await nodes().checkNodes()).toBe(2);
    expect((await remoteRow(b))!.state).toBe('lost');
    expect((await remoteRow(c))!.state).toBe('lost');
});

/** A deploy on the app's machine that made `container`. */
async function entryDeploy(web: Machine, commit: string, container: string, env: Bag, minutesAgo: number, commandCommit: string | null = null): Promise<DaemonJob> {
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: await ownerOfMachine(web), kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], finished_at: now().subMinutes(minutesAgo),
        result: { replicas: 1, port: 21000, commit, container },
        command: { job: { ...(await firstShopJob(web)), commit: commandCommit ?? commit, env } },
    });
    await job.forceFill({ created_at: now().subMinutes(minutesAgo) }).save();

    return job;
}

async function rollbackTo(web: Machine, commit: string, container: string | null): Promise<DaemonJob> {
    const rollback = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: await ownerOfMachine(web), kind: 'rollback', service: 'shop',
        state: 'succeeded', log: [], finished_at: now(),
        result: container === null ? { commit } : { commit, container },
        command: { job: { type: 'rollback', service: 'shop', release: commit.slice(0, 12), restore: [] } },
    });
    await nodes().jobFinished(rollback);

    return rollback;
}

test('a rollback gives the copies the very release it started again, not the newest deploy of its commit', async () => {
    const { web, b } = await nodesSetup();
    const name = `serveros-shop-${NODES_COMMIT.slice(0, 12)}`;
    const good = await entryDeploy(web, NODES_COMMIT, name, { APP_ENV: 'good' }, 50);
    // The same commit again, with a bad setting, in the other slot.
    await entryDeploy(web, NODES_COMMIT, `${name}-b`, { APP_ENV: 'bad' }, 40);
    const next = await entryDeploy(web, NODES_NEXT, `serveros-shop-${NODES_NEXT.slice(0, 12)}`, { APP_ENV: 'good' }, 30);
    await (await servingRow(web, b, next)).forceFill({ commit: NODES_NEXT }).save();

    const rollback = await rollbackTo(web, NODES_COMMIT, name);
    expect((await AppNodes.restoredBy(rollback))?.id).toBe(good.id);
    expect(await AppNodes.liveRelease(web, 'shop')).toMatchObject({ id: rollback.id, commit: NODES_COMMIT });
    matchArray(last(nodeCommands('deploy'))!.job, { commit: NODES_COMMIT, env: { APP_ENV: 'good' }, keep_previous: true });
    expect(only(await remoteRow(b), ['state', 'release_id'])).toEqual({ state: 'rolling', release_id: rollback.id });

    // A daemon that doesn't name the container: the last deploy of its commit, whatever the deploy wrote as the commit.
    const short = await entryDeploy(web, NODES_NEXT, 'x', { APP_ENV: 'short' }, 20, NODES_NEXT.slice(0, 7));
    const older = await DaemonJob.query().create({ ...only(rollback, ['machine_id', 'user_id', 'kind', 'service', 'state', 'log', 'command']),
        id: crypto.randomUUID(), result: { commit: NODES_NEXT }, finished_at: now() });
    expect((await AppNodes.restoredBy(older))?.id).toBe(short.id);
});

test('a rollback to a release no deploy matches takes the copies away and says why', async () => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);

    await rollbackTo(web, 'c'.repeat(40), 'serveros-shop-cccccccccccc');
    expect(await AppNodes.liveRelease(web, 'shop')).toBeNull();
    expect((await remoteRow(b))!.state).toBe('removing');
    expect(lastUpstreams()).toEqual([]);
    expect(await latestReason()).toBe('Copies on worker-b are stopped: the release shop rolled back to can’t be found, so they can’t follow it.');
    await finishNodeJob(web, 'upstreams');
    expect(stoppedOn(b)).toBe(true);
});

test('with copies elsewhere off, the minute’s checks read nothing and the Scaling tab lists no other machines', async () => {
    const { workspace, owner, web, b, live, url } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id });
    await servingRow(web, b, live);
    await b.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    config({ 'daemon.multi_server_since': null });

    const { result: checked, queries: read } = await withQueryLog(() => nodes().checkNodes());
    expect(checked).toBe(0);
    expect(read.filter((sql) => sql.includes('app_remotes') || sql.includes('daemon_jobs'))).toEqual([]);
    expect((await remoteRow(b))!.state).toBe('serving');

    const response = (await actingAs(owner).getJson(url)).assertOk();
    expect(response.json()).not.toHaveProperty('nodes');
    expect(response.json()).not.toHaveProperty('inProject');

    // Both off: the autoscaler sends nothing.
    config({ 'daemon.scaling_since': null });
    await autoscaler().run();
    expect(nodeCommands()).toEqual([]);
});

test('the minute’s checks read lists by machine, and nothing at all without copies elsewhere', async () => {
    const { web, b, live } = await nodesSetup();
    let { queries: read } = await withQueryLog(() => nodes().checkNodes());
    expect(read.filter((sql) => sql.includes('daemon_jobs'))).toEqual([]);

    await servingRow(web, b, live);
    ({ queries: read } = await withQueryLog(() => nodes().checkNodes()));
    const lists = read.filter((sql) => sql.includes('daemon_jobs') && sql.includes('"kind" = ?'));
    expect(lists).not.toEqual([]);
    expect(lists.every((sql) => sql.includes('"machine_id" in'))).toBe(true);
});

test('a step waits for another one of the same app, and the autoscaler holding the app’s scaling lock still changes copies', async () => {
    const { owner, web, b } = await nodesSetup();
    AppNodes.lockWait = 0;
    try {
        await nodes().setTarget(web, 'shop', b, 1, owner);
        expect((await remoteRow(b))!.state).toBe('starting');

        // Another step holds the app's copies: the job waits for checkNodes().
        const held = Cache.lock(`app-nodes:${web.id}:shop`, 60);
        expect(await held.get()).toBe(true);
        const job = await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [], replicas: 1 });
        expect((await remoteRow(b))!.state).toBe('starting');
        await held.release();
        await nodes().jobFinished(job);
        expect((await remoteRow(b))!.state).toBe('exposing');

        // The autoscaler holds the scaling lock while it changes copies: no deadlock.
        AppNodes.lockWait = 30;
        const scaling = AppScaling.lock(web, 'shop');
        expect(await scaling.get()).toBe(true);
        await (await remoteRow(b))!.forceFill({ state: 'serving', ports: [23001], job_id: null }).save();
        expect(await nodes().setTarget(web, 'shop', b, 0, owner)).not.toBeNull();
        await scaling.release();
    } finally {
        AppNodes.lockWait = 30;
    }
});

test('a machine that moves sends its copies’ jobs only once the move is committed', async () => {
    const { owner, web, b, c, live } = await nodesSetup();
    await servingRow(web, b, live);
    await servingRow(web, c, live, [24001]);
    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    // Rolled back: nothing goes.
    try {
        await transaction(async () => {
            await MoveMachines.make().move([await fresh(b)], other, owner);
            throw new RuntimeException('changed my mind');
        });
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
    }
    expect(nodeCommands()).toEqual([]);
    expect((await remoteRow(b))!.state).toBe('serving');

    await transaction(async () => {
        await MoveMachines.make().move([await fresh(b)], other, owner);
        expect(nodeCommands('upstreams')).toEqual([]);
    });
    expect(nodeCommands('upstreams')).toHaveLength(1);
    expect((await remoteRow(b))!.state).toBe('removing');
});

test('stopping or starting the app keeps a settings save made meanwhile, and notes nothing while it isn’t scaled', async () => {
    const { workspace, owner, web, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id });
    const service = ((await fresh(web)).inventory as Bag).services[0] as Bag;

    // The machine as the request read it, then a save of other settings lands.
    let stale = await fresh(web);
    let saved = (await Machine.query().find(web.id))!;
    let settings = structuredClone(saved.app_settings) as Bag;
    settings.shop.limits.memory_mb = 1024;
    settings.blog = { limits: { cpus: 2.0 } };
    await saved.forceFill({ app_settings: settings }).save();

    await nodes().serviceAction(stale, service, 'stop', owner);
    const after = (await fresh(web)).app_settings as Bag;
    expect(after.shop.stopped).toBe(live.id);
    expect(after.shop.limits.memory_mb).toBe(1024);
    expect(after.blog).toEqual({ limits: { cpus: 2.0 } });
    expect(stale.isDirty('app_settings')).toBe(false);

    // Started again from the same stale machine: only the note goes.
    stale = (await Machine.query().find(web.id))!;
    saved = (await Machine.query().find(web.id))!;
    settings = structuredClone(saved.app_settings) as Bag;
    settings.shop.limits.memory_mb = 2048;
    await saved.forceFill({ app_settings: settings }).save();
    await nodes().serviceAction(stale, service, 'start', owner);
    expect(((await fresh(web)).app_settings as Bag).shop).not.toHaveProperty('stopped');
    expect(((await fresh(web)).app_settings as Bag).shop.limits.memory_mb).toBe(2048);

    // Not scaled, or scaling not released yet: stopping writes nothing.
    await scaleShop(web, { mode: 'off' });
    let before = (await fresh(web)).app_settings;
    await nodes().serviceAction(await fresh(web), service, 'stop', owner);
    expect((await fresh(web)).app_settings).toEqual(before);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id });
    config({ 'daemon.scaling_since': null });
    before = (await fresh(web)).app_settings;
    const current = await fresh(web);
    const { queries } = await withQueryLog(() => nodes().serviceAction(current, service, 'stop', owner));
    const writes = queries.filter((query) => query.startsWith('update "machines"'));
    expect((await fresh(web)).app_settings).toEqual(before);
    expect(writes).toEqual([]);
});

test('removing the app clears the note that it was stopped by hand', async () => {
    const { workspace, owner, web, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 2, user_id: workspace.owner_id });
    await nodes().serviceAction(await fresh(web), ((await fresh(web)).inventory as Bag).services[0] as Bag, 'stop', owner);
    expect(((await fresh(web)).app_settings as Bag).shop.stopped).toBe(live.id);

    const job = await DaemonJobQueue.make().queue(await fresh(web), owner, 'service_remove', { type: 'service_remove', service: 'docker:web000000001', delete_data: false, delete_adopted_volumes: false }, 'docker:web000000001');
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${web.uid}/ingest`, {
        envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', log: ['ok'], result: [] } }],
    })).assertOk();

    const shop = ((await fresh(web)).app_settings as Bag).shop as Bag;
    expect(shop).not.toHaveProperty('stopped');
    expect(shop).not.toHaveProperty('scaling');
    expect(shop.limits).toEqual({ cpus: 1.0, memory_mb: 512 });
});

test('a copies step that throws never stops what follows a finished deploy', async () => {
    const { workspace, web } = await nodesSetup();
    const calls = { copies: 0, release: 0, links: 0 };
    // app()->instance(...) and $this->mock(ProjectLinks::class): deployFinished() once.
    app.instance(AppNodes.phpClass, {
        async jobFinished(): Promise<void> {
            calls.copies++;
            throw new Error('copies broke');
        },
    });
    app.instance('App\\Support\\Deploys\\DeployOnPush', {
        async release(): Promise<null> {
            calls.release++;

            return null;
        },
    });
    app.instance('App\\Support\\Projects\\ProjectLinks', {
        async deployFinished(): Promise<void> {
            calls.links++;
        },
    });
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state: 'running', log: [],
        command: { job: ((await DaemonJob.query().where('machine_id', web.id).oldest().first())!.command as Bag).job },
    });

    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${web.uid}/ingest`, {
        envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', log: ['ok'], result: { commit: NODES_NEXT } } }],
    })).assertOk();
    expect((await job.fresh())!.state).toBe('succeeded');
    expect(calls.copies).toBe(1);
    expect(calls.release).toBe(1);
    expect(calls.links).toBe(1);
});

test('a finished job never waits long on an app’s lock: the step goes to the queue', async () => {
    const { owner, web, b } = await nodesSetup();
    await nodes().setTarget(web, 'shop', b, 1, owner);
    Queue.fake();
    const held = Cache.lock(`app-nodes:${web.id}:shop`, 60);
    expect(await held.get()).toBe(true);

    const started = Date.now();
    const job = await finishNodeJob(b, 'deploy', { commit: NODES_COMMIT, port: 23001, copies: [], replicas: 1 });
    expect(Date.now() - started).toBeLessThan((AppNodes.INGEST_WAIT + 1.5) * 1000);
    expect((await remoteRow(b))!.state).toBe('starting');
    let queued: FinishAppCopiesStep | null = null;
    Queue.assertPushed(FinishAppCopiesStep, (step: FinishAppCopiesStep) => {
        queued = step;

        return step.jobId === job.id && step.entryId === web.id && step.app === 'shop';
    });

    // The queue takes it once the lock is free.
    await held.release();
    await queued!.handle(nodes());
    expect((await remoteRow(b))!.state).toBe('exposing');
});

test('copies that failed on a machine still picked are started again, waiting longer each time, then it holds', async () => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await scaleShop(web, { mode: 'manual', replicas: 3, user_id: workspace.owner_id, nodes: [b.id] });
    await (await servingRow(web, b, live, [23001, 23002])).forceFill({ state: 'failed', replicas: 0, ports: [], failed_at: now(), error: 'wg not found' }).save();
    const reporting = async () => {
        await Machine.query().whereKey([web.id, b.id]).update({ last_seen_at: now() });
    };

    // Just failed: it waits a minute.
    await autoscaler().run();
    expect(nodeCommands('deploy')).toEqual([]);
    travel(61).seconds();
    await reporting();
    await autoscaler().run();
    const deploy = last(nodeCommands('deploy'))!;
    expect(deploy.machine).toBe(b.uid);
    matchArray(deploy.job, { elsewhere: true, replicas: 2 });
    expect((await remoteRow(b))!.state).toBe('starting');
    expect(only(await AppScalingEvent.query().latest('id').first(), ['action', 'from_replicas', 'to_replicas', 'reason']))
        .toEqual({ action: 'up', from_replicas: 1, to_replicas: 3, reason: 'Copies on worker-b failed: starting them there again.' });

    // It fails again: two minutes this time.
    await finishNodeJob(b, 'deploy', {}, 'failed', { message: 'image pull failed' });
    expect((await remoteRow(b))!.state).toBe('failed');
    travel(61).seconds();
    await reporting();
    await autoscaler().run();
    expect(nodeCommands('deploy')).toHaveLength(1);
    travel(60).seconds();
    await reporting();
    await autoscaler().run();
    expect(nodeCommands('deploy')).toHaveLength(2);

    // After three starts in half an hour it holds, and says so.
    await finishNodeJob(b, 'deploy', {}, 'failed', { message: 'image pull failed' });
    travel(5).minutes();
    await reporting();
    await autoscaler().run();
    expect(nodeCommands('deploy')).toHaveLength(3);
    await finishNodeJob(b, 'deploy', {}, 'failed', { message: 'image pull failed' });
    travel(10).minutes();
    await reporting();
    await autoscaler().run();
    expect(nodeCommands('deploy')).toHaveLength(3);
    expect(only(await AppScalingEvent.query().latest('id').first(), ['action', 'reason']))
        .toEqual({ action: 'hold', reason: 'Holding steady: copies on worker-b failed again after being started 3 times in 30 minutes. Check the failed jobs and the app’s logs there.' });
});

test('a lost machine that reports again when the app isn’t short has its copies there stopped, and its memory counts as free meanwhile', async () => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await web.forceFill({ inventory_scanned_at: now() }).save();
    await scaleShop(web, { mode: 'manual', replicas: 1, user_id: workspace.owner_id, nodes: [b.id] });
    await (await servingRow(web, b, live, [23001, 23002])).forceFill({ state: 'lost', ports: [], proxy_owed: false, job_id: null, failed_at: now().subMinutes(5) }).save();

    // b's two lost copies hold most of what it has: they count as free.
    await web.forceFill({ memory_used_mb: 3700 }).save();
    await b.forceFill({ memory_used_mb: 14600 }).save();
    expect((await AppScaling.plan(await fresh(web), 'shop', 3)).nodes.get(b.id)).toBe(2);
    await AppRemote.query().update({ state: 'failed' });
    expect((await AppScaling.plan(await fresh(web), 'shop', 3)).nodes.get(b.id)).toBe(0);
    await AppRemote.query().update({ state: 'lost' });

    // The app runs the one copy it should: b's are stopped, not started again.
    await autoscaler().run();
    expect(nodeCommands('deploy')).toEqual([]);
    expect((await remoteRow(b))!.state).toBe('removing');
    expect(lastUpstreams()).toEqual([]);
    expect(await latestReason()).toBe('worker-b is reporting again, but shop has the copies it needs: its copies there are stopped.');
    await finishNodeJob(web, 'upstreams');
    expect((await remoteRow(b))!.state).toBe('stopping');
    expect(stoppedOn(b)).toBe(true);
    await finishNodeJob(b, 'scale', { replicas: 0 });
    expect(await remoteRow(b)).toBeNull();
});

test('on auto, a machine back from being lost gets only the copies CPU needs', async () => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await web.forceFill({ inventory_scanned_at: now() }).save();
    await scaleShop(web, { mode: 'auto', min: 1, max: 6, cpu_target: 60, user_id: workspace.owner_id, nodes: [b.id] });
    await (await servingRow(web, b, live, [23001, 23002, 23003])).forceFill({ state: 'lost', ports: [], proxy_owed: false, job_id: null, failed_at: now().subMinutes(5) }).save();
    // web's one copy at 90% of its CPU: two copies would do, not six.
    await ServiceSample.query().insert(cpuSamples(web, 22.5));

    matchArray((await autoscaler().decide(await fresh(web), 'shop'))!, { action: 'up', from: 1, to: 2, metrics: { restart: true, node: b.id, copies: 1 } });
    await autoscaler().run();
    expect(last(nodeCommands('deploy'))).toMatchObject({ machine: b.uid });
    expect(last(nodeCommands('deploy'))!.job.replicas).toBe(1);
});

test('a copy’s own page has no Scaling tab: it names the app and machine it’s a copy of', async () => {
    const { workspace, owner, web, b, live } = await nodesSetup();
    await liveContainer(web);
    await servingRow(web, b, live, [23001, 23002]);
    await copiesOn(b);

    (await actingAs(owner).get(`${workspace.url()}/machines/${b.id}/services/app:shop`)).assertOk()
        .assertInertia((page) => page.where('deploy.copyOf', { app: 'shop', machineId: web.id, machine: 'web-1' }));
    (await actingAs(owner).get(`${workspace.url()}/machines/${web.id}/services/app:shop`)).assertOk()
        .assertInertia((page) => page.where('deploy.copyOf', null));
});

test('finished jobs find the copies waiting on them through an index', async () => {
    const indexes = (await sql<{ name: string }>`select name from pragma_index_list('app_remotes')`.execute(db())).rows;
    const columns: string[][] = [];
    for (const index of indexes) {
        columns.push((await sql<{ name: string }>`select name from pragma_index_info(${index.name}) order by seqno`.execute(db())).rows.map((row) => row.name));
    }

    expect(columns).toContainEqual(['job_id']);
});

pestTest<[Bag, number]>('on auto, a scale up starts no copies on a machine whose copies failed until its wait is over, and counts it as a start there', {
    'below its minimum': [{ mode: 'auto', min: 3, max: 6, cpu_target: 60 }, 15.0],
    'over its CPU target': [{ mode: 'auto', min: 1, max: 6, cpu_target: 60 }, 37.5],
}, async (scaling, cpu) => {
    const { workspace, web, b, live } = await nodesSetup();
    await liveContainer(web);
    // web has no room: only b could take copies.
    await web.forceFill({ inventory_scanned_at: now(), memory_used_mb: 3600 }).save();
    await scaleShop(web, { ...scaling, user_id: workspace.owner_id, nodes: [b.id] });
    await (await servingRow(web, b, live, [23001, 23002])).forceFill({ state: 'failed', replicas: 0, ports: [], failed_at: now(), error: 'wg not found' }).save();
    const reporting = async () => {
        await Machine.query().whereKey([web.id, b.id]).update({ last_seen_at: now() });
        await ServiceSample.query().insert(cpuSamples(web, cpu));
    };
    const onB = () => nodeCommands('deploy').filter((command) => command.machine === b.uid).length;
    await reporting();

    // Just failed: nothing starts there for a minute.
    await autoscaler().run();
    expect(onB()).toBe(0);
    expect((await AppScalingEvent.query().latest('id').first())!.action).toBe('hold');
    expect(await latestReason()).toMatch(/Holding steady: copies on worker-b failed, so it waits before starting more there\.$/);

    travel(61).seconds();
    await reporting();
    await autoscaler().run();
    expect(onB()).toBe(1);
    expect((await remoteRow(b))!.state).toBe('starting');

    // That start counts: after failing again it waits two minutes, not one.
    await finishNodeJob(b, 'deploy', {}, 'failed', { message: 'image pull failed' });
    travel(61).seconds();
    await reporting();
    await autoscaler().run();
    expect(onB()).toBe(1);
    travel(60).seconds();
    await reporting();
    await autoscaler().run();
    expect(onB()).toBe(2);
});

/** A report from the machine, through the gateway. */
async function reportIn(machine: Machine): Promise<void> {
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
        envelopes: [{ v: 1, kind: 'heartbeat', payload: { daemon_version: machine.daemon_version } }],
    })).assertOk();
}

test('after the panel heard from no machine, every machine gets LOST_AFTER from when reports came back, not from the last check', async () => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await reportIn(web);
    await reportIn(b);
    await nodes().checkNodes();
    // Nothing gets through for five minutes, while the checks run every minute.
    for (let minute = 1; minute <= 5; minute++) {
        travel(60).seconds();
        expect(await nodes().checkNodes()).toBe(0);
    }
    // Reports come back just before a check; b is still reconnecting.
    travel(59).seconds();
    await reportIn(web);
    travel(1).seconds();
    const reporting = async (seconds: number) => {
        for (let s = 0; s < seconds; s += 30) {
            travel(Math.min(30, seconds - s)).seconds();
            await reportIn(web);
        }
    };

    expect(await nodes().checkNodes()).toBe(0);
    expect((await remoteRow(b))!.state).toBe('serving');
    await reporting(61);
    expect(await nodes().checkNodes()).toBe(0);
    expect((await remoteRow(b))!.state).toBe('serving');
    await reporting(60);
    expect(await nodes().checkNodes()).toBe(1);
    expect((await remoteRow(b))!.state).toBe('lost');
});

pestTest<[boolean]>('when the panel and its checks were down together, every machine gets LOST_AFTER once it’s back', {
    'the first report after the gap': [true],
    'the gap in the checks alone': [false],
}, async (gateway) => {
    const { web, b, live } = await nodesSetup();
    await servingRow(web, b, live);
    await reportIn(web);
    await reportIn(b);
    await nodes().checkNodes();
    const report = async () => {
        if (gateway) {
            await reportIn(web);
        } else {
            // A report the gap went unnoticed by: only the checks' own gap shows it.
            await web.forceFill({ last_seen_at: now() }).save();
        }
    };
    const reporting = async (seconds: number) => {
        for (let s = 0; s < seconds; s += 30) {
            travel(Math.min(30, seconds - s)).seconds();
            await report();
        }
    };

    // Five minutes with no reports and no checks; web is back first.
    travel(5).minutes();
    await report();
    travel(5).seconds();
    expect(await nodes().checkNodes()).toBe(0);
    expect((await remoteRow(b))!.state).toBe('serving');
    await reporting(60);
    expect(await nodes().checkNodes()).toBe(0);
    expect((await remoteRow(b))!.state).toBe('serving');
    await reporting(60);
    expect(await nodes().checkNodes()).toBe(1);
    expect((await remoteRow(b))!.state).toBe('lost');
});
