/** tests/Feature/ExtensionsTest.php */
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { createWorkspace, CreateWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Feature } from '@/server/enums/Feature';
import { Plan } from '@/server/enums/Plan';
import { Event } from '@/server/events';
import { WorkspaceCreated } from '@/server/events/WorkspaceCreated';
import { registerMiddleware } from '@/server/http/extensionHooks';
import { inertia } from '@/server/http/inertia';
import { rootView, shouldServerRender, version } from '@/server/http/middleware/app/HandleInertiaRequests';
import { Request } from '@/server/http/Request';
import { JsonResponse } from '@/server/http/responses';
import { routeByName } from '@/server/http/router';
import type { Middleware, RouteDef } from '@/server/http/types';
import { SendNtfy } from '@/server/jobs/SendNtfy';
import { app } from '@/server/laravel/container';
import { basePath } from '@/server/laravel/paths';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { TrialCards } from '@/server/models/seams';
import { Queue } from '@/server/queue';
import { Extensions, extensions, onExtensionsBoot, setExtensions, SignUpHooks } from '@/server/support/Extensions/Extensions';
import { MarketingSite } from '@/server/support/Extensions/MarketingSite';
import { NavItem } from '@/server/support/Extensions/NavItem';
import { SettingsItem } from '@/server/support/Extensions/SettingsItem';
import { NoTrialCards } from '@/server/support/Extensions/TrialCards';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { config } from '@/server/laravel/config';
import { actingAs, config as setConfig, get, getJson, post, route, testRoute } from '@tests/harness';

/** ExtensionsTestMiddleware, registered under its class name. */
const extensionsTestMiddleware: Middleware = async (req, next) => {
    const response = await next(req);
    response.headers.set('X-Extension-Middleware', 'ran');
    return response;
};
registerMiddleware('ExtensionsTestMiddleware', extensionsTestMiddleware);

class ExtensionsTestTrialCards implements TrialCards {
    assigned: [number, boolean][] = [];
    awaiting = false;

    assign(owner: User, workspace: Workspace): void {
        this.assigned.push([owner.id, workspace.exists]);
        workspace.name = 'Picked for a card';
    }

    needsCard(): boolean {
        return false;
    }

    awaitingFirstCharge(): boolean {
        return this.awaiting;
    }

    trialDays(): number {
        return 0;
    }

    verifyPath(): string | null {
        return null;
    }

    checkout(): string {
        return 'https://checkout.test';
    }
}

function reloadRoutesWithExtensions(): void {
    extensions().reloadRoutes();
}

function workspaceUrlForExtensions(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a package’s workspace routes get the workspace group’s binding and sign-in checks', async () => {
    extensions().routes(Extensions.WORKSPACE, (r) => {
        r.get('extension-check', (_req, { workspace }) => `hello ${(workspace as Workspace).slug}`).name('workspace.extension-check');
    });
    reloadRoutesWithExtensions();

    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/extension-check')))
        .assertOk()
        .assertSee(`hello ${workspace.slug}`);

    (await actingAs(await UserFactory.new().create()).get(workspaceUrlForExtensions(workspace, '/extension-check'))).assertForbidden();
});

test('a package’s web and API routes load on the main domain and under /api', async () => {
    const ext = extensions();
    ext.routes(Extensions.WEB, (r) => r.get('extension-web-check', () => 'web ok'));
    ext.routes(Extensions.API, (r) => r.get('extension-api-check', () => 'api ok'));
    reloadRoutesWithExtensions();

    (await get('/extension-web-check')).assertOk().assertSee('web ok');
    (await get('/api/extension-api-check')).assertOk().assertSee('api ok');
});

test('a package’s subdomain sites load ahead of the workspace subdomains, so their names never reach a workspace', async () => {
    extensions().routes(Extensions.SUBDOMAINS, (r) => {
        r.domain(`extension-site.${config('app.domain')}`).get('/', () => 'site ok');
    });
    reloadRoutesWithExtensions();

    (await get(`https://extension-site.${config('app.domain')}/`)).assertOk().assertSee('site ok');
});

