/** tests/Feature/CustomDomainsTest.php */
import { beforeEach, expect, test, vi } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { CUSTOM_DOMAIN_SESSION_KEY } from '@/server/http/middleware/app/workspaceHosts';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { MemoizedStore, Repository } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { resetRootScope } from '@/server/context';
import { config as readConfig } from '@/server/laravel/config';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { StatusPage } from '@/server/models/StatusPage';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { extensions, SignInHooks } from '@/server/support/Extensions/Extensions';
import type { Request } from '@/server/http/Request';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import {
    actingAs,
    assertAuthenticatedAs,
    assertGuest,
    call,
    config,
    del,
    get,
    patch,
    post,
    postJson,
    route,
    testRoute,
    testSession,
    withHeader,
    withServerVariables,
    withSession,
} from '@tests/harness';
import { logout } from '@tests/Support/Socialite';

let live: string[] = [];

function cfLive(set: string[] | null = null): string[] {
    if (set !== null) live = set;
    return live;
}

function cfHostname(hostname: string, status = 'pending', ssl = 'pending_validation'): Record<string, unknown> {
    return {
        success: true,
        errors: [],
        result: {
            id: 'cf-' + hostname,
            hostname,
            status,
            ssl: { status: ssl, validation_errors: [] },
            ownership_verification: { type: 'txt', name: '_cf-custom-hostname.' + hostname, value: 'abc-123' },
            verification_errors: status === 'active' ? [] : ['custom hostname does not CNAME to this zone.'],
        },
    };
}

beforeEach(async () => {
    config({ 'services.cloudflare.token': 'cf-token', 'services.cloudflare.zone_id': 'zone-1', 'services.cloudflare.cname_target': 'customers.serveros.com' });
    await CustomDomains.forget();
    cfLive([]);

    Http.fake({
        'api.cloudflare.com/*': (request: HttpRequest) => {
            const hostname = request.method() === 'POST' ? String(request.get('hostname')) : request.url().split('/').pop()!.replace('cf-', '');
            if (request.method() === 'DELETE') {
                return Http.response({ success: true, errors: [], result: { id: 'cf-' + hostname } });
            }
            const isLive = cfLive().includes(hostname);

            return Http.response(cfHostname(hostname, isLive ? 'active' : 'pending', isLive ? 'active' : 'pending_validation'));
        },
    });
});

async function domainWorkspace(plan: Plan = Plan.Business, slug = 'acme'): Promise<[Workspace, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create({ slug });

    return [workspace, Dashboard.url(workspace.slug, '/settings/domains')];
}

