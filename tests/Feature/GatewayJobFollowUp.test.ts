/** tests/Feature/GatewayJobFollowUpTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, withHeaders } from '@tests/harness';

async function followUpJob(): Promise<[Machine, DaemonJob]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    // A job with a follow-up the panel queues once the machine says it worked.
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'service_exec', service: 'docker:shop',
        state: 'running', command: { job: { type: 'service_exec' } }, then: { kind: 'discover', job: { type: 'discover' }, service: null },
    });

    return [machine, job];
}

test('a finished job’s follow-up goes out when the whole report is taken', async () => {
    const [machine, job] = await followUpJob();

    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [
        { v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } },
    ] })).assertOk();

    expect((await job.fresh())?.attr('then') ?? null).toBeNull();
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(1);
});

test('a finished job’s follow-up still goes out when something later in the same report is refused', async () => {
    const [machine, job] = await followUpJob();

    // The job is saved as done before the inventory is refused, and the machine doesn't send a report the panel turned down
    // again: what follows the job has to go now, or it never does.
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [
        { v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } },
        { v: 1, kind: 'inventory', payload: { services: 'not a list' } },
    ] })).assertUnprocessable();

    expect((await job.fresh())?.state).toBe('succeeded');
    expect((await job.fresh())?.attr('then') ?? null).toBeNull();
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(1);
});