test('there are only the panel’s route slots', () => {
    expect(() => extensions().routes('docs', () => null)).toThrow(expect.objectContaining({ name: 'InvalidArgumentException' }));
});

test('a page preloads from the panel’s own file, or else from the package that has it', () => {
    expect(Extensions.pageEntry('workspace/Home', 'pages', 'vue')).toBe('resources/js/pages/workspace/Home.vue');
    expect(Extensions.pageEntry('NoSuchSitePage', 'marketing/pages', 'tsx')).toBe('resources/js/marketing/pages/NoSuchSitePage.tsx');
    expect(Extensions.pageEntry('admin/NoSuchPage', 'pages', 'vue')).toBe('resources/js/pages/admin/NoSuchPage.vue');

    const vendor = basePath('vendor/serveroshq');
    const madeVendor = !fs.existsSync(vendor);
    const folder = basePath('vendor/serveroshq/test-package/resources/js/pages/admin');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(`${folder}/PackagePage.vue`, '<template><p /></template>');

    try {
        expect(Extensions.pageEntry('admin/PackagePage', 'pages', 'vue')).toBe('vendor/serveroshq/test-package/resources/js/pages/admin/PackagePage.vue');
    } finally {
        fs.rmSync(basePath('vendor/serveroshq/test-package'), { recursive: true, force: true });
        if (madeVendor) fs.rmSync(vendor, { recursive: true, force: true });
    }
});

test('workspace pages carry the sections and settings pages packages add, for who may see them', async () => {
    const ext = setExtensions(new Extensions());
    ext.addNavItem(
        new NavItem({
            key: 'ledger',
            label: 'Ledger',
            icon: 'credit-card',
            path: '/ledger',
            group: 'workspace',
            components: ['workspace/Ledger'],
            after: 'members',
            visible: async (workspace, user) => user !== null && user.getKey() === (await ownerOf(workspace)).getKey(),
        }),
    );
    ext.addSettingsItem(
        new SettingsItem({
            key: 'sso-extension',
            label: 'Single sign-on',
            icon: 'lock',
            path: '/settings/sso-extension',
            group: 'workspace',
            component: 'workspace/settings/SsoExtension',
            keywords: 'saml oidc',
            sections: [{ label: 'Connections', anchor: 'connections' }],
            visible: (workspace) => workspace.hasFeature(Feature.CustomDomains),
        }),
    );

    const pro = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const business = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const member = await UserFactory.new().create();
    await pro.members().attach(member, { role: 'admin' });

    (await actingAs(await ownerOf(pro)).get(workspaceUrlForExtensions(pro, '/'))).assertInertia((page) =>
        page
            .where('extensions.nav.0.key', 'ledger')
            .where('extensions.nav.0.path', '/ledger')
            .where('extensions.nav.0.after', 'members')
            .where('extensions.nav.0.components', ['workspace/Ledger'])
            .where('extensions.settings', []),
    );

    (await actingAs(member).get(workspaceUrlForExtensions(pro, '/'))).assertInertia((page) => page.where('extensions.nav', []));

    (await actingAs(await ownerOf(business)).get(workspaceUrlForExtensions(business, '/'))).assertInertia((page) =>
        page
            .where('extensions.settings.0.key', 'sso-extension')
            .where('extensions.settings.0.group', 'workspace')
            .where('extensions.settings.0.sections.0.anchor', 'connections')
            .where('extensions.settings.0.sections.0.keywords', ''),
    );
});

test('with nothing registered, workspace pages share empty lists and no upgrade link', async () => {
    setExtensions(new Extensions());
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/'))).assertInertia((page) =>
        page.where('extensions.nav', []).where('extensions.settings', []).where('upgrade', null),
    );

    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/settings/domains'))).assertInertia((page) => page.where('billingUrl', null));
});

