/** tests/Feature/DeployJobsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { fakeGateway, jobUpdate, ownerOf } from './AppsDeploy.helpers';

async function jobsMachine(version = '0.1.1-pre.51', docker = true): Promise<[Workspace, Machine]> {
    fakeGateway();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, facts: docker ? { docker_version: '27.1' } : [], inventory: { services: [] } })
        .save();

    return [workspace, machine];
}

test('a deploy the person stopped waiting on still records how it really ended', async () => {
    const [workspace, machine] = await jobsMachine();
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'running',
        log: ['building'],
        command: { timeout_secs: 1800, job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40) } },
    });

    (await actingAs(await ownerOf(workspace)).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${job.id}/abandon`)).assertOk();
    expect((await job.fresh())!.state).toBe('cancelled');
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/control') && (r.get('control') as Record<string, unknown>).type === 'cancel_job');

    // Word that's not the end is still ignored; the end isn't.
    await jobUpdate(machine.uid!, job.id, { state: 'running', log: ['still going'] });
    expect((await job.fresh())!.log).toEqual(['building']);
    await jobUpdate(machine.uid!, job.id, { state: 'succeeded', log: ['Health check passed'] });

    await job.refresh();
    expect(job.state).toBe('succeeded');
    expect(job.error).toBeNull();
    expect(job.log).toEqual(['building', 'Health check passed', 'The machine finished it after ServerOS stopped waiting: this is how it went.']);

    // A finished job is still final.
    await jobUpdate(machine.uid!, job.id, { state: 'failed' });
    expect((await job.fresh())!.state).toBe('succeeded');
});

test('a deploy that’s quiet but within its timeout keeps the app busy, so a retry waits', async () => {
    const [workspace, machine] = await jobsMachine();
    const owner = await ownerOf(workspace);
    const spec = { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40) };
    const failed = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'shop', state: 'failed', command: { job: spec } });
    const running = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'shop', state: 'running', command: { timeout_secs: 1800, job: spec } });
    await running.forceFill({ updated_at: now().subMinutes(15) }).saveQuietly();

    expect((await running.fresh())!.isStale()).toBe(false);
    (await actingAs(owner).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${failed.id}/retry`))
        .assertStatus(409)
        .assertJsonPath('error', 'shop is deploying now. Wait for it to finish first.');

    await running.forceFill({ updated_at: now().subMinutes(40) }).saveQuietly();
    expect((await running.fresh())!.isStale()).toBe(true);
    (await actingAs(owner).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${failed.id}/retry`)).assertAccepted();
});

test('Docker is installed from the dashboard on a daemon that can, and a deploy says so when it’s missing', async () => {
    const [workspace, machine] = await jobsMachine(undefined, false);
    const owner = await ownerOf(workspace);
    const base = workspace.url() + `/machines/${machine.id}`;

    (await actingAs(owner).postJson(base + '/deploy', { template: 'auto-build', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40) }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ docker: 'install it here first' });
    (await actingAs(owner).getJson(base + '/deploy/taken')).assertJsonPath('docker', { installed: false, canInstall: true });

    (await actingAs(owner).postJson(base + '/docker/install')).assertUnprocessable().assertJsonValidationErrors('confirm');
    const answer = (await actingAs(owner).postJson(base + '/docker/install', { confirm: true })).assertAccepted().assertJsonPath('kind', 'docker_install');
    const job = await DaemonJob.query().findOrFail(String(answer.json('jobId')));
    expect((job.command as Record<string, unknown>).job).toEqual({ type: 'docker_install' });
    expect((job.command as Record<string, unknown>).confirmed).toBe(true);
    expect(await Activity.query().where('action', 'machine.docker_install').count()).toBe(1);

    // Asking again while it runs gives the same job.
    (await actingAs(owner).postJson(base + '/docker/install', { confirm: true })).assertJsonPath('jobId', job.id);

    await jobUpdate(machine.uid!, job.id, { state: 'succeeded', result: { version: '27.3.1', installed: true } });
    expect((await machine.fresh())!.hasDocker()).toBe(true);
    expect(((await machine.fresh())!.facts as Record<string, unknown>).docker_version).toBe('27.3.1');
    (await actingAs(owner).getJson(base + '/docker/' + job.id)).assertJsonPath('installed', true).assertJsonPath('version', '27.3.1');
});

test('an older daemon can’t install Docker, and the deploy keeps saying how to by hand', async () => {
    const [workspace, machine] = await jobsMachine('0.1.1-pre.49', false);
    const owner = await ownerOf(workspace);
    const base = workspace.url() + `/machines/${machine.id}`;

    (await actingAs(owner).postJson(base + '/docker/install', { confirm: true })).assertStatus(409);
    (await actingAs(owner).postJson(base + '/deploy', { template: 'custom-dockerfile', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40) }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ form: 'get.docker.com' });
});
