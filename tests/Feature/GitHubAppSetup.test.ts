/** tests/Feature/GitHubAppSetupTest.php */
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Factory, Http, type Request as HttpRequest } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { encryptString } from '@/server/laravel/encrypter';
import { GitHubAppSetting } from '@/server/models/GitHubAppSetting';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { StoredGitHubApp } from '@/server/support/GitHub/StoredGitHubApp';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, route } from '@tests/harness';
import { config as readConfig } from '@/server/laravel/config';

type Bag = Record<string, unknown>;

let pem = '';

beforeEach(() => {
    config({ 'services.github_app': { id: null, slug: null, client_id: null, client_secret: null, private_key: null, webhook_secret: null } });
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
});

async function selfHostedForGitHub(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
}

function onWorkspaceHost(workspace: Workspace, path: string): string {
    return `${workspace.url()}/${path.replace(/^\/+/, '')}`;
}

function fakeGitHubApp(id = '4242', slug = 'serveros-acme'): void {
    Http.swap(new Factory());
    Http.fake({
        'api.github.com/app': Http.response({ id: Number(id), slug, name: 'ServerOS acme', owner: { login: 'acme' }, html_url: `https://github.com/apps/${slug}` }),
        'github.com/login/oauth/access_token': Http.response({ error: 'bad_verification_code' }),
    });
}

function freshStoredApp(): void {
    StoredGitHubApp.forget();
}

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

test('the setup page is only for self-hosted installs', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/github/app'))).assertNotFound();
    (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/general'))).assertInertia((page) => page.where('githubSetup', null).where('githubAppSetup', false));
});

test('the sidebar links to the setup page only for whoever can open it', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });

    (await actingAs(await ownerOf(workspace)).get(onWorkspaceHost(workspace, 'machines'))).assertInertia((page) => page.where('githubAppSetup', true));
    (await actingAs(admin).get(onWorkspaceHost(workspace, 'machines'))).assertInertia((page) => page.where('githubAppSetup', false));
});

test('a self-hosted owner without an app is offered setup, with a manifest GitHub can make the app from', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/general'))).assertInertia((page) =>
        page.where('github', []).where('githubSetup', { ready: false, canSetUp: true, fromEnvironment: false }),
    );

    config({ 'app.url': 'https://panel.acme.dev' });
    const base = 'https://panel.acme.dev';
    (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/github/app'))).assertSessionHas('github_app_manifest_state').assertInertia((page) =>
        page
            .component('workspace/settings/GitHubApp')
            .where('app', null)
            .where('manifest.hook_attributes.url', `${base}/api/github/webhook`)
            .where('manifest.redirect_url', `${base}/github/app/created`)
            .where('manifest.callback_urls', [`${base}/github/setup`])
            .where('manifest.request_oauth_on_install', true)
            .where('manifest.default_permissions', { contents: 'write', pull_requests: 'write', metadata: 'read', members: 'read' })
            .where('manifest.default_events', ['push', 'pull_request'])
            .where('webhooks', true),
    );
});

test('a panel GitHub can’t reach gets an app without a webhook, which GitHub would turn down', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    for (const url of ['https://serveros.localhost:28443', 'https://panel.home.arpa', 'https://192.168.1.20', 'https://serveros.test']) {
        config({ 'app.url': url });
        (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/github/app'))).assertInertia((page) =>
            page.where('webhooks', false).missing('manifest.hook_attributes').missing('manifest.default_events').where('manifest.redirect_url', `${url}/github/app/created`),
        );
    }
});

test('only the workspace owner can set up the install’s GitHub App', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });

    (await actingAs(admin).get(onWorkspaceHost(workspace, 'settings/github/app'))).assertNotFound();
    (await actingAs(admin).put(onWorkspaceHost(workspace, 'settings/github/app'), { app_id: '1' })).assertNotFound();
    (await actingAs(admin).get(onWorkspaceHost(workspace, 'settings/general'))).assertInertia((page) => page.where('githubSetup.canSetUp', false));
});

test('an app made by hand is checked with GitHub, saved encrypted and used from then on', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    fakeGitHubApp();

    (
        await actingAs(await ownerOf(workspace)).put(onWorkspaceHost(workspace, 'settings/github/app'), {
            app_id: '4242',
            client_id: 'Iv23liabc',
            client_secret: 'client-secret-value',
            private_key: pem,
            webhook_secret: 'hook-secret-value',
        })
    )
        .assertRedirect(onWorkspaceHost(workspace, 'settings/github/app'))
        .assertSessionHasNoErrors();

    const row = (await db().selectFrom('github_app_settings').selectAll().executeTakeFirst()) as Bag;
    expect(row.app_id).toBe('4242');
    expect(row.slug).toBe('serveros-acme');
    expect(row.owner_login).toBe('acme');
    expect(String(row.client_secret)).not.toContain('client-secret-value');
    expect(String(row.private_key)).not.toContain('PRIVATE KEY');

    freshStoredApp();
    expect(await GitHubApp.enabled()).toBe(true);
    expect(await GitHubApp.setting('webhook_secret')).toBe('hook-secret-value');
    expect(await GitHubApp.signed('{}', 'sha256=' + createHmac('sha256', 'hook-secret-value').update('{}').digest('hex'))).toBe(true);
    Http.assertSent((request: HttpRequest) => {
        if (request.url() !== 'https://api.github.com/app') return false;
        const jwt = (request.header('Authorization')[0] ?? '').split('Bearer ').slice(1).join('Bearer ');
        const payload = JSON.parse(Buffer.from(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Bag;

        return payload.iss === '4242';
    });

    await workspace.githubInstallations().create({ installation_id: 777, account_login: 'acme', account_type: 'Organization' });
    Http.swap(new Factory());
    Http.fake({ 'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_stored' }, 201) });
    expect(await GitHubApp.make().tokenFor(workspace, 'acme', 'private-app')).toBe('ghs_stored');
});

