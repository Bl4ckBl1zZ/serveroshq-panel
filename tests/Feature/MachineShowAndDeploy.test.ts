/** tests/Feature/MachineShowAndDeployTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson } from '@tests/harness';

function machineUrl(workspace: Workspace, machine: Machine): string {
    return `${workspace.url()}/machines/${machine.id}`;
}

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

const fresh = async (job: DaemonJob): Promise<DaemonJob> => (await job.fresh())!;

test('a member can open only a machine in their workspace and inspect its inventory', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                services: [{ key: 'manual:web', name: 'Web', kind: 'app', manager: 'manual', status: 'running', ports: [8080], confidence: 80 }],
                listeners: [{ proto: 'tcp', address: '0.0.0.0', port: 8080, pid: 10, exe: '/usr/bin/python3' }],
            },
        })
        .save();
    const other = await MachineFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(machineUrl(workspace, machine)))
        .assertOk()
        .assertInertia((page) => page.component('workspace/MachineShow').where('machine.id', machine.id).where('machine.inventory.listeners.0.port', 8080).has('jobs', 0).etc());
    (await actingAs(owner).get(machineUrl(workspace, other))).assertNotFound();
});

test('deploy is permission checked, queued through the gateway, and updated by daemon events', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const payload = {
        service: 'my-app',
        repo: 'https://github.com/example/my-app.git',
        commit: 'a'.repeat(40),
        port: 8080,
        health_path: '/health',
        domain: 'app.example.com',
    };

    (await actingAs(viewer).postJson(`${machineUrl(workspace, machine)}/deploy`, payload)).assertForbidden();
    (await actingAs(await ownerOf(workspace)).postJson(`${machineUrl(workspace, machine)}/deploy`, payload)).assertAccepted();

    const job = await DaemonJob.query().where('machine_id', machine.id).firstOrFail();
    expect(job.state).toBe('queued');
    Http.assertSentCount(2);
    Http.assertSent(
        (request: ClientRequest) =>
            request.url().endsWith('/commands') && request.get('id') === job.id && request.get('command').job.type === 'deploy' && request.get('command').job.port === 8080,
    );

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            {
                envelopes: [
                    {
                        v: 1,
                        kind: 'job_update',
                        payload: {
                            job_id: job.id,
                            state: 'succeeded',
                            phase: 'verify',
                            progress: 100,
                            log: ['Health check passed'],
                            result: { container: 'serveros-my-app', port: 30000 },
                        },
                    },
                ],
            },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
    expect((await fresh(job)).state).toBe('succeeded');
    expect((await fresh(job)).log).toEqual(['Health check passed']);
});

test('offline machines cannot deploy and bad repository or commit values are rejected', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const payload = { service: 'app', repo: 'https://github.com/example/app.git', commit: 'a'.repeat(40), port: 80, health_path: '/', domain: null };
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${machineUrl(workspace, machine)}/deploy`, payload)).assertStatus(409);
    await machine.forceFill({ last_seen_at: now() }).save();
    (await actingAs(owner).postJson(`${machineUrl(workspace, machine)}/deploy`, { ...payload, repo: 'https://user:pass@example.com/repo.git' })).assertUnprocessable();
    (await actingAs(owner).postJson(`${machineUrl(workspace, machine)}/deploy`, { ...payload, commit: 'not a ref!' })).assertUnprocessable();
    Http.assertNothingSent();
});

test('a deploy without a commit takes the default branch’s latest, and a branch takes its own', async () => {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.github.token': null,
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/example/my-app': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/example/my-app/commits/main': Http.response({ sha: 'B'.repeat(40) }),
        'api.github.com/repos/example/my-app/commits/release%2F2': Http.response({ sha: 'c'.repeat(40) }),
    });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const url = `${machineUrl(workspace, machine)}/deploy`;
    const payload = { service: 'my-app', repo: 'https://github.com/example/my-app.git', port: 8080, health_path: '/' };
    const sentCommit = () => {
        const commands = Http.recorded()
            .map(([request]) => request)
            .filter((request) => request.url().endsWith('/commands'));
        return commands[commands.length - 1].get('command').job.commit;
    };
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, payload)).assertAccepted().assertJsonPath('commit', 'b'.repeat(40));
    expect(sentCommit()).toBe('b'.repeat(40));

    (await actingAs(owner).postJson(url, { ...payload, commit: 'release/2' })).assertAccepted().assertJsonPath('commit', 'c'.repeat(40));
    expect(sentCommit()).toBe('c'.repeat(40));

    (await actingAs(owner).postJson(url, { ...payload, commit: 'gone' })).assertUnprocessable().assertJsonValidationErrors(['commit']);

    const sent = Http.recorded().length;
    (await actingAs(owner).postJson(url, { ...payload, wildcard: true })).assertUnprocessable().assertJsonValidationErrors(['wildcard']);
    expect(Http.recorded()).toHaveLength(sent);
});

test('a removed service leaves the inventory at once, with the rest of its Compose project', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const container = (id: string, project: string | null) => ({
        key: `docker:${id}`,
        name: id,
        kind: 'app',
        manager: 'docker',
        status: 'running',
        ports: [],
        confidence: 90,
        details: Object.fromEntries(Object.entries({ managed: 'true', compose_project: project }).filter(([, v]) => v !== null && v !== '')),
    });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [container('aaa', 'serveros-blog'), container('bbb', 'serveros-blog'), container('ccc', 'serveros-shop'), container('ddd', null)],
            },
        })
        .save();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'service_remove', service: 'docker:aaa', state: 'running', command: [] });

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', result: { removed: 2, volumes_deleted: 0 } } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    await machine.refresh();
    expect((machine.inventory!.services as Record<string, unknown>[]).map((s) => s.key)).toEqual(['docker:ccc', 'docker:ddd']);
    expect(machine.services_count).toBe(2);
});

test('an adopted service is managed at once, not after the rescan', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web', manager: 'systemd', status: 'running', ports: [80], confidence: 90, details: { unit: 'nginx.service' } },
                    { key: 'systemd:redis.service', name: 'redis.service', kind: 'cache', manager: 'systemd', status: 'running', ports: [], confidence: 90, details: [] },
                ],
            },
        })
        .save();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'adopt', service: 'systemd:nginx.service', state: 'running', command: [] });

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    await machine.refresh();
    const services = Object.fromEntries((machine.inventory!.services as Record<string, unknown>[]).map((s) => [s.key as string, s]));
    expect(services['systemd:nginx.service'].details).toEqual({ unit: 'nginx.service', managed: 'true' });
    expect(services['systemd:redis.service'].details).toEqual([]);
});

test('a finished deploy asks the daemon to rescan, so the services list catches up', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'stats',
        state: 'running',
        command: [],
    });

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    const rescan = await DaemonJob.query().where('kind', 'discover').sole();
    expect(rescan.machine_id).toBe(machine.id);
    Http.assertSent((request: ClientRequest) => request.url().endsWith('/commands') && JSON.stringify(request.get('command').job) === JSON.stringify({ type: 'discover' }));

    (await actingAs(await ownerOf(workspace)).get(machineUrl(workspace, machine))).assertInertia((page) => page.has('jobs', 1).where('jobs.0.id', job.id));
});

async function finishRescanJob(machine: Machine, job: DaemonJob, extra: unknown[] = []): Promise<void> {
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } }, ...extra] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

async function rescanMachine(): Promise<[Workspace, Machine]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine];
}

test('a job with no person behind it, from a workflow say, still gets its rescan', async () => {
    const [workspace, machine] = await rescanMachine();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, user_id: null, kind: 'service_action', service: 'docker:web', state: 'running', command: [] });

    await finishRescanJob(machine, job);

    expect((await DaemonJob.query().where('kind', 'discover').sole()).user_id).toBe(workspace.owner_id);
    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
});

test('a rescan that can’t be sent now goes out when the machine next reports in', async () => {
    const [workspace, machine] = await rescanMachine();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state: 'running', command: [] });

    config({ 'daemon.commands_enabled': false });
    await finishRescanJob(machine, job);
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(0);
    expect((await machine.fresh())!.rescan_wanted_at).not.toBeNull();

    config({ 'daemon.commands_enabled': true });
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'heartbeat', payload: { daemon_version: 'v0.1.1-pre.6' } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(1);
    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
});

test('a scan that comes in meanwhile, or an hour passing, settles a wanted rescan', () => scanSettlesWantedRescan());

export async function scanSettlesWantedRescan(): Promise<void> {
    const [, machine] = await rescanMachine();
    await machine.forceFill({ rescan_wanted_at: now() }).save();

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'inventory', payload: { scanned_at: now().getTimestamp(), services: [], listeners: [] } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(0);

    await machine.forceFill({ rescan_wanted_at: now().subHours(2) }).save();
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'heartbeat', payload: { daemon_version: 'v0.1.1-pre.6' } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
    expect((await machine.fresh())!.rescan_wanted_at).toBeNull();
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(0);
}
