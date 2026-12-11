/** tests/Feature/RemoveFailedAppTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, config, freezeTime, mcpCall, mcpKey, travel, travelTo } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

/** An app whose only deploy failed, and its actions address. */
async function neverRanApp(state = 'failed'): Promise<[Workspace, Machine, string]> {
    fakeGateway({ '*': Http.response(null, 404) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.58',
            inventory: { services: [] },
            app_settings: { shop: { branch: 'main', snapshot_before: false } },
        })
        .save();

    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state,
        phase: 'health',
        finished_at: state === 'failed' ? now().subMinute() : null,
        created_at: now().subMinutes(2),
        error: state === 'failed' ? { phase: 'health', message: 'the health check failed: nothing is accepting connections on port 3000' } : null,
        command: {
            timeout_secs: 1800,
            job: {
                type: 'deploy',
                service: 'shop',
                repo: 'https://github.com/acme/shop',
                commit: 'a'.repeat(40),
                dockerfile: 'Dockerfile',
                files: [],
                domains: [],
                port: 3000,
                env: [],
                health: { path: '/', expected_status: 200, timeout_secs: 30, retries: 5 },
            },
        },
    });

    return [workspace, machine, workspace.url(`/machines/${machine.id}/services/app:shop/actions`)];
}

const commandSent = (request: ClientRequest): boolean => request.url().endsWith('/commands');

test('an app that never ran can be removed from its page, and its page and settings go', async () => {
    const [workspace, machine, actions] = await neverRanApp();
    const owner = await ownerOf(workspace);
    await AppScalingEvent.query().create({ machine_id: machine.id, service: 'shop', action: 'hold', from_replicas: 1, to_replicas: 1, reason: 'Holding steady.' });
    const page = workspace.url(`/machines/${machine.id}/services/app:shop`);

    (await actingAs(owner).get(page)).assertOk().assertInertia((p: AssertableInertia) => p.where('service.missing', true).where('removable', true));

    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: 'wrong' })).assertStatus(422);
    (await actingAs(owner).postJson(actions, { action: 'remove', confirm: 'shop' })).assertOk().assertJson({ removed: true });

    // Nothing was sent to the machine: there's nothing of it there.
    Http.assertNotSent(commandSent);
    await machine.refresh();
    expect(await AppDeploys.current(machine, 'shop')).toBeNull();
    expect(await AppDeploys.spec(machine, 'shop')).toBeNull();
    expect(Object.keys((machine.app_settings as Record<string, object>).shop)).toEqual(['removed_after']);
    expect(await AppScalingEvent.query().where('service', 'shop').exists()).toBe(false);
    (await actingAs(owner).get(page)).assertNotFound();
});

test('deploying the same name again after removing it starts fresh', async () => {
    const [workspace, machine, actions] = await neverRanApp();
    (await actingAs(await ownerOf(workspace)).postJson(actions, { action: 'remove', confirm: 'shop' })).assertOk();

    travel(5).seconds();
    const again = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'queued',
        command: { timeout_secs: 1800, job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40) } },
    });

    expect((await AppDeploys.current(await machine.refresh(), 'shop'))?.id).toBe(again.id);
});

test('an app that never ran can’t be removed while its first deploy is still going', async () => {
    const [workspace, machine, actions] = await neverRanApp('running');

    (await actingAs(await ownerOf(workspace)).postJson(actions, { action: 'remove', confirm: 'shop' }))
        .assertStatus(409)
        .assertJsonPath('error', 'It’s deploying now. Cancel the deploy, or wait for it to finish, then remove it.');
    expect(await AppDeploys.current(await machine.refresh(), 'shop')).not.toBeNull();
});

test('remove_service removes an app that never ran by its name, after a confirm', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ServiceTools', 'App\\Mcp\\Tools\\DeployTools'] });
    const [workspace, machine] = await neverRanApp();
    const key = await mcpKey(workspace);

    const unconfirmed = await mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: 'shop', confirm: 'nope' });
    expect(unconfirmed.error).toBe(true);
    expect(await AppDeploys.current(await machine.refresh(), 'shop')).not.toBeNull();

    const removed = await mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: 'app:shop', confirm: 'shop' });
    expect(removed.error).toBe(false);
    expect((removed.data as Record<string, unknown>).removed).toBe(true);
    expect(await AppDeploys.current(await machine.refresh(), 'shop')).toBeNull();
});

test('an app refused and removed within the same second stays removed', async () => {
    const [workspace, machine, actions] = await neverRanApp();
    const second = Math.floor(freezeTime().getTime() / 1000) * 1000;
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'refused',
        created_at: new Date(second + 900),
        finished_at: now(),
        command: { timeout_secs: 1800, job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'c'.repeat(40) } },
    });
    travelTo(second + 100);

    (await actingAs(await ownerOf(workspace)).postJson(actions, { action: 'remove', confirm: 'shop' })).assertOk();

    expect(await AppDeploys.current(await machine.refresh(), 'shop')).toBeNull();
});

test('removing an app that never ran cancels push deploys held for it, so none starts later', async () => {
    const [workspace, machine, actions] = await neverRanApp();
    const held = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'queued',
        held: true,
        trigger: 'push',
        command: { timeout_secs: 1800, job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40) } },
    });

    (await actingAs(await ownerOf(workspace)).postJson(actions, { action: 'remove', confirm: 'shop' })).assertOk();

    await held.refresh();
    expect(held.state).toBe('cancelled');
    expect(held.held).toBe(false);
    expect(await AppDeploys.current(await machine.refresh(), 'shop')).toBeNull();
    Http.assertNotSent(commandSent);
});

test('an app that never ran can be removed while its machine is offline', async () => {
    const [workspace, machine, actions] = await neverRanApp();
    await machine.forceFill({ last_seen_at: now().subDay() }).save();

    (await actingAs(await ownerOf(workspace)).postJson(actions, { action: 'remove', confirm: 'shop' })).assertOk();

    expect(await AppDeploys.current(await machine.refresh(), 'shop')).toBeNull();
});