test('a key GitHub doesn’t accept, or a wrong client secret, isn’t saved', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const form = { app_id: '4242', client_id: 'Iv23liabc', client_secret: 'nope', private_key: pem };

    (await actingAs(owner).put(onWorkspaceHost(workspace, 'settings/github/app'), { ...form, private_key: 'not a key' })).assertSessionHasErrors('private_key');

    Http.swap(new Factory());
    Http.fake({ 'api.github.com/app': Http.response({ message: 'A JSON web token could not be decoded' }, 401) });
    (await actingAs(owner).put(onWorkspaceHost(workspace, 'settings/github/app'), form)).assertSessionHasErrors('private_key');

    Http.swap(new Factory());
    Http.fake({
        'api.github.com/app': Http.response({ id: 4242, slug: 'serveros-acme' }),
        'github.com/login/oauth/access_token': Http.response({ error: 'incorrect_client_credentials' }),
    });
    (await actingAs(owner).put(onWorkspaceHost(workspace, 'settings/github/app'), form)).assertSessionHasErrors('client_secret');

    expect(await GitHubAppSetting.query().count()).toBe(0);
});

test('GitHub’s manifest code is turned into the app’s settings when the state matches', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const state = encryptString(JSON.stringify({ workspace: workspace.id, user: workspace.owner_id, at: now().getTimestamp() }));
    Http.fake({
        'api.github.com/app-manifests/abc123/conversions': Http.response(
            {
                id: 9001,
                slug: 'serveros-panel',
                name: 'ServerOS panel',
                owner: { login: 'liam' },
                html_url: 'https://github.com/apps/serveros-panel',
                client_id: 'Iv23lixyz',
                client_secret: 'made-secret',
                pem,
                webhook_secret: 'made-hook',
            },
            201,
        ),
    });
    const created = `https://${String(readConfig('app.domain'))}/github/app/created`;

    (await actingAs(owner).withSession({ github_app_manifest_state: 'something-else' }).get(`${created}?code=abc123&state=${encodeURIComponent(state)}`)).assertRedirect(
        route('workspaces.index'),
    );
    expect(await GitHubAppSetting.query().count()).toBe(0);

    (await actingAs(owner).withSession({ github_app_manifest_state: state }).get(`${created}?code=abc123&state=${encodeURIComponent(state)}`)).assertRedirect(
        `${workspace.url()}/settings/github/app`,
    );

    const made = await GitHubAppSetting.query().sole();
    expect(made.app_id).toBe('9001');
    expect(made.slug).toBe('serveros-panel');
    expect(made.client_secret).toBe('made-secret');
    expect(made.webhook_secret).toBe('made-hook');
    // GitHub answers a [] body with a 422, so the conversion sends none.
    Http.assertSent((request: HttpRequest) => request.url().endsWith('/app-manifests/abc123/conversions') && request.method() === 'POST' && request.body() === '');
    expect(
        await db().selectFrom('activities').select('id').where('action', '=', 'github.app_set_up').where('workspace_id', '=', workspace.id).executeTakeFirst(),
    ).toBeDefined();
});

test('GITHUB_APP_* in .env wins, and the page won’t change it', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await GitHubAppSetting.query().create({ app_id: '1', slug: 'stored', client_id: 'a', client_secret: 'b', private_key: 'c' });
    config({ 'services.github_app': { id: '777', slug: 'from-env', client_id: 'x', client_secret: 'y', private_key: Buffer.from(pem).toString('base64') } });
    freshStoredApp();

    expect(await GitHubApp.setting('slug')).toBe('from-env');
    (await actingAs(owner).get(onWorkspaceHost(workspace, 'settings/github/app'))).assertInertia((page) => page.where('app.source', 'environment').where('app.name', 'from-env'));
    (await actingAs(owner).delete(onWorkspaceHost(workspace, 'settings/github/app'))).assertStatus(409);
    expect(await GitHubAppSetting.query().count()).toBe(1);
});

test('a different app, or removing it, disconnects the installations made for the old one', async () => {
    await selfHostedForGitHub();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await GitHubAppSetting.query().create({ app_id: '4242', slug: 'serveros-acme', client_id: 'a', client_secret: 'b', private_key: pem });
    await workspace.githubInstallations().create({ installation_id: 777, account_login: 'acme', account_type: 'Organization' });
    const form = { client_id: 'Iv23liabc', client_secret: 's', private_key: pem };

    fakeGitHubApp('4242');
    (await actingAs(owner).put(onWorkspaceHost(workspace, 'settings/github/app'), { ...form, app_id: '4242' })).assertSessionHasNoErrors();
    expect(await workspace.githubInstallations().count()).toBe(1);

    fakeGitHubApp('5555', 'serveros-other');
    (await actingAs(owner).put(onWorkspaceHost(workspace, 'settings/github/app'), { ...form, app_id: '5555' })).assertSessionHasNoErrors();
    expect(await workspace.githubInstallations().count()).toBe(0);
    expect((await GitHubAppSetting.query().sole()).app_id).toBe('5555');

    await workspace.githubInstallations().create({ installation_id: 888, account_login: 'acme', account_type: 'Organization' });
    (await actingAs(owner).delete(onWorkspaceHost(workspace, 'settings/github/app'))).assertRedirect(onWorkspaceHost(workspace, 'settings/github/app'));
    freshStoredApp();
    expect(await GitHubAppSetting.query().count()).toBe(0);
    expect(await workspace.githubInstallations().count()).toBe(0);
    expect(await GitHubApp.enabled()).toBe(false);
});
