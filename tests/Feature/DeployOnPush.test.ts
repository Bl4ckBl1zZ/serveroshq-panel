/** tests/Feature/DeployOnPushTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, mcpCall, mcpKey, withoutDefer, type TestResponse } from '@tests/harness';
import { commandRequests, fakeGateway, jobUpdate, ownerOf } from './AppsDeploy.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBag = Record<string, any>;

beforeEach(() => {
    fakeGateway(
        {
            'api.github.com/app/installations/42/access_tokens': Http.response({ token: 'ghs_push', repositories: [{ id: 7, full_name: 'acme/shop' }] }, 201),
            '*': Http.response('ok'),
        },
        { 'services.github_app.webhook_secret': 'hook-secret' },
    );
    pushGitHubApp();
    withoutDefer();
});

// The GitHub App sends the pushes, so pushes only deploy where it can see the repository.
function pushGitHubApp(): void {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app.id': '12345',
        'services.github_app.slug': 'serveros',
        'services.github_app.client_id': 'Iv1.abc',
        'services.github_app.client_secret': 'shh',
        'services.github_app.private_key': Buffer.from(pem).toString('base64'),
    });
}

async function pushDeployApp(repo = 'https://github.com/acme/shop'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    // Recent enough to fetch a private repository with the GitHub App's token.
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.46' }).save();

    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo, commit: '1'.repeat(40), port: 3000, env: { APP_ENV: 'production' }, domains: ['shop.example.com'] } },
    });
    await job.forceFill({ created_at: now().subDays(2) }).save();

    return [workspace, machine, workspace.url()];
}

function pushTo(branch = 'main', commit = '', repo = 'acme/shop'): Promise<TestResponse> {
    const body = JSON.stringify({
        ref: 'refs/heads/' + branch,
        after: commit || 'a'.repeat(40),
        deleted: false,
        repository: { full_name: repo },
        installation: { id: 42 },
        head_commit: { message: 'Fix the cart' },
        pusher: { name: 'liam' },
    });

    return call('POST', '/api/github/webhook', {}, {}, {}, {
        CONTENT_TYPE: 'application/json',
        HTTP_X_GITHUB_EVENT: 'push',
        HTTP_X_HUB_SIGNATURE_256: 'sha256=' + crypto.createHmac('sha256', 'hook-secret').update(body).digest('hex'),
    }, body);
}

const pushDeploys = (machine: Machine): Promise<DaemonJob[]> => DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('state', '!=', 'succeeded').get();

async function settings(workspace: Workspace, base: string, machine: Machine, data: Record<string, unknown>): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace)).putJson(`${base}/machines/${machine.id}/apps/shop/settings`, data);
}

const sole = async <T>(rows: Promise<T[]>): Promise<T> => {
    const all = await rows;
    expect(all).toHaveLength(1);
    return all[0];
};

test('turning on deploy each push deploys the pushed commit with the app’s settings', async () => {
    const [workspace, machine, base] = await pushDeployApp();

    (await pushTo()).assertStatus(202).assertJson({ deploys: 0 });
    expect(await pushDeploys(machine)).toHaveLength(0);

    (await settings(workspace, base, machine, { deploy_on_push: true, push_branch: 'main' })).assertOk().assertJsonPath('deployOnPush', { on: true, branch: 'main', onlyNewest: true });
    expect((await ActivityLine.describe(await sole(Activity.query().where('action', 'app.settings').get()), false)).verb).toBe('turned on deploying each push for');

    (await pushTo()).assertStatus(202).assertJson({ deploys: 1 });
    const job = await sole(pushDeploys(machine));
    expect(job.user_id).toBe(workspace.owner_id);
    const sent = (job.command as AnyBag).job;
    expect(sent.commit).toBe('a'.repeat(40));
    expect(sent.port).toBe(3000);
    expect(sent.env).toEqual({ APP_ENV: 'production' });
    expect(sent.domains).toEqual(['shop.example.com']);

    // GitHub retrying the same delivery doesn't deploy it twice.
    (await pushTo()).assertJson({ deploys: 0, deploysSkipped: 1 });
    expect(await pushDeploys(machine)).toHaveLength(1);
});

test('only the chosen branch of the app’s own repository deploys', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true, push_branch: 'release/v2' })).assertOk();

    (await pushTo('main')).assertJson({ deploys: 0 });
    (await pushTo('release/v2', '', 'acme/other')).assertJson({ deploys: 0 });
    (await pushTo('release/v2')).assertJson({ deploys: 1 });

    (await settings(workspace, base, machine, { deploy_on_push: false })).assertOk();
    (await pushTo('release/v2', 'c'.repeat(40))).assertJson({ deploys: 0 });
});

test('deploy each push needs a GitHub repository and a real branch name', async () => {
    let [workspace, machine, base] = await pushDeployApp('https://gitlab.com/acme/shop');

    (await settings(workspace, base, machine, { deploy_on_push: true })).assertStatus(422).assertJsonValidationErrors('deploy_on_push');

    [workspace, machine, base] = await pushDeployApp();
    for (const bad of ['', '../main', 'a..b', '/main', 'main/']) {
        (await settings(workspace, base, machine, { push_branch: bad })).assertStatus(422);
    }
});

test('a push that can’t deploy says why in the activity', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true })).assertOk();
    config({ 'daemon.commands_enabled': false });

    (await pushTo()).assertJson({ deploys: 0, deploysSkipped: 1 });

    const skipped = await sole(Activity.query().where('action', 'app.push_skipped').get());
    expect(skipped.subject).toBe('shop');
    expect((skipped.meta as AnyBag).commit).toBe('aaaaaaa');
    expect((await ActivityLine.describe(skipped, false)).verb).toBe('didn’t deploy a push to');
});

const sentToMachine = (job: DaemonJob): boolean => commandRequests().some((r) => JSON.parse(r.body()).id === job.id);

async function pushJob(machine: Machine, commit: string): Promise<DaemonJob> {
    const jobs = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').get()).filter((job) => ((job.command as AnyBag)?.job?.commit ?? null) === commit);
    expect(jobs).toHaveLength(1);
    return jobs[0];
}

const finishDeploy = (machine: Machine, job: DaemonJob): Promise<void> => jobUpdate(String(machine.uid), job.id, { state: 'succeeded' });

test('pushes that come in while the app deploys wait, and only the newest of them is built', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true })).assertOk();
    const [a, b, c] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];

    (await pushTo('main', a)).assertJson({ deploys: 1 });
    const first = await pushJob(machine, a);
    expect(sentToMachine(first)).toBe(true);
    expect(first.trigger).toBe('push');
    expect(first.held).toBe(false);

    (await pushTo('main', b)).assertJson({ deploys: 1 });
    const second = await pushJob(machine, b);
    expect(second.state).toBe('queued');
    expect(second.held).toBe(true);
    expect(second.phase).toBe('waiting');
    expect(second.isStale()).toBe(false);
    expect(sentToMachine(second)).toBe(false);

    (await pushTo('main', c)).assertJson({ deploys: 1 });
    await second.refresh();
    let third = await pushJob(machine, c);
    expect(second.state).toBe('cancelled');
    expect(second.held).toBe(false);
    expect((second.error as AnyBag).message).toBe('A newer push replaced this deploy.');
    expect(third.held).toBe(true);
    expect(sentToMachine(third)).toBe(false);
    const replaced = await sole(Activity.query().where('action', 'app.push_replaced').get());
    expect(replaced.meta).toMatchObject({ commit: 'bbbbbbb', newer: 'ccccccc' });
    expect((await ActivityLine.describe(replaced, false)).verb).toBe('skipped an older push to');

    // The deploy that was building finishes: the newest push goes to the machine.
    await finishDeploy(machine, first);
    third = (await third.fresh())!;
    expect(third.held).toBe(false);
    expect(third.state).toBe('queued');
    expect(third.phase).toBeNull();
    expect(sentToMachine(third)).toBe(true);
});

test('people, AI apps and rollbacks are never replaced, and a push waits for them too', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true })).assertOk();
    const manual = await DaemonJobQueue.make().deploy((await machine.fresh())!, await ownerOf(workspace), { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40) });
    const rollback = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'rollback', service: 'shop', state: 'running', command: { job: { type: 'rollback' } } });

    await pushTo('main', 'a'.repeat(40));
    await pushTo('main', 'b'.repeat(40));

    expect((await manual.fresh())!.state).toBe('queued');
    expect((await rollback.fresh())!.state).toBe('running');
    expect((await pushJob(machine, 'a'.repeat(40))).state).toBe('cancelled');
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(true);

    // Still deploying: the rollback hasn't finished.
    await finishDeploy(machine, manual);
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(true);

    await finishDeploy(machine, rollback);
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(false);
});

test('with only the newest push off, every push deploys straight away', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true, push_only_newest: false })).assertOk().assertJsonPath('deployOnPush.onlyNewest', false);

    await pushTo('main', 'a'.repeat(40));
    await pushTo('main', 'b'.repeat(40));

    const deploys = await pushDeploys(machine);
    expect(deploys).toHaveLength(2);
    expect(deploys.every((job) => !job.held && sentToMachine(job))).toBe(true);
});

test('a waiting push is sent once the deploy before it has been quiet past its timeout, or when someone stops waiting on it', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true })).assertOk();

    await pushTo('main', 'a'.repeat(40));
    await pushTo('main', 'b'.repeat(40));
    const first = await pushJob(machine, 'a'.repeat(40));

    await artisan('deploys:release-waiting').assertSuccessful();
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(true);

    // A long build step with no news is still building.
    await first.forceFill({ updated_at: now().subMinutes(DaemonJob.STALE_AFTER_MINUTES + 1) }).saveQuietly();
    await artisan('deploys:release-waiting').assertSuccessful();
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(true);

    await first.forceFill({ updated_at: now().subSeconds(DaemonJobQueue.DEPLOY_TIMEOUT_SECS + 180) }).saveQuietly();
    await artisan('deploys:release-waiting').expectsOutput('Sent 1 waiting deploy(s).').assertSuccessful();
    expect((await pushJob(machine, 'b'.repeat(40))).held).toBe(false);

    // Stopping waiting on the one building sends the next.
    await pushTo('main', 'c'.repeat(40));
    expect((await pushJob(machine, 'c'.repeat(40))).held).toBe(true);
    (await actingAs(await ownerOf(workspace)).postJson(`${base}/machines/${machine.id}/jobs/${(await pushJob(machine, 'b'.repeat(40))).id}/abandon`)).assertOk();
    expect((await pushJob(machine, 'c'.repeat(40))).held).toBe(false);
});

test('a waiting push can be cancelled before it’s sent', async () => {
    const [workspace, machine, base] = await pushDeployApp();
    (await settings(workspace, base, machine, { deploy_on_push: true })).assertOk();
    await pushTo('main', 'a'.repeat(40));
    await pushTo('main', 'b'.repeat(40));
    const waiting = await pushJob(machine, 'b'.repeat(40));

    (await actingAs(await ownerOf(workspace)).postJson(`${base}/machines/${machine.id}/jobs/${waiting.id}/abandon`)).assertOk();

    const fresh = (await waiting.fresh())!;
    expect(fresh.state).toBe('cancelled');
    expect(fresh.held).toBe(false);
    expect((fresh.error as AnyBag).message).toBe('Cancelled before it was sent to the machine.');
    expect(sentToMachine(waiting)).toBe(false);
    expect(await DeployOnPush.release((await machine.fresh())!, 'shop')).toBeNull();
});

test('MCP turns only the newest push off and on without deploying', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\DeployTools'] });
    const [workspace, machine] = await pushDeployApp();
    const key = await mcpKey(workspace);

    const off = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', only_newest_push: false });
    expect(off.error, off.text).toBe(false);
    const data = off.data as AnyBag;
    expect(data.deployOnPush.onlyNewest).toBe(false);
    expect(data.note).toBe('Saved. Nothing was deployed.');
    expect(DeployOnPush.setting((await machine.fresh())!, 'shop').onlyNewest).toBe(false);
    expect(await pushDeploys(machine)).toHaveLength(0);
    expect((await ActivityLine.describe(await sole(Activity.query().where('action', 'app.settings').get()), false)).verb).toBe('set every push to build for');

    await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', only_newest_push: true });
    expect(DeployOnPush.setting((await machine.fresh())!, 'shop').onlyNewest).toBe(true);
    expect(((await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'shop' })).data as AnyBag).deployOnPush).toMatchObject({ onlyNewest: true });
});
