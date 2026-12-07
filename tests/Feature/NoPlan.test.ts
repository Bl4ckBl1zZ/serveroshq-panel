/** tests/Feature/NoPlanTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

async function noPlanMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await workspace.forceFill({ plan: null, billing_interval: null, trial_ends_at: now().subDay() }).save();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:aaa111aaa111', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90, details: { managed: 'true' } }],
            },
        })
        .save();

    return [workspace, machine, workspace.url() + '/machines/' + machine.id];
}

test('without a plan, deploys and the console are refused but starting and stopping still work', async () => {
    config({ 'serveros.hard_paywall': false });
    const [workspace, , url] = await noPlanMachine();
    const owner = (await workspace.related<User>('owner'))!;

    (await actingAs(owner).postJson(url + '/deploy', { template: 'postgres', service: 'db' }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('Deploys need a plan'));

    (await actingAs(owner).postJson(url + '/services/docker:aaa111aaa111/actions', { action: 'restart' })).assertAccepted();

    expect(await DaemonJob.query().pluck('kind')).toEqual(['service_action']);
});

test('the queue itself refuses deploys, rollbacks and commands without a plan', async () => {
    const [workspace, created] = await noPlanMachine();
    const machine = (await created.fresh())!;
    const queue = DaemonJobQueue.make();
    const owner = (await workspace.related<User>('owner'))!;

    for (const kind of ['deploy', 'rollback', 'service_exec']) {
        const attempt = queue.queue(machine, owner, kind, { type: kind }, 'shop');
        await expect(attempt).rejects.toBeInstanceOf(RuntimeException);
        await expect(attempt).rejects.toThrow('need');
    }
    expect(await queue.unavailable(machine, 'service_exec')).toContain('The console needs a plan');
    expect(await queue.unavailable(machine, 'database_query')).toContain('The Database tab needs a plan');
    expect(await queue.unavailable(machine, 'service_action')).toBeNull();
    expect(await queue.unavailable(machine)).toBeNull();
    expect(await DaemonJob.query().count()).toBe(0);

    await workspace.forceFill({ plan: 'pro', billing_interval: 'monthly' }).save();
    expect(await queue.unavailable((await machine.fresh())!, 'deploy')).toBeNull();
});
