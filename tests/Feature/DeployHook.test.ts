/** tests/Feature/DeployHookTest.php */
import { createHash } from 'node:crypto';
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { config as configValue } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { AppDeployHook } from '@/server/models/AppDeployHook';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest, postJson, type TestResponse } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

/** The app and a fresh hook address. */
async function hookedApp(): Promise<[Workspace, Machine, string]> {
    fakeGateway(
        {
            'gitlab.com/*': Http.response(null, 404),
            'api.github.com/repos/acme/shop/commits/main': Http.response({ sha: '7'.repeat(40) }),
            '*': Http.response(null, 404),
        },
        { 'services.github.token': null },
    );
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.51' }).save();
    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: '1'.repeat(40), port: 3000, env: { A: '1' }, domains: ['shop.example.com'] } },
    });
    await live.forceFill({ created_at: now().subDays(2) }).save();

    const url = (await actingAs(await ownerOf(workspace)).postJson(`${workspace.url()}/machines/${machine.id}/apps/shop/hook`)).assertCreated().json('url');

    return [workspace, machine, String(url)];
}

const hookDeploys = (machine: Machine): Promise<number> => DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('state', '!=', 'succeeded').count();

function postHook(url: string, body: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
    return postJson(url.replace(String(configValue('app.url')), ''), body, headers);
}

const afterLast = (value: string, search: string): string => value.slice(value.lastIndexOf(search) + search.length);

test('a deploy hook is shown once, kept only as a hash, and deploys the app’s latest commit', async () => {
    const [workspace, machine, url] = await hookedApp();

    expect(url).toMatch(/\/api\/hooks\/deploy\/dh_[A-Za-z0-9]{40}$/);
    const hook = await AppDeployHook.query().sole();
    expect(hook.token_hash).toBe(createHash('sha256').update(afterLast(url, '/')).digest('hex'));
    expect(JSON.stringify(hook.toArray())).not.toContain(afterLast(url, '/'));

    (await postHook(url)).assertAccepted().assertJson({ deployed: true, commit: '7'.repeat(40) });
    const job = await DaemonJob.query().where('state', 'queued').sole();
    expect(job.trigger).toBe('hook');
    expect(job.user_id).toBe(workspace.owner_id);
    expect((((job.command as Bag).job as Bag).env as Bag).A).toBe('1');
    expect(ActivityLine.describe(await Activity.query().where('action', 'service.deploy').sole(), false).after).toBe('from its deploy hook');
    expect((await hook.fresh())!.last_trigger).toBe('hook');

    // The page shows that there is one, never the address.
    await actingAs(await ownerOf(workspace)).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/env`, { set: { B: '2' } });
    expect(JSON.stringify(await Activity.query().get())).not.toContain(afterLast(url, '/'));
});

pestTest(
    'pushes from GitHub, GitLab, Gitea and Bitbucket deploy only the app’s branch',
    {
        GitHub: [{ 'X-GitHub-Event': 'push' }, { ref: 'refs/heads/main', after: 'b'.repeat(40) }, { ref: 'refs/heads/dev', after: 'c'.repeat(40) }],
        GitLab: [
            { 'X-Gitlab-Event': 'Push Hook' },
            { object_kind: 'push', ref: 'refs/heads/main', after: 'b'.repeat(40) },
            { object_kind: 'push', ref: 'refs/tags/v1', after: 'c'.repeat(40) },
        ],
        Forgejo: [
            { 'X-Forgejo-Event': 'push', 'X-GitHub-Event': 'push' },
            { ref: 'refs/heads/main', after: 'b'.repeat(40) },
            { ref: 'refs/heads/main', after: '0'.repeat(40), deleted: true },
        ],
        Bitbucket: [
            { 'X-Event-Key': 'repo:push' },
            { push: { changes: [{ new: { type: 'branch', name: 'main', target: { hash: 'b'.repeat(40) } } }] } },
            { push: { changes: [{ new: { type: 'branch', name: 'dev', target: { hash: 'c'.repeat(40) } } }] } },
        ],
    } as Record<string, [Record<string, string>, Bag, Bag]>,
    async (headers: Record<string, string>, push: Bag, other: Bag) => {
        const [, machine, url] = await hookedApp();

        (await postHook(url, other, headers)).assertOk().assertJson({ ignored: true });
        expect(await hookDeploys(machine)).toBe(0);

        (await postHook(url, push, headers)).assertAccepted().assertJson({ deployed: true, commit: 'b'.repeat(40) });
        expect(await hookDeploys(machine)).toBe(1);

        // The same commit again isn't deployed twice.
        (await postHook(url, push, headers)).assertOk().assertJson({ ignored: true });
    },
);

test('a GitHub ping and a plain post naming another branch do nothing', async () => {
    const [, machine, url] = await hookedApp();

    (await postHook(url, { zen: 'Hi' }, { 'X-GitHub-Event': 'ping' })).assertOk().assertJson({ ignored: true, reason: 'ping' });
    (await postHook(url, { branch: 'dev' })).assertOk().assertJson({ ignored: true });
    (await postHook(url, { commit: 'd'.repeat(40) })).assertAccepted().assertJson({ commit: 'd'.repeat(40) });
    expect(await hookDeploys(machine)).toBe(1);
});

test('a push that comes in while the app deploys waits, as GitHub pushes do', async () => {
    const [, , url] = await hookedApp();

    (await postHook(url, { ref: 'refs/heads/main', after: 'b'.repeat(40) }, { 'X-Gitlab-Event': 'Push Hook', 'Content-Type': 'application/json' })).assertStatus(200);
    (await postHook(url, { object_kind: 'push', ref: 'refs/heads/main', after: 'b'.repeat(40) }, { 'X-Gitlab-Event': 'Push Hook' })).assertAccepted();
    (await postHook(url, { object_kind: 'push', ref: 'refs/heads/main', after: 'c'.repeat(40) }, { 'X-Gitlab-Event': 'Push Hook' })).assertAccepted().assertJson({ waiting: true });

    expect(await DaemonJob.query().where('trigger', 'hook:gitlab').where('held', true).count()).toBe(1);
});

test('a new address replaces the old one, a revoked one stops working, and a busy hook is slowed down', async () => {
    const [workspace, machine, url] = await hookedApp();
    const owner = await ownerOf(workspace);
    const base = `${workspace.url()}/machines/${machine.id}/apps/shop/hook`;

    const newer = String((await actingAs(owner).postJson(base)).assertCreated().json('url'));
    (await postHook(url)).assertNotFound();
    expect((await Activity.query().where('action', 'app.hook').latest('id').first())!.meta).toMatchObject({ regenerated: true });

    for (let i = 0; i < 10; i++) await postHook(newer, { branch: 'dev' });
    (await postHook(newer, { branch: 'dev' })).assertStatus(429);

    (await actingAs(owner).deleteJson(base)).assertOk().assertJsonPath('hook.exists', false);
    (await postHook(newer)).assertNotFound();
    expect(await AppDeployHook.query().count()).toBe(0);
});
