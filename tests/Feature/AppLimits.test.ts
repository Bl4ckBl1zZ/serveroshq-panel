/** tests/Feature/AppLimitsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppLimits } from '@/server/support/Deploys/AppLimits';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey } from '@tests/harness';
import { fakeGateway, ownerOf, sentJobs as sentDeploys } from './AppsDeploy.helpers';

async function limitedApp(version = '0.1.1-pre.46', job: Record<string, unknown> = {}): Promise<[Workspace, Machine, string, DaemonJob]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, facts: { cpu_cores: 4, memory_bytes: 8 * 1024 ** 3 } }).save();

    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), port: 3000, env: [], domains: [], ...job } },
    });
    await live.forceFill({ created_at: now().subHour() }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/apps/shop/limits`, live];
}

test('limits are saved from the app page and the app deploys again with them', async () => {
    const [workspace, machine, url] = await limitedApp();
    const owner = await ownerOf(workspace);

    const jobId = (await actingAs(owner).putJson(url, { cpus: 0.5, memory_mb: 512 })).assertOk().assertJsonPath('limits', { cpus: 0.5, memoryMb: 512 }).json('jobId') as string;

    expect(((await DaemonJob.query().find(jobId))!.command as { job: Record<string, unknown> }).job.limits).toEqual({ cpu_millis: 500, memory_mb: 512 });
    expect(sentDeploys()[0].limits).toEqual({ cpu_millis: 500, memory_mb: 512 });
    expect(sentDeploys()[0].commit).toBe('a'.repeat(40));
    const line = ActivityLine.describe(await Activity.query().where('action', 'app.limits').sole(), false);
    expect(line.verb).toBe('limited');
    expect(line.after).toBe('to 0.5 CPUs, 512 MB');

    // Saving the same again doesn't deploy.
    (await actingAs(owner).putJson(url, { cpus: 0.5, memory_mb: 512 })).assertOk().assertJsonPath('jobId', null);
    expect(sentDeploys()).toHaveLength(1);

    // Every later deploy carries them, and taking them off takes them off the next one.
    await DaemonJobQueue.make().deploy((await machine.fresh())!, owner, { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40) });
    expect(sentDeploys()[1].limits).toEqual({ cpu_millis: 500, memory_mb: 512 });

    (await actingAs(owner).putJson(url, { cpus: null, memory_mb: null })).assertOk().assertJsonPath('limits', null);
    expect(sentDeploys()[2]).not.toHaveProperty('limits');
    expect(((await machine.fresh())!.app_settings as Record<string, Record<string, unknown>>).shop ?? {}).not.toHaveProperty('limits');
});

test('limits are checked against what the machine has', async () => {
    const [workspace, , url] = await limitedApp();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(url, { cpus: 6, memory_mb: null })).assertUnprocessable().assertJsonValidationErrors({ cpus: 'web-1 has 4 CPUs, so the limit can’t be more.' });
    (await actingAs(owner).putJson(url, { cpus: null, memory_mb: 9000 })).assertUnprocessable().assertJsonValidationErrors({ memory_mb: 'web-1 has 8192 MB of memory, so the limit can’t be more.' });
    (await actingAs(owner).putJson(url, { cpus: 0, memory_mb: 16 })).assertUnprocessable().assertJsonValidationErrors(['cpus', 'memory_mb']);
    (await actingAs(owner).putJson(url, { cpus: 'lots', memory_mb: null })).assertUnprocessable().assertJsonValidationErrors('cpus');

    expect(sentDeploys()).toEqual([]);
});

test('an older daemon, or a Compose app, can’t take limits, and none are sent to it', async () => {
    let [workspace, machine, url] = await limitedApp('0.1.1-pre.45');
    (await actingAs(await ownerOf(workspace)).putJson(url, { cpus: 1, memory_mb: null }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ limits: 'web-1’s daemon is too old to limit an app’s CPU and memory. It updates itself, or run “sudo serverosd update” on the server.' });

    // Saved while it was up to date, then deployed by an older daemon: left off.
    await AppLimits.store(machine, 'shop', { cpus: 1.0, memory_mb: null });
    await DaemonJobQueue.make().deploy((await machine.fresh())!, await ownerOf(workspace), {
        type: 'deploy',
        service: 'shop',
        repo: 'https://github.com/acme/shop',
        commit: 'b'.repeat(40),
        limits: { cpu_millis: 1000 },
    });
    expect(sentDeploys()[0]).not.toHaveProperty('limits');

    [workspace, machine, url] = await limitedApp(undefined, { compose_file: 'compose.yaml' });
    (await actingAs(await ownerOf(workspace)).putJson(url, { cpus: 1, memory_mb: null })).assertUnprocessable().assertJsonValidationErrors('limits');
});

test('people who can’t manage machines can’t change limits', async () => {
    const [workspace, , url] = await limitedApp();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).putJson(url, { cpus: 1, memory_mb: null })).assertForbidden();
});

test('MCP sets limits, and get_app shows them as set and as applied', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\DeployTools'] });
    const [workspace, machine, , live] = await limitedApp();
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', limits: { cpus: 2, memory_mb: 1024 } });
    expect(result.error, result.text).toBe(false);
    expect((result.data as Record<string, unknown>).limits).toEqual({ cpus: 2, memoryMb: 1024 });
    expect(sentDeploys()[0].limits).toEqual({ cpu_millis: 2000, memory_mb: 1024 });

    // One left out stays; a machine's daemon reports what it applied. A
    // change waits for the deploy before it to finish.
    expect((await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', limits: { memory_mb: 2048 } })).text).toContain('deploying now');
    await DaemonJob.query().where('state', 'queued').update({ state: 'failed' });
    await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', limits: { memory_mb: 2048 } });
    expect(AppLimits.setting((await machine.fresh())!, 'shop')).toEqual({ cpus: 2.0, memoryMb: 2048 });
    expect((await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', limits: { cpus: 64 } })).text).toContain('web-1 has 4 CPUs');

    await live.forceFill({ result: { limits: { cpu_millis: 2000, memory_mb: 2048 } } }).save();
    const app = await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'shop' });
    expect((app.data as Record<string, unknown>).limits).toEqual({
        setting: { cpus: 2, memoryMb: 2048 },
        applied: { cpus: 2, memoryMb: 2048 },
        unavailable: null,
        max: { cpus: 4, memoryMb: 8192 },
    });
});

test('the app page shows the limits the container runs with beside its usage', async () => {
    const [workspace, machine, , live] = await limitedApp();
    await machine
        .forceFill({
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:abc123def456', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', manager: 'docker', status: 'running', ports: [], origin: 'created', details: { managed: 'true' } }],
            },
        })
        .save();
    await AppLimits.store(machine, 'shop', { cpus: 1.0, memory_mb: 256 });
    await live.forceFill({ result: { limits: { cpu_millis: 500 } } }).save();

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/machines/' + machine.id + '/services/app:shop')).assertInertia((page) =>
        page
            .where('app.limits.setting', { cpus: 1, memoryMb: 256 })
            .where('app.limits.applied', { cpus: 0.5, memoryMb: null })
            .where('app.limits.unavailable', null)
            .where('app.limits.max', { cpus: 4, memoryMb: 8192 }),
    );
});