async function liveDomain(workspace: Workspace, hostname = 'ops.acme.test', purpose: string = WorkspaceDomain.DASHBOARD): Promise<WorkspaceDomain> {
    const domain = await CustomDomains.connect(workspace, purpose, hostname);
    cfLive([...cfLive(), hostname]);
    await CustomDomains.refresh(domain);

    return (await domain.fresh()) as WorkspaceDomain;
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

const session = (key: string) => testSession().get(key, null);
const appUrl = () => String(readConfig('app.url') ?? '').replace(/\/+$/, '');
const appDomain = () => String(readConfig('app.domain') ?? '');

test('connecting a domain asks Cloudflare and shows the records to add', async () => {
    const [workspace, url] = await domainWorkspace();
    actingAs(await ownerOf(workspace));
    (await post(url, { purpose: 'dashboard', hostname: 'https://OPS.acme.test/' })).assertRedirect();

    const domain = (await WorkspaceDomain.query().sole()) as WorkspaceDomain;
    expect(domain.hostname).toBe('ops.acme.test');
    expect(domain.state).toBe('pending');
    expect((domain.verification as Record<string, unknown>).records).toEqual([
        { type: 'CNAME', name: 'ops.acme.test', value: 'customers.serveros.com' },
        { type: 'TXT', name: '_cf-custom-hostname.ops.acme.test', value: 'abc-123' },
    ]);
    Http.assertSent(
        (request) => request.get('hostname') === 'ops.acme.test' && (request.get('ssl') as Record<string, unknown>)?.method === 'http' && request.hasHeader('Authorization', 'Bearer cf-token'),
    );

    actingAs(await ownerOf(workspace));
    (await get(url))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Domains').where('dashboard.state', 'pending').where('dashboard.records.0.value', 'customers.serveros.com').where('allowed', true));
});

test('only Scale workspaces, only subdomains, never ours', async () => {
    const [pro, proUrl] = await domainWorkspace(Plan.Pro, 'acme-pro');
    actingAs(await ownerOf(pro));
    (await post(proUrl, { purpose: 'dashboard', hostname: 'ops.acme.test' })).assertSessionHasErrors('hostname');

    const [workspace, url] = await domainWorkspace();
    for (const bad of ['acme.test', 'x.' + appDomain(), 'not a domain', '10.0.0.1']) {
        actingAs(await ownerOf(workspace));
        (await post(url, { purpose: 'dashboard', hostname: bad })).assertSessionHasErrors('hostname');
    }
    expect(await WorkspaceDomain.query().count()).toBe(0);
});

test('a live domain serves the dashboard, and links point at it, except MCP', async () => {
    const [workspace] = await domainWorkspace();
    const domain = await liveDomain(workspace);

    expect(domain.state).toBe('active');
    expect(domain.verification).toBeNull();
    expect(workspace.host()).toBe('ops.acme.test');
    expect(route('workspace.machines.index', { workspace: 'acme' })).toBe('https://ops.acme.test/machines');
    expect(route('workspace.home', { workspace: 'acme' })).toBe('https://ops.acme.test');
    expect(route('mcp', { workspace: 'acme' })).toBe(Dashboard.url('acme', '/mcp'));
    expect(await Activity.query().pluck('action')).toEqual(expect.arrayContaining(['domain.add', 'domain.active']));

    actingAs(await ownerOf(workspace));
    (await get('https://ops.acme.test/machines')).assertOk().assertInertia((page) => page.component('workspace/Machines').where('workspace.host', 'ops.acme.test'));

    await logout();
    (await get('https://ops.acme.test/machines')).assertRedirect('https://ops.acme.test/login');

    (await get('https://elsewhere.acme.test/machines')).assertNotFound();
});

test('a page reads the domain map once, however many workspaces the switcher lists', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    for (const other of await WorkspaceFactory.new().count(5).create()) {
        await other.members().attach(member, { role: 'member' });
    }

    // A warm cache, as on every request after the first, and nothing kept from this one.
    await CustomDomains.map();
    resetRootScope();

    // Event::listen(RetrievingKey::class): the port's cache fires no events, so count the reads of the
    // repositories that would fire it (Cache::memo()'s repository has events off, as in Laravel).
    let reads = 0;
    const original = Repository.prototype.get;
    const spy = vi.spyOn(Repository.prototype, 'get').mockImplementation(function (this: Repository, key: string) {
        if (key.startsWith('workspace-domains:') && !(this.getStore() instanceof MemoizedStore)) reads++;
        return original.call(this, key);
    } as typeof original);

    try {
        (await actingAs(member).get('https://ops.acme.test/projects'))
            .assertOk()
            .assertInertia((page) => page.component('workspace/Projects').has('workspaces', 6).where('workspace.host', 'ops.acme.test'));
    } finally {
        spy.mockRestore();
    }

    expect(reads).toBe(1);
});