test('a package’s routes can be off limits while viewing as someone, with its own message', () => {
    const ext = new Extensions();
    ext.offLimitsWhileViewingAs(['workspace.ledger.pay'], 'No paying as them.');

    expect(ext.offLimitsMessage('workspace.ledger.pay')).toBe('No paying as them.');
    expect(ext.offLimitsMessage('workspace.home')).toBeNull();
    expect(ext.offLimitsMessage(null)).toBeNull();
});

test('a package’s middleware runs on every workspace route, after the sign-in checks', async () => {
    extensions().addMiddleware(Extensions.WORKSPACE, 'ExtensionsTestMiddleware');
    reloadRoutesWithExtensions();

    const middleware = (routeByName('workspace.home') as RouteDef).middleware;
    const at = (cls: string) => middleware.indexOf(cls);
    expect(at('ExtensionsTestMiddleware')).toBeGreaterThanOrEqual(0);
    expect(at('ExtensionsTestMiddleware')).toBeGreaterThan(at('App\\Http\\Middleware\\RequireWorkspaceTwoFactor'));
    expect(at('ExtensionsTestMiddleware')).toBeLessThan(at('App\\Http\\Middleware\\RecordWorkspaceVisit'));

    const workspace = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/'))).assertOk().assertHeader('X-Extension-Middleware', 'ran');
});

test('a package’s sign-in middleware runs on every workspace route, between the Google sign-in check and two-factor', async () => {
    extensions().addMiddleware(Extensions.WORKSPACE_SIGN_IN, 'ExtensionsTestMiddleware');
    reloadRoutesWithExtensions();

    const middleware = (routeByName('workspace.home') as RouteDef).middleware;
    const at = (cls: string) => middleware.indexOf(cls);
    expect(at('ExtensionsTestMiddleware')).toBeGreaterThanOrEqual(0);
    expect(at('ExtensionsTestMiddleware')).toBeGreaterThan(at('App\\Http\\Middleware\\RequireWorkspaceGoogleSignIn'));
    expect(at('ExtensionsTestMiddleware')).toBeLessThan(at('App\\Http\\Middleware\\RequireWorkspaceTwoFactor'));

    const workspace = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/'))).assertOk().assertHeader('X-Extension-Middleware', 'ran');
});

test('there are only five middleware slots', () => {
    expect(() => extensions().addMiddleware('docs', 'ExtensionsTestMiddleware')).toThrow(expect.objectContaining({ name: 'InvalidArgumentException' }));
});

test('a package’s trial cards see a new trial workspace before it’s saved, and only that one', async () => {
    const cards = new ExtensionsTestTrialCards();
    app.instance('trialCards', cards);
    const owner = await UserFactory.new().create();

    const workspace = await createWorkspace().create(owner);
    const second = await createWorkspace().create((await owner.fresh())!, null, 'Second');

    expect(cards.assigned).toEqual([[owner.id, false]]);
    expect(workspace.name).toBe('Picked for a card');
    expect(second.name).toBe('Second');
});

test('a trial past its end keeps its plan only while a package says its first charge is on the way', async () => {
    const cards = new ExtensionsTestTrialCards();
    app.instance('trialCards', cards);
    const workspace = await WorkspaceFactory.new().trialExpired().create();

    expect(workspace.effectivePlan()).toBeNull();

    cards.awaiting = true;
    expect(workspace.effectivePlan()).toBe(Workspace.TRIAL_PLAN);
    expect((await WorkspaceFactory.new().onPlan(Plan.Essential).create()).effectivePlan()).toBe(Plan.Essential);
});

test('with no package asking for a card, the welcome flow never does', async () => {
    app.instance('trialCards', NoTrialCards);
    const workspace = await WorkspaceFactory.new().welcoming().create();

    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/welcome')))
        .assertOk()
        .assertInertia((page) => page.component('welcome/Welcome').where('cardRequired', false).where('cardTrialDays', 0).where('cardVerifyUrl', null));

    (await actingAs(await ownerOf(workspace)).postJson(workspaceUrlForExtensions(workspace, '/welcome/card'), { plan: 'pro', interval: 'monthly' })).assertForbidden();
});

