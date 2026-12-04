/** tests/Feature/WorkspaceAddressTest.php */
import { expect, test } from 'vitest';
import { serializeCookie } from '@/server/http/kernel';
import { flushRouteCache } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, del, followingRedirects, get, getJson, post, route, config as setConfig, withHeaders } from '@tests/harness';

function cloudUrl(path = ''): string {
    return 'https://cloud.' + String(config('app.domain')) + path;
}

const appUrl = () => String(config('app.url')).replace(/\/+$/, '');
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('workspaces live under their slug on the dashboard host', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });

    expect(Dashboard.host()).toBe('cloud.' + String(config('app.domain')));
    expect(workspace.url()).toBe(cloudUrl('/northwind'));
    expect(workspace.url('/machines')).toBe(cloudUrl('/northwind/machines'));
    expect(workspace.address()).toBe('cloud.' + String(config('app.domain')) + '/northwind');
    expect(route('workspace.projects.index', workspace)).toBe(cloudUrl('/northwind/projects'));
});

test('members can view their workspace home on the dashboard host', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Northwind', slug: 'northwind' });

    (await actingAs(await ownerOf(workspace)).get(cloudUrl('/northwind')))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Home')
                .where('workspace.slug', 'northwind')
                .where('workspace.name', 'Northwind')
                .where('workspace.url', cloudUrl('/northwind'))
                .where('appUrl', appUrl()),
        );
});

test('users cannot view a workspace they do not belong to', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });

    (await actingAs(await UserFactory.new().create()).get(cloudUrl('/northwind'))).assertForbidden();
});

test('invited members can view the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(member).get(cloudUrl('/northwind/machines'))).assertOk();
});

test('unknown workspaces return not found', async () => {
    (await actingAs(await UserFactory.new().create()).get(cloudUrl('/nope'))).assertNotFound();
});

test('guests are sent to the login page on the root domain', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });

    (await get(cloudUrl('/northwind'))).assertRedirect(appUrl() + '/login');
});

test('account pages keep working on the dashboard host', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });

    (await actingAs(await ownerOf(workspace)).get(cloudUrl('/settings/profile')))
        .assertOk()
        .assertInertia((page) => page.component('settings/Profile'));
    (await actingAs(await ownerOf(workspace)).get(cloudUrl('/workspaces'))).assertOk();
});

test('the front page sends people where the edition says', async () => {
    const first = await get(route('home'));
    expect(first.request.routeName()).toBe('home');

    (await followingRedirects().get(route('home'))).assertOk();

    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const response = await actingAs(await ownerOf(workspace)).get(cloudUrl('/'));
    // route('dashboard') after the request: Laravel's URL generator then has that request's root.
    response.assertRedirect(response.request.root() + route('dashboard', {}, false));
});

test('the dashboard link opens the default workspace on the dashboard host', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(route('dashboard'))).assertRedirect(cloudUrl('/northwind'));
    (await actingAs(owner).get(route('dashboard', { to: '/machines?connect=1' }))).assertRedirect(cloudUrl('/northwind/machines?connect=1'));
    (await actingAs(owner).get(cloudUrl('/dashboard'))).assertRedirect(cloudUrl('/northwind'));
});

test('signing in sends inertia requests to the workspace with a full page visit', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);

    (await withHeaders({ 'X-Inertia': 'true' }).withSession({ 'url.intended': workspace.url() }).post(route('login.store'), { email: owner.email, password: 'password' }))
        .assertStatus(409)
        .assertHeader('X-Inertia-Location', cloudUrl('/northwind'));
});

test('old workspace subdomains redirect to the dashboard host for good, keeping the path and query', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });
    const old = 'https://northwind.' + String(config('app.domain'));

    (await get(old + '/')).assertStatus(301).assertRedirect(cloudUrl('/northwind'));
    (await get(old + '/projects?tab=apps&sort=name')).assertStatus(301).assertRedirect(cloudUrl('/northwind/projects?tab=apps&sort=name'));
    (await get(old + '/machines/7/services')).assertStatus(301).assertRedirect(cloudUrl('/northwind/machines/7/services'));
});

test('old workspace subdomains redirect other methods with a 308, so the method and body survive', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });
    const old = 'https://northwind.' + String(config('app.domain'));

    (await post(old + '/projects', { name: 'Shop' })).assertStatus(308).assertRedirect(cloudUrl('/northwind/projects'));
    (await del(old + '/settings/logo')).assertStatus(308).assertRedirect(cloudUrl('/northwind/settings/logo'));
});

test('old subdomains of workspaces that do not exist are not found', async () => {
    (await get('https://nope.' + String(config('app.domain')) + '/')).assertNotFound();
    (await get('https://nope.' + String(config('app.domain')) + '/machines')).assertNotFound();
});