test('a domain serves its own workspace at its root, and no other workspace', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const [other] = await domainWorkspace(Plan.Business, 'other');
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    await other.members().attach(member, { role: 'member' });

    (await actingAs(member).get('https://ops.acme.test/'))
        .assertOk()
        .assertInertia((page) => page.component('workspace/Home').where('workspace.slug', 'acme').where('workspaceBase', '').url('/'));
    (await actingAs(member).get('https://ops.acme.test/projects')).assertOk().assertInertia((page) => page.component('workspace/Projects').url('/projects'));
    (await actingAs(member).post('https://ops.acme.test/projects', { name: 'Shop' })).assertRedirect();
    expect(await workspace.projects().where('name', 'Shop').exists()).toBe(true);
    (await actingAs(member).get('https://ops.acme.test/acme/projects')).assertOk();

    (await actingAs(member).get('https://ops.acme.test/other')).assertNotFound();
    (await actingAs(member).get('https://ops.acme.test/other/machines')).assertNotFound();
    (await get('https://ops.acme.test/nope')).assertNotFound();
    (await actingAs(member).get('https://ops.acme.test/login')).assertRedirect();
});

test('the dashboard host hands people over to the domain, signed in', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const sub = Dashboard.url(workspace.slug);
    const owner = await ownerOf(workspace);

    (await get('https://acme.' + appDomain() + '/machines')).assertStatus(301).assertRedirect(`${sub}/machines`);

    actingAs(owner);
    (await get(`${sub}/machines`)).assertRedirect(`${sub}/domains/go?to=%2Fmachines`);
    actingAs(owner);
    const go = (await get(`${sub}/domains/go?to=/machines`)).assertRedirect().headers.get('Location')!;
    expect(go.startsWith('https://ops.acme.test/_domain/handoff/')).toBe(true);

    await logout();
    (await get(go)).assertRedirect('/machines');
    await assertAuthenticatedAs(owner);

    await logout();
    (await get(go)).assertRedirect('/login');
    await assertGuest();
});

test('a hand-off works only for the browser it was made for', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const sub = Dashboard.url(workspace.slug);
    const owner = await ownerOf(workspace);
    const go = async () => {
        actingAs(owner);
        withServerVariables({ REMOTE_ADDR: '203.0.113.7' });
        withHeader('User-Agent', 'Owner browser');
        return (await get(`${sub}/domains/go?to=/machines`)).headers.get('Location')!;
    };

    let link = await go();
    await logout();
    withServerVariables({ REMOTE_ADDR: '198.51.100.9' });
    withHeader('User-Agent', 'Owner browser');
    (await get(link)).assertRedirect('/login');
    await assertGuest();

    link = await go();
    await logout();
    withServerVariables({ REMOTE_ADDR: '203.0.113.7' });
    withHeader('User-Agent', 'curl');
    (await get(link)).assertRedirect('/login');
    await assertGuest();

    link = await go();
    await logout();
    withServerVariables({ REMOTE_ADDR: '203.0.113.7' });
    withHeader('User-Agent', 'Owner browser');
    (await get(link)).assertRedirect('/machines');
    await assertAuthenticatedAs(owner);
});

test('a live domain that stops pointing here stops getting hand-offs', async () => {
    const [workspace] = await domainWorkspace();
    const domain = await liveDomain(workspace);
    expect(await CustomDomains.dashboardHostFor(workspace.slug)).toBe('ops.acme.test');

    cfLive([]);
    await domain.forceFill({ checked_at: now().subMinutes(11) }).save();
    await artisan('domains:check').assertSuccessful();

    expect(((await domain.fresh()) as WorkspaceDomain).state).not.toBe('active');
    expect(await CustomDomains.dashboardHostFor(workspace.slug)).toBeNull();
});

test('the hand-off carries what a package adds to it, and gives it back there', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const member = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(member, { role: 'member' });
    const sub = Dashboard.url(workspace.slug);
    extensions().addSignInHooks(
        new (class extends SignInHooks {
            override handoff(req: Request): Record<string, unknown> {
                return { ledger: req.session().get('ledger') };
            }

            override receiveHandoff(req: Request, carried: Record<string, unknown>, user: User): void {
                req.session().put('ledger', String(carried.ledger) + ' for ' + user.email);
            }
        })(),
    );

    actingAs(member);
    withSession({ [GoogleTeamAccess.VIA]: 'google', ledger: 'kept' });
    const go = (await get(`${sub}/domains/go?to=/machines`)).headers.get('Location')!;
    await logout();
    testSession().flush();

    (await get(go)).assertRedirect('/machines');
    expect(session(GoogleTeamAccess.VIA)).toBe('google');
    expect(session('ledger')).toBe('kept for ada@acme.com');
});