test('what packages add shows on workspace pages whose routes have no name, like the tab pages', async () => {
    const ext = extensions();
    ext.addNavItem(new NavItem({ key: 'probe', label: 'Probe', icon: 'settings', path: '/probe', group: 'workspace' }));
    ext.setUpgradeLink(new UpgradeLink('Plans', 'workspace.home'));

    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspaceUrlForExtensions(workspace, '/backups/history')))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('upgrade.label', 'Plans')
                .where('upgrade.href', '/' + workspace.slug)
                .where('extensions.nav', (nav: { key: string }[]) => nav.some((item) => item.key === 'probe')),
        );
});

test('pages outside the workspace group get no upgrade link or package sections, even with a workspace in the address', async () => {
    const admin = await UserFactory.new().create({ is_admin: true });
    const workspace = await WorkspaceFactory.new().create();
    extensions().setUpgradeLink(new UpgradeLink('Plans', 'workspace.home'));
    testRoute('get', 'test/workspaces/{workspace}', () => inertia('settings/Profile'), { middleware: ['web', 'auth'], bindings: { workspace: 'App\\Models\\Workspace' } });

    (await actingAs(admin).get(`/test/workspaces/${workspace.id}`)).assertInertia((page) => page.where('upgrade', null).where('extensions', null));
});

test('a package can add props to a panel page and fields to each member', async () => {
    const ext = extensions();
    ext.addPageProps('workspace/settings/Members', (req, workspace) => ({
        ledgerNote: `${workspace?.slug ?? ''} for ${req.user<User>()?.name ?? ''}`,
    }));
    ext.addMemberProps((_workspace, userIds) => Object.fromEntries(userIds.map((id) => [id, { ledger: true }])));

    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspaceUrlForExtensions(workspace, '/settings/members')))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Members').where('ledgerNote', `${workspace.slug} for ${owner.name}`).where('members.0.ledger', true));

    expect(await ext.pagePropsFor('workspace/settings/General', new Request('https://serveros.test/'), workspace)).toEqual({});
});

test('a package answers errors on its own endpoints first, and leaves the rest alone', async () => {
    extensions().addExceptionRenderer((_e, req) => (req.is('ledger-api/*') ? new JsonResponse({ ledger: 'gone' }, 418) : null));

    (await getJson('/ledger-api/nothing-here')).assertStatus(418).assertJson({ ledger: 'gone' });
    (await getJson('/api/v1/nothing-here')).assertNotFound().assertJsonPath('error.type', 'not_found');
});

test('a package’s web middleware at the end runs last in the web group, on every web request', async () => {
    const web = (routeByName('home') as RouteDef).middlewareResolved;
    expect(web[web.length - 1]).toBe(`App\\Http\\Middleware\\RunPackageWebMiddleware:${Extensions.WEB_END}`);
    expect(web.indexOf('App\\Http\\Middleware\\AllowWorkspacePasskeys')).toBe(web.length - 2);

    extensions().addMiddleware(Extensions.WEB_END, 'ExtensionsTestMiddleware');

    (await get('/login')).assertOk().assertHeader('X-Extension-Middleware', 'ran');
});

test('signing up tells the packages about the new account before its workspace, and asks where it came from', async () => {
    setConfig({ 'services.ntfy.topic': 'team' });
    Queue.fake([SendNtfy]);
    Event.fake([WorkspaceCreated]);
    const hooks = new (class extends SignUpHooks {
        seen: [string, number][] = [];

        override async signedUp(_req: Request, user: User): Promise<void> {
            this.seen.push([user.email, await user.ownedWorkspaces().count()]);
        }

        override source(): string | null {
            return 'a test';
        }
    })();
    extensions().addSignUpHooks(hooks);

    await post(route('register.store'), {
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        password: 'password',
        password_confirmation: 'password',
    });

    const ada = await User.query().where('email', 'ada@example.com').firstOrFail();
    expect(hooks.seen).toEqual([['ada@example.com', 0]]);
    Event.assertDispatched(WorkspaceCreated, (event: WorkspaceCreated) => (event.owner as unknown as User).is(ada) && (event.workspace as unknown as Workspace).owner_id === ada.id);
    Queue.assertPushed(SendNtfy, (push: SendNtfy) => push.title === 'New signup' && push.message.endsWith(' from a test'));
});

