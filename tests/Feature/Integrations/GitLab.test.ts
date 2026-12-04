/** tests/Feature/Integrations/GitLabTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { filterIp } from '@/server/laravel/ip';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { GitLabProjectHook } from '@/server/models/GitLabProjectHook';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { CommitMessages } from '@/server/support/Deploys/CommitMessages';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, pestTest, postJson, type TestResponse } from '@tests/harness';
import { FakeGitLab } from '@tests/Support/FakeGitLab';
import { deferredOnly, finishJob, sentJobs } from './devnet.helpers';

type Row = Record<string, unknown>;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    config({ 'app.url': 'https://panel.example.com', 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                const bare = host.replace(/^\[+|\]+$/g, '');
                if (filterIp(bare)) return this.allowed(bare) ? [bare] : [];

                return bare.endsWith('.internal') || bare === 'localhost' ? [] : ['203.0.113.10'];
            }
        })(),
    );
});

async function glConnect(workspace: Workspace, token = FakeGitLab.TOKEN, url: string | null = 'https://gitlab.com', as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/gitlab'), { credentials: { token, url } });
}

async function glAccount(workspace: Workspace, token = FakeGitLab.TOKEN, url = 'https://gitlab.com'): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'gitlab',
        label: 'liam',
        credentials: { token, url },
        fingerprint: Integration.fingerprintOf('gitlab', { token, url }),
        meta: { username: 'liam', instance: url },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function glMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

async function glApp(workspace: Workspace, repo = 'https://gitlab.com/acme/shop.git', name = 'shop'): Promise<[Machine, DaemonJob]> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.10',
            inventory: { services: [{ key: 'docker:abc', name: `serveros-${name}-111111111111`, kind: 'container' }] },
        })
        .save();
    const job = await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: name,
        state: 'succeeded',
        command: { job: { type: 'deploy', service: name, repo, commit: '1'.repeat(40), port: 3000, env: { APP_ENV: 'production' }, domains: ['shop.example.com'] } },
    });
    await job.forceFill({ created_at: now().subDays(2) }).save();

    return [machine, job];
}

async function glPush(hook: GitLabProjectHook, token: string | null = null, branch = 'main', after = '', project: number | null = null): Promise<TestResponse> {
    const body = JSON.stringify({
        object_kind: 'push',
        ref: 'refs/heads/' + branch,
        after: after || 'a'.repeat(40),
        user_username: 'liam',
        project_id: project ?? hook.project_id,
        project: { id: project ?? hook.project_id, path_with_namespace: hook.project },
        commits: [{ id: after || 'a'.repeat(40), title: 'Fix the cart' }],
    });

    return call('POST', '/api/gitlab/webhook/' + hook.uuid, {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_X_GITLAB_EVENT: 'Push Hook', HTTP_X_GITLAB_TOKEN: token ?? hook.secret }, body);
}

const storedCredentials = async (): Promise<string> => String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials);

test('connecting gitlab.com checks the token with GitLab and keeps it encrypted', async () => {
    const gitlab = FakeGitLab.install();
    const workspace = await WorkspaceFactory.new().create();

    (await glConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('liam');
    expect(integration.credential('token')).toBe(FakeGitLab.TOKEN);
    expect(await storedCredentials()).not.toContain(FakeGitLab.TOKEN);
    expect(integration.meta).toEqual({ username: 'liam', instance: 'https://gitlab.com', scopes: 'read_api, read_repository', hooks: false });
    expect(gitlab.called('GET')).toEqual(['GET user', 'GET personal_access_tokens/self']);
    expect([...new Set(gitlab.calls.map((c) => c.host))]).toEqual(['gitlab.com']);
    Http.assertSent((r) => r.hasHeader('PRIVATE-TOKEN', FakeGitLab.TOKEN) && r.url().startsWith('https://gitlab.com/api/v4/'));

    const activity = await Activity.query().where('action', 'integration.connect').sole();
    expect(await ActivityLine.sentence(activity)).toBe((await owner(workspace)).name + ' connected liam (GitLab)');
    expect(JSON.stringify(activity.meta)).not.toContain(FakeGitLab.TOKEN);

    const url = workspace.url('/integrations/' + integration.id);
    const page = (await actingAs(await owner(workspace)).get(url)).assertOk();
    expect((page.inertiaProps('integration') as Row).summary).toBe('@liam on gitlab.com');
    const provider = page.inertiaProps('provider') as { capabilities: Row[]; fields: Row[] };
    expect(provider.capabilities[0].key).toBe('repositories');
    expect(provider.fields[1].value).toBe('https://gitlab.com');
    expect(provider.fields[0].value).toBeNull();
    const deferred = await deferredOnly(await owner(workspace), url, page);
    expect(deferred.projects).toEqual([]);
    expect(JSON.stringify(page.inertiaPage().props) + JSON.stringify(deferred)).not.toContain(FakeGitLab.TOKEN);
});

test('a self-managed GitLab is connected at its own address', async () => {
    const gitlab = FakeGitLab.install();
    const workspace = await WorkspaceFactory.new().create();
    gitlab.scopes = ['api'];

    (await glConnect(workspace, FakeGitLab.TOKEN, 'gitlab.example.com/')).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('liam on gitlab.example.com');
    expect((integration.meta as Row).instance).toBe('https://gitlab.example.com');
    expect((integration.meta as Row).hooks).toBe(true);
    expect([...new Set(gitlab.calls.map((c) => c.host))]).toEqual(['gitlab.example.com']);
});

pestTest(
    'a GitLab address in a private network, or one that isn’t https, is refused before anything is sent',
    {
        'plain http': ['http://gitlab.example.com'],
        loopback: ['https://127.0.0.1'],
        'a private address': ['https://10.1.2.3'],
        'link local': ['https://169.254.169.254'],
        'a name that points inside': ['https://gitlab.internal'],
        localhost: ['https://localhost'],
        'a password in it': ['https://user:secret@gitlab.com'],
        'not an address': ['https://exa mple.com'],
    } as Record<string, [string]>,
    async (url) => {
        FakeGitLab.install();
        const workspace = await WorkspaceFactory.new().create();

        (await glConnect(workspace, FakeGitLab.TOKEN, url)).assertSessionHasErrors('credentials.token');

        expect(await Integration.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

test('a token GitLab turns down, or one that can’t read code, is never saved', async () => {
    const gitlab = FakeGitLab.install();
    const workspace = await WorkspaceFactory.new().create();

    (await glConnect(workspace, 'glpat-wrong-token-0123456789abcdef')).assertSessionHasErrors({ 'credentials.token': 'GitLab turned the token down. Check it’s copied in full and hasn’t been deleted.' });

    gitlab.scopes = ['read_api'];
    (await glConnect(workspace)).assertSessionHasErrors({ 'credentials.token': 'This token can’t read code. Make one with the read_api and read_repository scopes.' });

    expect(await Integration.query().count()).toBe(0);
});

test('only people who manage machines connect GitLab or list its projects', async () => {
    FakeGitLab.install().project(11, 'acme/shop');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await glAccount(workspace);
    const viewer = await glMember(workspace, 'viewer');

    (await glConnect(workspace, FakeGitLab.TOKEN, 'https://gitlab.com', viewer)).assertForbidden();
    (await actingAs(viewer).getJson(workspace.url('/gitlab/repositories'))).assertForbidden();
    (await actingAs(viewer).getJson(workspace.url('/gitlab/branches?repo=https://gitlab.com/acme/shop'))).assertForbidden();
});

test('the deploy dialog lists the projects of every GitLab account, newest first', async () => {
    FakeGitLab.install()
        .project(11, 'acme/shop', {}, undefined, { last_activity_at: '2026-11-20T10:00:00Z', visibility: 'private' })
        .project(12, 'acme/tools/docs', {}, { trunk: '2'.repeat(40) }, { last_activity_at: '2026-11-25T10:00:00Z', visibility: 'internal' })
        .project(13, 'acme/empty', {}, undefined, { empty_repo: true });
    const workspace = await WorkspaceFactory.new().create();
    const account = await glAccount(workspace);

    const body = (await actingAs(await owner(workspace)).getJson(workspace.url('/gitlab/repositories'))).assertOk().json() as Row;

    expect(body.connected).toBe(true);
    expect(body.accounts).toEqual([{ id: account.id, login: 'liam', label: 'liam', host: 'gitlab.com', connectedBy: (await owner(workspace)).name, error: null }]);
    const repositories = body.repositories as Row[];
    expect(repositories.map((r) => r.name)).toEqual(['acme/tools/docs', 'acme/shop']);
    expect(repositories[0]).toMatchObject({ url: 'https://gitlab.com/acme/tools/docs', private: true, visibility: 'internal', branch: 'trunk', provider: 'gitlab', account: account.id });
    Http.assertSent((r) => r.url().includes('/api/v4/projects?') && r.url().includes('membership=true') && r.url().includes('min_access_level=20'));

    (await actingAs(await owner(workspace)).getJson(workspace.url('/gitlab/branches?repo=' + encodeURIComponent('https://gitlab.com/acme/tools/docs.git'))))
        .assertOk()
        .assertJson({ branches: ['trunk'] });
    (await actingAs(await owner(workspace)).getJson(workspace.url('/gitlab/branches?repo=' + encodeURIComponent('https://gitlab.other.com/acme/shop')))).assertNotFound();
});

test('a GitLab account that stopped working shows why instead of its projects', async () => {
    FakeGitLab.install();
    const workspace = await WorkspaceFactory.new().create();
    const account = await glAccount(workspace, 'glpat-revoked-token-0123456789abcdef');

    const body = (await actingAs(await owner(workspace)).getJson(workspace.url('/gitlab/repositories'))).assertOk().json() as { repositories: unknown[]; accounts: Row[] };

    expect(body.repositories).toEqual([]);
    expect(String(body.accounts[0].error)).toContain('turned the token down');
    expect((await account.fresh())!.status).toBe(Integration.FAILING);
});

test('a private GitLab project is detected through the account, on a branch and in a folder', async () => {
    FakeGitLab.install().project(
        11,
        'acme/shop',
        {
            'composer.json': JSON.stringify({ require: { php: '^8.3', 'laravel/framework': '^12.0' } }),
            artisan: '',
            'web/package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        },
        { main: '1'.repeat(40), 'release/v2': '2'.repeat(40) },
    );
    const workspace = await WorkspaceFactory.new().create();
    await glAccount(workspace);

    const found = (await actingAs(await owner(workspace)).postJson(workspace.url('/services/detect'), { repository: 'https://gitlab.com/acme/shop' })).assertOk().json();
    expect(found).toMatchObject({ detected: true, template: 'laravel', repo: 'https://gitlab.com/acme/shop.git', branch: 'main', commit: '1'.repeat(40), baseDir: null });

    const folder = (await actingAs(await owner(workspace)).postJson(workspace.url('/services/detect'), { repository: 'https://gitlab.com/acme/shop/-/tree/release/v2/web' })).assertOk().json();
    expect(folder).toMatchObject({ template: 'nextjs', branch: 'release/v2', commit: '2'.repeat(40), baseDir: 'web' });

    // The dialog's branch picker builds GitHub-style addresses; they work too.
    (await actingAs(await owner(workspace)).postJson(workspace.url('/services/detect'), { repository: 'https://gitlab.com/acme/shop/tree/release/v2' })).assertOk().assertJsonPath('branch', 'release/v2');
});

test('a public gitlab.com project is detected without an account, and a private one says to connect GitLab', async () => {
    const gitlab = FakeGitLab.install()
        .project(21, 'oss/site', { 'index.html': '<h1>hi</h1>' }, undefined, { visibility: 'public' })
        .project(22, 'acme/secret', { 'index.html': '<h1>hi</h1>' });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).postJson(workspace.url('/services/detect'), { repository: 'https://gitlab.com/oss/site' }))
        .assertOk()
        .assertJsonPath('template', 'static-site')
        .assertJsonPath('repo', 'https://gitlab.com/oss/site.git');
    (await actingAs(await owner(workspace)).postJson(workspace.url('/services/detect'), { repository: 'https://gitlab.com/acme/secret' }))
        .assertUnprocessable()
        .assertJsonPath('errors.repository.0', 'That project doesn’t exist, or it’s private. To deploy private GitLab projects, connect GitLab in Integrations.');

    expect(gitlab.calls.map((c) => c.token).filter((t) => t !== null && t !== '')).toEqual([]);
});

test('a GitLab deploy clones with the account’s token, sent with the job and never stored', async () => {
    FakeGitLab.install();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    await glAccount(workspace, FakeGitLab.TOKEN, 'https://gitlab.example.com');
    const [machine] = await glApp(workspace);
    const queue = DaemonJobQueue.make();

    const job = await queue.deploy(machine, await owner(workspace), { type: 'deploy', service: 'api', repo: 'https://gitlab.example.com/acme/api.git', commit: 'b'.repeat(40) });
    await queue.deploy(machine, await owner(workspace), { type: 'deploy', service: 'web', repo: 'https://gitlab.com/acme/web.git', commit: 'c'.repeat(40) });
    await queue.deploy(machine, await owner(workspace), { type: 'deploy', service: 'evil', repo: 'https://gitlab.example.com.evil.test/acme/api.git', commit: 'd'.repeat(40) });

    const sent = Object.fromEntries(sentJobs().map((j) => [j.service, j]));
    expect(sent.api.repo_token ?? null).toBe(FakeGitLab.TOKEN);
    expect(sent.web).not.toHaveProperty('repo_token');
    expect(sent.evil).not.toHaveProperty('repo_token');
    expect(((await DaemonJob.query().findOrFail(job.id)).command as Row & { job: Row }).job).not.toHaveProperty('repo_token');
    expect(JSON.stringify(await DaemonJob.query().pluck('command'))).not.toContain(FakeGitLab.TOKEN);
});

test('deploying each push adds a webhook to the project, deploys pushes to the branch, and takes the webhook off again', async () => {
    const gitlab = FakeGitLab.install().project(11, 'acme/shop');
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await glAccount(workspace, FakeGitLab.HOOKS_TOKEN);
    const [machine] = await glApp(workspace);
    const settings = workspace.url(`/machines/${machine.id}/apps/shop/settings`);

    (await actingAs(await owner(workspace)).putJson(settings, { deploy_on_push: true, push_branch: 'main' })).assertOk().assertJsonPath('deployOnPush.on', true);

    const hook = await GitLabProjectHook.query().sole();
    const made = gitlab.bodyOf('POST', 'projects/acme%2Fshop/hooks');
    expect(made).toMatchObject({ url: 'https://panel.example.com/api/gitlab/webhook/' + hook.uuid, token: hook.secret, push_events: true, merge_requests_events: false, enable_ssl_verification: true });
    expect(hook.project_id).toBe(11);
    expect(String((await db().selectFrom('gitlab_project_hooks').select('secret').executeTakeFirst())?.secret)).not.toBe(hook.secret);

    (await glPush(hook, 'wrong-secret')).assertUnauthorized();
    (await postJson('/api/gitlab/webhook/' + Str.uuid(), {})).assertUnauthorized();
    (await glPush(hook, null, 'dev')).assertStatus(202).assertJson({ deploys: 0 });
    (await glPush(hook, null, 'main', '0'.repeat(40))).assertOk().assertJson({ ignored: true });
    (await glPush(hook, null, 'main', '', 99)).assertOk().assertJson({ ignored: true });

    (await glPush(hook)).assertStatus(202).assertJson({ deploys: 1 });
    const deploy = await DaemonJob.query().where('machine_id', machine.id).where('state', '!=', 'succeeded').sole();
    expect(deploy.trigger).toBe('push');
    const spec = (deploy.command as Row & { job: Row }).job;
    expect(spec.commit).toBe('a'.repeat(40));
    expect(spec.repo).toBe('https://gitlab.com/acme/shop.git');
    expect(spec.env).toEqual({ APP_ENV: 'production' });
    expect((await hook.fresh())!.last_push_at).not.toBeNull();
    (await glPush(hook)).assertJson({ deploys: 0, deploysSkipped: 1 });

    (await actingAs(await owner(workspace)).putJson(settings, { deploy_on_push: false })).assertOk();
    expect(await GitLabProjectHook.query().count()).toBe(0);
    expect(gitlab.hooks).toEqual({});
    expect(gitlab.called('DELETE')).toEqual(['DELETE projects/acme%2Fshop/hooks/' + hook.hook_id]);
    (await glPush(hook)).assertUnauthorized();
});

test('a token that can only read can’t turn on deploying each push, and nothing is saved', async () => {
    FakeGitLab.install().project(11, 'acme/shop');
    const workspace = await WorkspaceFactory.new().create();
    await glAccount(workspace);
    const [machine] = await glApp(workspace);

    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/shop/settings`), { deploy_on_push: true }))
        .assertStatus(422)
        .assertJsonPath('errors.deploy_on_push.0', 'GitLab didn’t let this token add a webhook to acme/shop. It needs the api scope, from an account that’s a Maintainer of the project.');

    expect((await machine.fresh())!.app_settings).toBeNull();
    expect(await GitLabProjectHook.query().count()).toBe(0);
});

test('a GitLab app with no connected account can’t deploy each push', async () => {
    FakeGitLab.install();
    const workspace = await WorkspaceFactory.new().create();
    const [machine] = await glApp(workspace);

    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/shop/settings`), { deploy_on_push: true })).assertStatus(422).assertJsonValidationErrors('deploy_on_push');
    Http.assertNothingSent();
});

test('removing the app stops it deploying each push and takes the webhook off', async () => {
    const gitlab = FakeGitLab.install().project(11, 'acme/shop');
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    await glAccount(workspace, FakeGitLab.HOOKS_TOKEN);
    const [machine] = await glApp(workspace);
    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/shop/settings`), { deploy_on_push: true })).assertOk();
    expect(Object.keys(gitlab.hooks)).toHaveLength(1);

    const remove = await DaemonJobQueue.make().queue(
        (await machine.fresh())!,
        await owner(workspace),
        'service_remove',
        { type: 'service_remove', service: 'docker:abc', delete_data: false, delete_adopted_volumes: false },
        'docker:abc',
    );
    await finishJob(machine.uid!, { job_id: remove.id, state: 'succeeded', log: ['ok'], result: [] });

    expect(((await machine.fresh())!.app_settings as Record<string, Row>).shop.deploy_on_push).toBe(false);
    expect(gitlab.hooks).toEqual({});
    expect(await GitLabProjectHook.query().count()).toBe(0);
    const activity = await Activity.query().where('action', 'app.settings').latest('id').first();
    expect((await ActivityLine.describe(activity!, false)).verb).toBe('turned off deploying each push for');
});

test('the service page shows commit messages and the deploy each push switch for a GitLab app', async () => {
    const gitlab = FakeGitLab.install().project(11, 'acme/shop').title('acme/shop', '1'.repeat(40), 'Ship the new cart');
    const workspace = await WorkspaceFactory.new().create();
    await glAccount(workspace);

    expect(await CommitMessages.for(workspace, 'https://gitlab.com/acme/shop.git', ['1'.repeat(40), 'not-a-sha'])).toEqual({ ['1'.repeat(40)]: 'Ship the new cart' });
    const calls = gitlab.calls.length;
    expect(await CommitMessages.for(workspace, 'https://gitlab.com/acme/shop.git', ['1'.repeat(40)])).toEqual({ ['1'.repeat(40)]: 'Ship the new cart' });
    expect(gitlab.calls.length).toBe(calls);
    expect(await CommitMessages.for(workspace, 'https://gitlab.other.com/acme/shop.git', ['1'.repeat(40)])).toEqual({});
});

test('the account page lists the projects apps are deployed from, with their webhook, and disconnecting takes the webhooks off', async () => {
    const gitlab = FakeGitLab.install().project(11, 'acme/shop');
    const workspace = await WorkspaceFactory.new().create();
    const account = await glAccount(workspace, FakeGitLab.HOOKS_TOKEN);
    const [machine] = await glApp(workspace);
    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/shop/settings`), { deploy_on_push: true, push_branch: 'main' })).assertOk();

    const projects = async (): Promise<Row[]> => {
        const url = workspace.url('/integrations/' + account.id);
        const page = await actingAs(await owner(workspace)).get(url);
        expect((page.inertiaProps('usage') as string[])[0]).toBe('1 app is deployed from a project here.');
        expect((page.inertiaProps('dependents') as string[])[1]).toBe('1 app stops deploying each push, and ServerOS takes its webhook off GitLab.');

        return (await deferredOnly(await owner(workspace), url, page)).projects as Row[];
    };

    const listed = await projects();
    expect(listed[0]).toMatchObject({ path: 'acme/shop', url: 'https://gitlab.com/acme/shop' });
    expect((listed[0].apps as Row[])[0]).toEqual({ machine: 'web-1', app: 'shop', href: `/machines/${machine.id}/services/app:shop`, push: true, branch: 'main' });
    expect((listed[0].hook as Row).state).toBe('active');

    gitlab.hooks[Number(Object.keys(gitlab.hooks)[0])].alert_status = 'disabled';
    expect(((await projects())[0].hook as Row).state).toBe('disabled');

    (await actingAs(await owner(workspace)).delete(workspace.url('/integrations/' + account.id), { confirm: 'liam' }))
        .assertRedirect()
        .assertInertiaFlash('toast.message', 'Disconnected liam and took ServerOS’s webhook off 1 project.');
    expect(gitlab.hooks).toEqual({});
    expect(await Integration.query().count()).toBe(0);
    expect(await GitLabProjectHook.query().count()).toBe(0);
});