test('old subdomains still answer the account pages and the API without a redirect', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });
    const old = 'https://northwind.' + String(config('app.domain'));

    (await get(old + '/login')).assertOk();
    (await getJson(old + '/api/v1/machines')).assertUnauthorized();
});

test('other subdomains of ours are left alone', async () => {
    for (const name of ['docs', 'feedback', 'www', 'status']) {
        const response = await get('https://' + name + '.' + String(config('app.domain')) + '/');
        expect(response.status).not.toBe(301);
        expect(String(response.headers.get('Location') ?? '').startsWith('https://cloud.')).toBe(false);
    }
});

test('the dashboard host is cloud on ServerOS Cloud, the domain itself when self-hosted, or what DASHBOARD_DOMAIN says', () => {
    setConfig({ 'serveros.edition': 'self-hosted', 'serveros.dashboard_domain': null });
    expect(Dashboard.host()).toBe(config('app.domain'));

    setConfig({ 'serveros.edition': 'cloud' });
    expect(Dashboard.host()).toBe('cloud.' + String(config('app.domain')));

    setConfig({ 'serveros.dashboard_domain': ' Panel.Example.com ' });
    expect(Dashboard.host()).toBe('panel.example.com');
});

test('a bare workspace path from a workspace page resolves inside that workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);
    const from = { Referer: cloudUrl('/northwind/machines') };

    (await actingAs(owner).withHeaders(from).get(cloudUrl('/projects?tab=apps'))).assertRedirect('/northwind/projects?tab=apps');
    // app(HandleInertiaRequests::class)->version(request()): the version the app's pages carry.
    const version = (await actingAs(owner).get(cloudUrl('/northwind/projects'))).inertiaPage().version;
    (await actingAs(owner).withHeaders({ ...from, 'X-Inertia': 'true', 'X-Inertia-Version': String(version ?? ''), 'X-Requested-With': 'XMLHttpRequest' }).get(cloudUrl('/projects')))
        .assertOk()
        .assertJsonPath('component', 'workspace/Projects')
        .assertJsonPath('url', '/northwind/projects');
    (await actingAs(owner).withHeaders(from).post(cloudUrl('/projects'), { name: 'Shop' })).assertRedirect();
    expect(await workspace.projects().where('name', 'Shop').exists()).toBe(true);
    (await actingAs(owner).withHeaders(from).getJson(cloudUrl('/panel-version'))).assertOk();
});

test('bare paths leave account pages and pages from outside a workspace alone', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).withHeaders({ Referer: cloudUrl('/northwind') }).get(cloudUrl('/workspaces')))
        .assertOk()
        .assertInertia((page) => page.component('workspaces/Index'));
    (await actingAs(owner).withHeaders({ Referer: cloudUrl('/workspaces') }).get(cloudUrl('/settings/profile')))
        .assertOk()
        .assertInertia((page) => page.component('settings/Profile'));
    (await actingAs(owner).withHeaders({ Referer: 'https://evil.example/northwind' }).get(cloudUrl('/projects'))).assertNotFound();
});

test('a pasted bare workspace link opens in the workspace this browser used last', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);

    const cookie = (await actingAs(owner).get(cloudUrl('/northwind/machines'))).assertOk().baseResponse.cookies.find((c) => c.name === 'workspace');
    expect(cookie?.value).toBe('northwind');
    // isHttpOnly(): what the Set-Cookie header says (an unset flag is sent as HttpOnly).
    expect(serializeCookie(cookie!).toLowerCase()).toContain('httponly');
    (await actingAs(owner).get(cloudUrl('/projects'))).assertNotFound();

    (await actingAs(owner).withUnencryptedCookie('workspace', 'northwind').get(cloudUrl('/projects'))).assertRedirect('/northwind/projects');
    (await actingAs(owner).get(cloudUrl('/workspaces'))).assertOk();
    (await actingAs(owner).get(cloudUrl('/nope'))).assertNotFound();
});

test('a self-hosted panel opens workspaces at a path on its own domain, so it needs no wildcard DNS', async () => {
    setConfig({ 'serveros.edition': 'self-hosted', 'serveros.dashboard_domain': null });
    // $router->setRoutes(...) with the routes files again: the routes compile for the edition.
    flushRouteCache();

    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const owner = await ownerOf(workspace);
    const main = 'https://' + String(config('app.domain'));

    expect(workspace.url()).toBe(main + '/northwind');
    expect(route('mcp', workspace)).toBe(main + '/northwind/mcp');
    (await actingAs(owner).get(main + '/northwind/machines')).assertOk().assertInertia((page) => page.component('workspace/Machines'));
    (await actingAs(owner).get(main + '/dashboard')).assertRedirect(main + '/northwind');
    (await actingAs(owner).get(main + '/settings/profile')).assertOk();
    (await get('https://northwind.' + String(config('app.domain')) + '/machines')).assertStatus(301).assertRedirect(main + '/northwind/machines');
});
