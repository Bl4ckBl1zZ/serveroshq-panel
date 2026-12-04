/** tests/Feature/DeployKeyTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest } from '@tests/harness';
import { fakeGateway, ownerOf, sentJobs } from './AppsDeploy.helpers';

beforeEach(() => {
    fakeGateway({}, { 'daemon.short_job_wait_secs': 0 });
});

async function keyMachine(daemon = '0.1.1-pre.45'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: daemon, facts: { docker_version: '27.0.1' } }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/deploy`];
}

test('the machine makes a deploy key for the app and the dialog reads it back', async () => {
    const [workspace, , url] = await keyMachine();
    const owner = await ownerOf(workspace);

    const answer = (await actingAs(owner).postJson(`${url}/key`, { service: 'shop' })).assertOk().json() as Record<string, string>;
    expect(answer.state).toBe('queued');
    expect(sentJobs()).toEqual([{ type: 'deploy_key', service: 'shop' }]);

    await (await DaemonJob.query().findOrFail(answer.jobId)).forceFill({ state: 'succeeded', result: { public_key: 'ssh-ed25519 AAAA serveros-shop' } }).save();
    (await actingAs(owner).getJson(`${url}/jobs/${answer.jobId}`)).assertOk().assertJson({ state: 'succeeded', publicKey: 'ssh-ed25519 AAAA serveros-shop' });

    (await actingAs(owner).postJson(`${url}/key`, { service: '../etc' })).assertUnprocessable();
});

test('a branch is looked up over the deploy key, and its commit deploys from the SSH address', async () => {
    const [workspace, , url] = await keyMachine();
    const owner = await ownerOf(workspace);

    const answer = (await actingAs(owner).postJson(`${url}/resolve`, { service: 'shop', repo: 'git@gitlab.com:acme/shop.git', ref: 'main' })).assertOk().json() as Record<string, string>;
    expect(sentJobs()[0]).toEqual({ type: 'resolve_ref', service: 'shop', repo: 'git@gitlab.com:acme/shop.git', ref: 'main' });

    const commit = 'e'.repeat(40);
    await (await DaemonJob.query().findOrFail(answer.jobId)).forceFill({ state: 'succeeded', result: { commit, ref: 'refs/heads/main' } }).save();
    (await actingAs(owner).getJson(`${url}/jobs/${answer.jobId}`)).assertJson({ commit, ref: 'refs/heads/main' });

    (await actingAs(owner).postJson(url, { template: 'nextjs', service: 'shop', repo: 'git@gitlab.com:acme/shop.git', commit })).assertAccepted();
    const jobs = sentJobs();
    const deploy = jobs[jobs.length - 1];
    expect(deploy.type).toBe('deploy');
    expect(deploy.repo).toBe('git@gitlab.com:acme/shop.git');
    expect(deploy.commit).toBe(commit);
    expect(deploy).not.toHaveProperty('repo_token');
});

test('an SSH repository needs its commit looked up first', async () => {
    const [workspace, , url] = await keyMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'nextjs', service: 'shop', repo: 'git@gitlab.com:acme/shop.git', commit: 'main' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ commit: 'look up the branch first' });
    expect(sentJobs()).toEqual([]);
});

pestTest(
    'only real SSH addresses and ref names reach the machine',
    {
        'an option': ['--upload-pack=touch /tmp/x', null],
        'a local path': ['/srv/repo.git', null],
        'a file URL': ['file:///srv/repo.git', null],
        'an absolute SSH path': ['git@example.com:/srv/repo.git', null],
        'a parent folder': ['git@example.com:acme/../../etc.git', null],
        'a ref option': ['git@gitlab.com:acme/shop.git', '--output=/tmp/x'],
        'a ref with ..': ['git@gitlab.com:acme/shop.git', 'main..dev'],
    } as Record<string, [string, string | null]>,
    async (repo: string, ref: string | null) => {
        const [workspace, , url] = await keyMachine();

        (await actingAs(await ownerOf(workspace)).postJson(`${url}/resolve`, { service: 'shop', repo, ref })).assertUnprocessable();
        expect(sentJobs()).toEqual([]);
    },
);

test('an older daemon is told to update before looking up a branch', async () => {
    const [workspace, , url] = await keyMachine('0.1.1-pre.44');

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/resolve`, { service: 'shop', repo: 'ssh://git@git.example.com:2222/acme/shop.git' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ repo: 'too old' });
});

test('a failed lookup says why', async () => {
    const [workspace, , url] = await keyMachine();
    const owner = await ownerOf(workspace);
    const answer = (await actingAs(owner).postJson(`${url}/resolve`, { service: 'shop', repo: 'git@gitlab.com:acme/shop.git' })).json() as Record<string, string>;
    await (await DaemonJob.query().findOrFail(answer.jobId))
        .forceFill({ state: 'failed', error: { message: 'git ls-remote exited 128', next_step: 'Add the machine’s deploy key to the repository (Settings → Deploy keys).' } })
        .save();

    (await actingAs(owner).getJson(`${url}/jobs/${answer.jobId}`)).assertJson({
        state: 'failed',
        error: 'git ls-remote exited 128',
        nextStep: 'Add the machine’s deploy key to the repository (Settings → Deploy keys).',
    });
});