async function fleetPage(workspace: Workspace, slug: string, isPublic = true): Promise<WorkspaceStatusPage> {
    const fleet = new WorkspaceStatusPage({ slug, enabled: true, public: isPublic, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    return fleet;
}

test('a status page can have its own hostname, or a path on the dashboard’s domain', async () => {
    const [workspace] = await domainWorkspace();
    await fleetPage(workspace, 'acme-status');
    await liveDomain(workspace);

    await CustomDomains.connect(workspace, WorkspaceDomain.STATUS, null, 'uptime');
    (await get('https://ops.acme.test/uptime'))
        .assertOk()
        .assertInertia((page) =>
            page.component('status/Show').where('status.title', workspace.name).url('/uptime').where('jsonUrl', 'https://ops.acme.test/uptime/status.json'),
        );
    (await get('https://ops.acme.test/uptime/status.json')).assertOk().assertJsonPath('title', workspace.name);

    await liveDomain(workspace, 'status.acme.test', WorkspaceDomain.STATUS);
    (await get('https://status.acme.test/')).assertOk().assertInertia((page) => page.component('status/Show'));
    (await get('https://status.acme.test/badge.svg')).assertOk();
    (await get('https://ops.acme.test/uptime')).assertNotFound();
});

test('Caddy may get certificates for ours and for connected domains only', async () => {
    const [workspace] = await domainWorkspace();
    await CustomDomains.connect(workspace, WorkspaceDomain.DASHBOARD, 'ops.acme.test');
    const ask = (domain: string, ip = '127.0.0.1') => call('GET', '/api/internal/tls-check', { domain }, {}, {}, { REMOTE_ADDR: ip });

    expect((await ask('ops.acme.test')).status).toBe(200);
    expect((await ask('acme.' + appDomain())).status).toBe(200);
    expect((await ask('evil.test')).status).toBe(404);
    expect((await ask('ops.acme.test', '203.0.113.9')).status).toBe(404);
});

test('disconnecting removes the hostname from Cloudflare, and the subdomain is home again', async () => {
    const [workspace] = await domainWorkspace();
    const domain = await liveDomain(workspace);

    actingAs(await ownerOf(workspace));
    (await del('https://ops.acme.test/settings/domains/' + domain.id)).assertRedirect(Dashboard.url('acme', '/settings/domains'));

    Http.assertSent((request) => request.method() === 'DELETE' && request.url().endsWith('/custom_hostnames/' + domain.cloudflare_id));
    expect(await WorkspaceDomain.query().count()).toBe(0);
    expect(workspace.host()).toBe(Dashboard.host());
    expect(workspace.url()).toBe(Dashboard.url('acme'));
});

test('status.{our domain} serves our own status page, when one is set', async () => {
    const [workspace] = await domainWorkspace();
    await fleetPage(workspace, 'serveros-qbml');
    const host = 'https://status.' + appDomain();

    (await get(`${host}/`)).assertRedirect();

    config({ 'serveros.status_page': 'serveros-qbml' });
    (await get(`${host}/`))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('status/Show')
                .url('/')
                .where('jsonUrl', `${host}/status.json`)
                .where('meta.image', (image: string) => image.startsWith(`${host}/og.png?v=`)),
        );
    (await get(`${host}/status.json`)).assertOk().assertJsonPath('title', workspace.name);
    (await get(`${host}/status/serveros-qbml/badge.svg`)).assertOk();
});

test('a private status page on its own hostname says so there, with a way to sign in on ours, and settings warn about it', async () => {
    const [workspace, url] = await domainWorkspace();
    await fleetPage(workspace, 'acme-status', false);
    await liveDomain(workspace, 'status.acme.test', WorkspaceDomain.STATUS);

    (await get('https://status.acme.test/'))
        .assertForbidden()
        .assertSee('This status page is private')
        .assertSee(workspace.name)
        .assertSee(appUrl() + '/status/acme-status', false);
    (await get('https://' + appDomain() + '/status/acme-status')).assertRedirect();

    (await actingAs(await ownerOf(workspace)).get(url))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('status.hostname', 'status.acme.test')
                .where('statusPages.0.fleet', true)
                .where('statusPages.0.public', false)
                .where('statusPages.0.settingsUrl', Dashboard.url('acme', '/settings/status-page')),
        );
});

