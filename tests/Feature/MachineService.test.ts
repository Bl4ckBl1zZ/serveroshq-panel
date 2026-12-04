/** tests/Feature/MachineServiceTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { Machine } from '@/server/models/Machine';
import { McpToolCall } from '@/server/models/McpToolCall';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, travel, withHeaders, withoutDefer } from '@tests/harness';

type Bag = Record<string, unknown>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function serviceMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:abc123def456', name: 'serveros-cache-redis-1', kind: 'cache', manager: 'compose',
                status: 'running', ports: [6380], confidence: 90, origin: 'created', details: { managed: 'true', image: 'redis:7-alpine' } },
            { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd',
                status: 'running', ports: [80], confidence: 90, details: [] },
        ] },
        service_stats: { 'docker:abc123def456': { cpu: 1.5, memUsed: 9_000_000, memLimit: null, pids: 6, netRx: 0, netTx: 0, startedAt: 100, restarts: 0, at: 200 } },
    }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/services/`];
}

function lastRequest() {
    const requests = Http.recorded().map(([r]) => r).filter((r) => r.url().endsWith('/commands'));
    return requests[requests.length - 1];
}

function lastSentJob(): Bag {
    return (JSON.parse(lastRequest().body()) as { command: { job: Bag } }).command.job;
}

async function addService(machine: Machine, service: Bag, extra: Bag = {}): Promise<void> {
    const inventory = structuredClone(machine.inventory) as { services: Bag[] };
    inventory.services.push(service);
    await machine.forceFill({ inventory, ...extra }).save();
}

test('a service page shows the service, its stats and its history', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const at = now().getTimestamp();
    for (const [ts, cpu, rx] of [[at - 120, 1.0, 1000], [at - 60, 3.0, 3000], [at - 7200, 50.0, 9]]) {
        await ServiceSample.query().create({ machine_id: machine.id, service: 'docker:abc123def456', ts, cpu, mem_used: 100, net_rx: rx, net_tx: 0, pids: 6 });
    }

    (await actingAs(owner).get(`${url}docker:abc123def456`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/ServiceShow')
            .where('service.name', 'serveros-cache-redis-1')
            .where('service.managed', true)
            .where('service.container', true)
            .where('stats.pids', 6)
            .where('range', '1h')
            .has('history', 2)
            .where('history.1.cpu', 3)
            .where('history.1.rx', 33.3)
            .where('links', [])
            .etc());

    config({ 'daemon.local_node_port': '8088' });
    await machine.update({ ip_address: '127.0.0.1' });
    (await actingAs(owner).get(`${url}docker:abc123def456`))
        .assertInertia((page) => page.where('links', ['http://6380.localhost:8088']).etc());

    (await actingAs(owner).get(`${url}docker:nope`)).assertNotFound();
});

test('actions queue the matching daemon job for the service', async () => {
    const [workspace, , url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const actions = `${url}docker:abc123def456/actions`;

    (await actingAs(owner).postJson(actions, { action: 'restart' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_action', service: 'docker:abc123def456', action: 'restart' });

    (await actingAs(owner).postJson(actions, { action: 'logs', lines: 100 })).assertAccepted();
    expect(lastSentJob()).toMatchObject({ type: 'service_logs', lines: 100 });

    expect((await DaemonJob.query().where('service', 'docker:abc123def456').pluck<string>('kind')).sort()).toEqual(['service_action', 'service_logs']);
});

test('removing needs the name typed, and only works on containers', async () => {
    const [workspace, , url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const actions = `${url}docker:abc123def456/actions`;

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: 'wrong' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('confirm');

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: 'serveros-cache-redis-1', delete_data: true })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_remove', service: 'docker:abc123def456', delete_data: true, delete_adopted_volumes: false });
});

test('an adopted container can be removed, and deleting its volumes needs a second yes', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    await addService(machine, { key: 'docker:9f8e7d6c5b4a', name: '8f2c1d0e-wings', kind: 'other', manager: 'docker',
        status: 'exited', ports: [], confidence: 60, origin: 'discovered', details: { managed: 'true' } });
    const actions = `${url}docker:9f8e7d6c5b4a/actions`;

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: '8f2c1d0e-wings' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_remove', service: 'docker:9f8e7d6c5b4a', delete_data: false, delete_adopted_volumes: false });
    expect((await Activity.query().latest('id').first())!.meta).toMatchObject({ adopted: true });

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: '8f2c1d0e-wings', delete_data: true }))
        .assertUnprocessable()
        .assertJsonValidationErrors('delete_adopted_volumes');

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: '8f2c1d0e-wings', delete_data: true, delete_adopted_volumes: true })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_remove', service: 'docker:9f8e7d6c5b4a', delete_data: true, delete_adopted_volumes: true });
});

test('unmanaged services can only be adopted', async () => {
    const [workspace, , url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const actions = `${url}systemd:nginx.service/actions`;

    (await actingAs(owner).postJson(actions, { action: 'restart' })).assertStatus(409);
    (await actingAs(owner).postJson(actions, { action: 'logs' })).assertStatus(409);

    (await actingAs(owner).postJson(actions, { action: 'adopt' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'adopt', service: 'systemd:nginx.service', dry_run: false });
});

test('viewers can look but not act', async () => {
    const [workspace, , url] = await serviceMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).get(`${url}docker:abc123def456`)).assertOk();
    (await actingAs(viewer).postJson(`${url}docker:abc123def456/actions`, { action: 'stop' })).assertForbidden();
});

async function withTwoFactor(user: User): Promise<void> {
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);
}

test('the console needs two-factor on the account and a fresh code to unlock', async () => {
    const [workspace, , url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const exec = () => actingAs(owner).postJson(`${url}docker:abc123def456/actions`, { action: 'exec', command: 'redis-cli ping' });
    const unlock = `${workspace.url()}/console/unlock`;

    (await exec()).assertForbidden().assertJson({ code: 'two_factor_required' });
    (await actingAs(owner).postJson(unlock, { code: '123456' })).assertForbidden();

    await withTwoFactor(owner);

    (await exec()).assertStatus(423).assertJson({ code: 'console_locked' });
    (await actingAs(owner).postJson(unlock, { code: '000000' })).assertUnprocessable().assertJsonValidationErrors('code');

    (await actingAs(owner).postJson(unlock, { code: '123456' })).assertOk().assertJsonStructure(['unlockedUntil']);
    (await exec()).assertAccepted();
    expect(lastSentJob()).toMatchObject({ type: 'service_exec', command: 'redis-cli ping' });

    travel(ConsoleLock.MINUTES + 1).minutes();
    const machine = (await Machine.query().latest('id').first())!;
    await machine.forceFill({ last_seen_at: now() }).save();
    (await exec()).assertStatus(423);

    (await actingAs(owner).postJson(unlock, { code: '123456' })).assertOk();
    (await actingAs(owner).postJson(`${workspace.url()}/console/lock`)).assertOk();
    (await exec()).assertStatus(423);
});

test('repairing queues the job for adopted containers only, and goes in the activity', async () => {
    const [workspace, , url] = await serviceMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}docker:abc123def456/actions`, { action: 'repair' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_repair', service: 'docker:abc123def456' });
    expect((await Activity.query().latest('id').first())!.action).toBe('service.repair');

    (await actingAs(owner).postJson(`${url}systemd:nginx.service/actions`, { action: 'repair' })).assertStatus(409);
});

test('any container can show its docker inspect, adopted or not, once the daemon is new enough', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    await addService(machine, { key: 'docker:20953b51701d', name: 'shop-backend.1.q7o4n0hvag3okusmwldss5cel', kind: 'app', manager: 'docker',
        status: 'running', ports: [], confidence: 60, details: [] }, { daemon_version: '0.1.1-pre.15' });
    const actions = `${url}docker:20953b51701d/actions`;

    (await actingAs(owner).get(`${url}docker:20953b51701d`)).assertInertia((page) => page.where('inspect', null));
    await DaemonRelease.query().create({ version: '0.1.1-pre.16', channel: 'stable', arch: 'amd64', sha256: 'a'.repeat(64), signature: 'x' });
    (await actingAs(owner).get(`${url}docker:20953b51701d`)).assertInertia((page) => page.where('inspect.available', false));
    (await actingAs(owner).postJson(actions, { action: 'inspect' })).assertStatus(409);

    await machine.forceFill({ daemon_version: '0.1.1-pre.16' }).save();
    (await actingAs(owner).postJson(actions, { action: 'inspect' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'service_inspect', service: 'docker:20953b51701d' });

    expect(await Activity.query().where('action', 'like', 'service%').exists()).toBe(false);

    (await actingAs(owner).postJson(`${url}systemd:nginx.service/actions`, { action: 'inspect' })).assertStatus(409);
    (await actingAs(owner).get(`${url}systemd:nginx.service`)).assertInertia((page) => page.where('inspect', null));
});

test('removing a container ServerOS only found adopts it first, then removes it once that’s done', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    await addService(machine, { key: 'docker:1a2b3c4d5e6f', name: 'old-app', kind: 'app', manager: 'docker',
        status: 'running', ports: [], confidence: 60, origin: 'discovered', details: [] });

    (await actingAs(owner).postJson(`${url}docker:1a2b3c4d5e6f/actions`, { action: 'remove', confirm: 'old-app' })).assertAccepted();
    expect(lastSentJob()).toEqual({ type: 'adopt', service: 'docker:1a2b3c4d5e6f', dry_run: false });

    const adopt = await DaemonJob.query().where('kind', 'adopt').sole();
    withoutDefer();
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
        envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: adopt.id, state: 'succeeded' } }],
    })).assertOk();

    const remove = await DaemonJob.query().where('kind', 'service_remove').sole();
    expect((remove.command as { job: Bag }).job).toEqual({ type: 'service_remove', service: 'docker:1a2b3c4d5e6f', delete_data: false, delete_adopted_volumes: false });
    expect(remove.user_id).toBe(workspace.owner_id);
    expect((await adopt.fresh())!.attr('then')).toBeNull();
});

test('a systemd service can be removed once the daemon knows how, and its data never goes', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ daemon_version: '0.1.1-pre.16' }).save();

    (await actingAs(owner).get(`${url}systemd:nginx.service`)).assertInertia((page) => page.where('removable', false));
    (await actingAs(owner).postJson(`${url}systemd:nginx.service/actions`, { action: 'remove', confirm: 'nginx' })).assertStatus(409);

    await machine.forceFill({ daemon_version: '0.1.1-pre.17' }).save();
    (await actingAs(owner).get(`${url}systemd:nginx.service`)).assertInertia((page) => page.where('removable', true));
    (await actingAs(owner).postJson(`${url}systemd:nginx.service/actions`, { action: 'remove', confirm: 'nginx', delete_data: true })).assertAccepted();

    expect(lastSentJob().type).toBe('adopt');
    expect(((await DaemonJob.query().where('kind', 'adopt').sole()).attr('then') as Bag).job)
        .toEqual({ type: 'service_remove', service: 'systemd:nginx.service', delete_data: false, delete_adopted_volumes: false });
});

test('a job an MCP call queues carries the call, to the daemon and back to the call log', async () => {
    const [workspace, machine] = await serviceMachine();

    expect((await mcpCall(workspace, await mcpKey(workspace), 'restart_service', { machine: machine.name, service: 'docker:abc123def456' })).error).toBe(false);

    const call = await McpToolCall.query().where('tool', 'restart_service').sole();
    const job = await DaemonJob.query().where('kind', 'service_action').sole();
    const sent = (JSON.parse(lastRequest().body()) as { command: { actor: Bag } }).command.actor;

    expect(call.call_id).not.toBeNull();
    expect(job.mcp_call_id).toBe(call.call_id);
    expect(sent).toMatchObject({ kind: 'user', via: 'mcp', tool: 'restart_service', call: call.call_id });
});

test('a failed console command’s output stays hidden too', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'service_exec', service: 'docker:abc123def456', state: 'failed',
        command: { job: { type: 'service_exec', service: 'docker:abc123def456', command: 'cat .env' } },
        log: [], error: { phase: 'exec', message: 'exited 1', output_tail: ['SECRET=hunter2', 'error: no space left on device'] },
    });
    const machinePage = `${workspace.url()}/machines/${machine.id}`;

    for (const page of [machinePage, `${url}docker:abc123def456`]) {
        (await actingAs(viewer).get(page))
            .assertDontSee('hunter2')
            .assertInertia((p) => p.where('jobs.0.error.message', 'exited 1').missing('jobs.0.error.output_tail'));

        (await actingAs(owner).get(page))
            .assertInertia((p) => p.where('jobs.0.error.output_tail.0', 'SECRET=hunter2'));
    }

    (await actingAs(owner).get(machinePage)).assertInertia((p) => p.where('jobs.0.explanation', null));
});

test('console commands and their output reach only people who manage machines', async () => {
    const [workspace, machine, url] = await serviceMachine();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'service_exec', service: 'docker:abc123def456', state: 'succeeded',
        command: { job: { type: 'service_exec', service: 'docker:abc123def456', command: 'cat .env' } },
        log: ['$ cat .env', 'SECRET=hunter2'], result: { exit_code: 0, stdout: 'SECRET=hunter2' },
    });
    const machinePage = `${workspace.url()}/machines/${machine.id}`;

    for (const page of [machinePage, `${url}docker:abc123def456`]) {
        (await actingAs(viewer).get(page))
            .assertDontSee('hunter2')
            .assertInertia((p) => p
                .where('jobs.0.kind', 'service_exec')
                .where('jobs.0.state', 'succeeded')
                .where('jobs.0.command', null)
                .where('jobs.0.log', [])
                .where('jobs.0.result', null));

        (await actingAs(owner).get(page))
            .assertInertia((p) => p
                .where('jobs.0.command', 'cat .env')
                .where('jobs.0.result.stdout', 'SECRET=hunter2'));
    }
});