test('a package’s website pages get its root view and their own asset version; with none, every page is the panel’s', () => {
    const ext = setExtensions(new Extensions());
    const request = new Request(`https://${config('app.domain')}/somewhere`);
    const page = (name: string): RouteDef => ({ ...(routeByName('home') as RouteDef), uri: 'somewhere', name });
    request.route = { def: page('site.page'), parameters: {}, bound: {} };

    expect(rootView(request)).toBe('app');
    expect(shouldServerRender(request)).toBe(false);
    expect(String(version(request))).not.toMatch(/^marketing-/);

    ext.setMarketingSite(new MarketingSite({ rootView: 'site::page', routes: ['site.*'] }));

    expect(rootView(request)).toBe('site::page');
    expect(shouldServerRender(request)).toBe(true);
    expect(String(version(request))).toMatch(/^marketing-/);

    request.route = { def: page('other'), parameters: {}, bound: {} };
    expect(rootView(request)).toBe('app');
});

void CreateWorkspace;

test('a package’s model casts apply to the workspace, under the model’s own', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: '["a","b"]' });
    expect(workspace.getAttribute('name')).toBe('["a","b"]');
    extensions().addModelCasts('App\\Models\\Workspace', { name: 'array', plan: 'string', id: 'string' });
    expect(workspace.getAttribute('name')).toEqual(['a', 'b']);
    expect(typeof workspace.getAttribute('id')).toBe('number');
    const fresh = (await Workspace.query().find(workspace.id))!;
    expect(fresh.getCasts().name).toBe('array');
    expect(fresh.getAttribute('name')).toEqual(['a', 'b']);
    // The model's own cast wins over a package's cast of the same column.
    expect(fresh.getCasts().plan).toBe(Workspace.casts.plan);
});

// The proxy routes a browser's first request before bootHttp() imports the providers (single sign-on's limiters and middleware).
test('a provider loaded after the extensions were made still boots into them', () => {
    const made = extensions();
    const booted: Extensions[] = [];
    onExtensionsBoot((e) => booted.push(e));
    expect(booted).toHaveLength(1);
    expect(booted[0]).toBe(made);

    // Routes compiled before it get its workspace sign-in middleware (RequireWorkspaceSso's slot).
    expect(routeByName('workspace.home')?.middleware).not.toContain('LateSignInMiddleware');
    const LateSignInMiddleware: Middleware = async (req, next) => next(req);
    onExtensionsBoot((e) => e.addMiddleware(Extensions.WORKSPACE_SIGN_IN, LateSignInMiddleware));
    expect(routeByName('workspace.home')?.middleware).toContain('LateSignInMiddleware');
});

test('two packages sharing a prop: the later one’s value, unless it lazily comes to nothing', async () => {
    const ext = new Extensions();
    ext.addSharedProps(() => ({ notice: () => 'first', name: 'first', only: 'first' }));
    ext.addSharedProps(() => ({ notice: () => null, name: 'second' }));

    const notice = async (props: Record<string, unknown>) => (props.notice as () => unknown)();
    const props = await ext.sharedPropsFor(new Request('https://serveros.test/'));
    expect(await notice(props)).toBe('first');
    expect(props.name).toBe('second');
    expect(props.only).toBe('first');

    ext.addSharedProps(() => ({ notice: () => 'third' }));
    expect(await notice(await ext.sharedPropsFor(new Request('https://serveros.test/')))).toBe('third');
});