test('a session handed off to a domain works only there', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const [other] = await domainWorkspace(Plan.Business, 'other');
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    await other.members().attach(member, { role: 'admin' });

    actingAs(member);
    const go = (await get(Dashboard.url(workspace.slug, '/domains/go?to=/machines'))).headers.get('Location')!;
    await logout();
    testSession().flush();

    (await get(go)).assertRedirect('/machines');
    (await get('https://ops.acme.test/machines')).assertOk();
    await assertAuthenticatedAs(member);

    (await get(other.url() + '/machines')).assertRedirect(appUrl() + '/login');
    await assertGuest();
    expect(session(CUSTOM_DOMAIN_SESSION_KEY)).toBeNull();
});

test('account settings on a domain open on ours, and the dashboard stays there', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const user = await ownerOf(workspace);
    const email = user.email;
    const main = appUrl();
    const sub = Dashboard.url(workspace.slug);

    actingAs(user);
    (await get('https://ops.acme.test/settings/security')).assertRedirect(`${sub}/settings/security`);
    actingAs(user);
    (await get('https://ops.acme.test/settings/api')).assertRedirect(`${sub}/settings/api`);
    actingAs(user);
    (await get('https://ops.acme.test/settings/security', { 'X-Inertia': 'true' })).assertStatus(409).assertHeader('X-Inertia-Location', `${sub}/settings/security`);
    actingAs(user);
    (await patch('https://ops.acme.test/settings/profile', { name: 'Mallory', email: 'mallory@example.com' })).assertRedirect(`${main}/settings/profile`);
    actingAs(user);
    (await get('https://ops.acme.test/oauth/authorize?client_id=x')).assertRedirect(`${main}/oauth/authorize?client_id=x`);
    actingAs(user);
    (await post('https://ops.acme.test/user/two-factor-authentication')).assertRedirect(`${main}/user/two-factor-authentication`);
    expect(((await user.fresh()) as User).email).toBe(email);
    expect(((await user.fresh()) as User).name).not.toBe('Mallory');

    actingAs(user);
    (await get('https://ops.acme.test/machines')).assertOk();

    testSession().flush();
    actingAs(user);
    (await get(`${sub}/settings/api`)).assertOk();
});

test('a package’s account routes on a domain open on ours too', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    testRoute('get', '/extension/account', () => 'here', { name: 'extension.account', middleware: ['web'] });
    const main = appUrl();

    actingAs(await ownerOf(workspace));
    (await get('https://ops.acme.test/extension/account')).assertOk().assertSee('here');

    extensions().addAccountRoutes(['extension.account']);
    actingAs(await ownerOf(workspace));
    (await get('https://ops.acme.test/extension/account')).assertRedirect(`${main}/extension/account`);
});

test('signing in on a domain doesn’t remember the browser', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role: 'member' });

    const response = await post('https://ops.acme.test/login', { email: user.email, password: 'password', remember: '1' });

    await assertAuthenticatedAs(user);
    expect([...response.baseResponse.cookies].some((cookie) => cookie.name.startsWith('remember_web_'))).toBe(false);
    expect(session(CUSTOM_DOMAIN_SESSION_KEY)).toBe('ops.acme.test');
});

async function domainStatusPage(workspace: Workspace, slug: string): Promise<StatusPage> {
    const page = new StatusPage({ slug, enabled: true, public: true, title: workspace.name + ' status', include_new: true, show_uptime: true, services: [] });
    page.machine_id = (await MachineFactory.new().for(workspace).create()).id;
    await page.save();

    return page;
}

