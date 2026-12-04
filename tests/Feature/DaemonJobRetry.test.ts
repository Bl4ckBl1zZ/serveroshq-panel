/** tests/Feature/DaemonJobRetryTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, travel } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function retryMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, workspace.url() + '/machines/' + machine.id];
}

async function fresh(job: DaemonJob): Promise<DaemonJob> {
    return (await job.fresh())!;
}

test('a deploy keeps its command encrypted and a retry sends it again unchanged', async () => {
    const [workspace, machine, url] = await retryMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url + '/deploy', { template: 'postgres', service: 'db' })).assertAccepted();

    const first = await DaemonJob.query().where('machine_id', machine.id).firstOrFail();
    const password = (first.command as { job: { env: Record<string, string> } }).job.env.POSTGRES_PASSWORD;

    expect(String(first.getRawOriginal('command'))).not.toContain(password);
    expect(first.toArray()).not.toHaveProperty('command');

    await first.forceFill({ state: 'failed', finished_at: now() }).save();

    const retryId = (await actingAs(owner).postJson(url + '/jobs/' + first.id + '/retry')).assertAccepted().json('jobId');

    expect(retryId).not.toBe(first.id);

    const sent = Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => JSON.parse(request.body()) as { id: string; command: { job: { env: Record<string, string> } } });

    expect(sent).toHaveLength(2);
    expect(sent[1].id).toBe(retryId);
    expect(sent[1].command.job.env.POSTGRES_PASSWORD).toBe(password);
});

test('running deploys can only be retried once they have been quiet for longer than their timeout', async () => {
    const [workspace, machine, url] = await retryMachine();
    const owner = await ownerOf(workspace);

    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'web',
        state: 'running',
        log: [],
        command: { timeout_secs: 1800, job: { type: 'deploy', service: 'web' } },
    });

    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/retry')).assertStatus(409);

    // A long build step can say nothing for a while: that's not stuck yet.
    travel(DaemonJob.STALE_AFTER_MINUTES + 1).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    expect((await fresh(job)).isStale()).toBe(false);
    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/retry')).assertStatus(409);

    travel(25).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();

    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/retry')).assertAccepted();
    expect((await fresh(job)).state).toBe('cancelled');
});

test('stopping waiting marks a stuck job cancelled and asks the machine to cancel it', async () => {
    const [workspace, machine, url] = await retryMachine();
    const owner = await ownerOf(workspace);

    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'redis', state: 'queued', log: [] });

    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/retry')).assertUnprocessable();

    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/abandon')).assertOk();

    expect((await fresh(job)).state).toBe('cancelled');
    expect(((await fresh(job)).error as Record<string, unknown>).message).toBe(DaemonJob.STOPPED);
    expect((await fresh(job)).stoppedWaiting()).toBe(true);
    expect((await Activity.query().sole()).only(['action', 'subject', 'meta'])).toEqual({ action: 'job.abandon', subject: 'redis', meta: { kind: 'deploy' } });
    Http.assertSentCount(1);
    Http.assertSent(
        (request) =>
            request.url().endsWith('/control') &&
            JSON.stringify(request.data().control) === JSON.stringify({ type: 'cancel_job', job_id: job.id }),
    );

    (await actingAs(owner).postJson(url + '/jobs/' + job.id + '/abandon')).assertStatus(409);
});

test('only machine managers can retry, and only jobs on that machine', async () => {
    const [workspace, machine, url] = await retryMachine();
    const owner = await ownerOf(workspace);
    const other = await MachineFactory.new().create();
    const foreign = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: other.id, kind: 'deploy', service: 'x', state: 'failed', log: [] });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(owner).postJson(url + '/jobs/' + foreign.id + '/retry')).assertNotFound();
    (await actingAs(viewer).postJson(url + '/jobs/' + foreign.id + '/abandon')).assertNotFound();

    const mine = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'y', state: 'queued', log: [] });
    (await actingAs(viewer).postJson(url + '/jobs/' + mine.id + '/abandon')).assertForbidden();
});

test('job updates add to the log, and every daemon state is understood', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'web', state: 'queued', log: [] });
    const ingest = async (payload: Record<string, unknown>) =>
        (
            await postJson(
                '/api/gateway/machines/' + machine.uid + '/ingest',
                { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, ...payload } }] },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await ingest({ state: 'accepted' });
    expect((await fresh(job)).state).toBe('queued');

    await ingest({ state: 'running', phase: 'fetch', progress: 15, log: ['cloning'] });
    await ingest({ state: 'running', phase: 'build', progress: 40, log: [] });
    await ingest({ state: 'running', log: ['step 1/4', 'step 2/4'] });
    await ingest({ state: 'timed_out', log: [] });

    await job.refresh();
    expect(job.log).toEqual(['cloning', 'step 1/4', 'step 2/4']);
    expect(job.phase).toBe('build');
    expect(job.state).toBe('timed_out');
    expect(job.finished_at).not.toBeNull();

    await ingest({ state: 'running', log: ['late'] });
    expect((await fresh(job)).log).toHaveLength(3);
});

test('per-service telemetry is kept as the latest snapshot for each service', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const send = async (samples: Record<string, unknown>[]) =>
        (
            await postJson(
                '/api/gateway/machines/' + machine.uid + '/ingest',
                { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples } }] },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await send([
        { ts: 100, service: null, cpu_percent: 40.4, mem_used: 2147483648 },
        { ts: 100, service: 'docker:abc123def456', cpu_percent: 3.21, mem_used: 9961472, mem_total: 8_000_000_000, process_count: 6, started_at: 90, restarts: 1 },
        { ts: 100, service: 'systemd:nginx.service', cpu_percent: 0.5, mem_used: 1000, process_count: 2 },
    ]);

    await machine.refresh();
    expect(machine.cpu_percent).toBe(40);
    expect(Object.keys(machine.service_stats ?? {})).toEqual(expect.arrayContaining(['docker:abc123def456', 'systemd:nginx.service']));
    expect((machine.service_stats as Record<string, unknown>)['docker:abc123def456']).toMatchObject({ cpu: 3.21, memUsed: 9961472, pids: 6, startedAt: 90, restarts: 1 });

    await send([{ ts: 200, service: null, cpu_percent: 10 }]);
    expect(Object.keys((await machine.fresh())!.service_stats ?? {})).toHaveLength(2);

    await send([{ ts: 300, service: 'systemd:nginx.service', cpu_percent: 1 }]);
    const stats = (await machine.fresh())!.service_stats ?? {};
    expect(Object.keys(stats)).toHaveLength(1);
    expect(stats).toHaveProperty(['systemd:nginx.service']);
});