test('a dashboard domain serves its own workspace’s status pages only', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    await domainStatusPage(workspace, 'acme-web');
    const [other] = await domainWorkspace(Plan.Business, 'other');
    await domainStatusPage(other, 'account-notice');

    (await get('https://ops.acme.test/status/acme-web')).assertOk();
    (await get('https://ops.acme.test/status/account-notice')).assertNotFound();
    (await get('https://ops.acme.test/status/account-notice/status.json')).assertNotFound();
    (await get('https://ops.acme.test/status/account-notice/badge.svg')).assertNotFound();
    (await get('https://ops.acme.test/status/account-notice/embed')).assertNotFound();
    (await get('https://ops.acme.test/status/account-notice/og.png')).assertNotFound();
    (await get('https://ops.acme.test/status/account-notice/feed.atom')).assertNotFound();
    (await postJson('https://ops.acme.test/status/account-notice/subscribe', { email: 'a@example.com' })).assertNotFound();
    (await get('https://' + appDomain() + '/status/account-notice')).assertOk();
});

test('a status domain follows its page when it’s renamed, and never serves a page someone else takes', async () => {
    const [workspace] = await domainWorkspace();
    const page = await domainStatusPage(workspace, 'acme-web');
    await CustomDomains.connect(workspace, WorkspaceDomain.STATUS, 'status.acme.test', null, 'acme-web');
    cfLive(['status.acme.test']);
    await CustomDomains.refresh(await WorkspaceDomain.query().sole());
    (await get('https://status.acme.test/')).assertOk().assertInertia((p) => p.where('status.title', workspace.name + ' status'));

    await page.update({ slug: 'acme-web-2' });
    expect((await WorkspaceDomain.query().sole()).status_page_slug).toBe('acme-web-2');
    (await get('https://status.acme.test/')).assertOk().assertInertia((p) => p.where('status.title', workspace.name + ' status'));

    const [other] = await domainWorkspace(Plan.Business, 'other');
    await domainStatusPage(other, 'acme-web');
    await (await page.related<Machine>('machine'))!.delete();
    await domainStatusPage(other, 'acme-web-2');
    (await get('https://status.acme.test/')).assertNotFound();
});

test('a session on a domain can’t reach the member’s other workspaces', async () => {
    const [workspace] = await domainWorkspace();
    await liveDomain(workspace);
    const [other] = await domainWorkspace(Plan.Business, 'other');
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    await other.members().attach(member, { role: 'admin' });
    const { MachineFactory } = await import('@tests/factories');
    const machine = await MachineFactory.new().for(other).create({ name: 'billing-db' });
    const main = appUrl();

    actingAs(member);
    (await get('https://ops.acme.test/workspaces/movable-machines', { Accept: 'application/json' })).assertRedirect(`${main}/workspaces/movable-machines`);
    actingAs(member);
    (await get('https://ops.acme.test/workspaces')).assertRedirect(`${main}/workspaces`);
    actingAs(member);
    (await post('https://ops.acme.test/workspaces', { name: 'Taken', machines: [machine.id] })).assertRedirect(`${main}/workspaces`);
    actingAs(member);
    (await post('https://ops.acme.test/invitations/abc/accept')).assertRedirect(`${main}/invitations/abc/accept`);

    expect(((await machine.fresh()) as typeof machine).workspace_id).toBe(other.id);
    expect(await (await import('@/server/models/Workspace')).Workspace.query().where('name', 'Taken').exists()).toBe(false);
});

test('a session from a domain ends once the domain is gone', async () => {
    const [workspace] = await domainWorkspace();
    const domain = await liveDomain(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    actingAs(member);
    (await get('https://ops.acme.test/machines')).assertOk();
    expect(session(CUSTOM_DOMAIN_SESSION_KEY)).toBe('ops.acme.test');

    await domain.delete();
    await CustomDomains.forget();

    (await get('https://ops.acme.test/settings/profile')).assertRedirect();
    await assertGuest();
});
