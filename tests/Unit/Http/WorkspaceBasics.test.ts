/**
 * The workspace basics every workspace page gets, checked against PHP
 * (fixtures from port/oracle/probes/WorkspaceBasicsProbeTest.php, same seed and requests):
 * shared props (workspaceTheme, setupGuide/setupStepsLeft, githubAppSetup, extensions,
 * upgrade, workspaces[].host), RecordWorkspaceVisit, custom domains (ResolveCustomDomain,
 * route() on a workspace's own domain, SendToCustomDomain) and canManage.
 */
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { config as config_ } from '@/server/laravel/config';
import { canManage } from '@/server/http/controllers/GitHubAppSetupController';
import { classify } from '@/server/http/entry';
import { inertia } from '@/server/http/inertia';
import { routedUrl } from '@/server/http/middleware/app/ResolveCustomDomain';
import { addRoute, removeLastExtraRoute, route } from '@/server/http/router';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { AdminNavItem } from '@/server/support/Extensions/AdminNavItem';
import { extensions } from '@/server/support/Extensions/Extensions';
import { NavItem } from '@/server/support/Extensions/NavItem';
import { SettingsItem } from '@/server/support/Extensions/SettingsItem';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, testClient, testRoute, travelTo } from '@tests/harness';
import { inertiaVersion } from '@/server/http/middleware/app/HandleInertiaRequests';
import { fixture } from './support';

function probeRoute(): void {
    const def = testRoute('get', '{workspace:slug}/probe', () => inertia('Probe', {}), {
        name: 'workspace.probe',
        middleware: ['web', 'auth', 'App\\Http\\Middleware\\RecordWorkspaceVisit', 'App\\Http\\Middleware\\SendToCustomDomain'],
        bindings: { workspace: 'App\\Models\\Workspace' },
        domain: { cloud: 'dashboard', 'self-hosted': 'dashboard' },
    });
    // {workspace:slug}: bound by slug, like the workspace route group.
    removeLastExtraRoute();
    addRoute({ ...def, bindingFields: { workspace: 'slug' } });
}

function probeExtensions(): void {
    const ext = extensions();
    ext.setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));
    ext.addNavItem(new NavItem({ key: 'ledger', label: 'Ledger', icon: 'book', path: 'ledger', group: 'manage', components: ['ledger/Index'], after: 'machines' }));
    ext.addNavItem(new NavItem({ key: 'hidden', label: 'Hidden', icon: 'x', path: 'hidden', group: 'manage', visible: () => false }));
    ext.addSettingsItem(
        new SettingsItem({
            key: 'sso',
            label: 'Single sign-on',
            icon: 'key',
            path: 'settings/sso',
            group: 'workspace',
            component: 'settings/Sso',
            keywords: 'saml',
            sections: [{ label: 'Domains', anchor: 'domains' }],
            description: 'Sign in with your IdP',
        }),
    );
    const yes = () => true;
    ext.addAdminNavItem(new AdminNavItem({ key: 'sales', label: 'Sales', icon: 'chart', path: '/admin/sales', group: 'growth', visible: yes }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'leads', label: 'Leads', icon: 'user', path: '/admin/leads', group: 'growth', before: 'sales', visible: yes }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'deals', label: 'Deals', icon: 'coins', path: '/admin/deals', group: 'growth', after: 'notes', visible: yes }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'notes', label: 'Notes', icon: 'note', path: '/admin/notes', group: 'growth', after: 'sales', visible: yes }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'lost', label: 'Lost', icon: 'x', path: '/admin/lost', group: 'growth', before: 'nowhere', visible: yes }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'staff-only', label: 'Staff', icon: 'x', path: '/admin/staff', group: 'customers' }));
    ext.addAdminNavItem(new AdminNavItem({ key: 'status', label: 'Status', icon: 'wrench', path: 'https://status.example', group: 'tools', badge: 'new', external: true, visible: () => true }));
}

async function seed(): Promise<{ owner: User; member: User; acme: Workspace; other: Workspace }> {
    travelTo(new Date('2026-12-03T10:00:00Z'));
    const owner = (await UserFactory.new().create({ name: 'Ada Owner', email: 'ada@example.com' })) as User;
    const member = (await UserFactory.new().create({ name: 'Bo Member', email: 'bo@example.com' })) as User;
    const acme = (await WorkspaceFactory.new().create({ owner_id: owner.id, name: 'Acme', slug: 'acme' })) as Workspace;
    await acme.members().attach(member, { role: 'member' });
    const other = (await WorkspaceFactory.new().create({ owner_id: owner.id, name: 'Beta', slug: 'beta' })) as Workspace;
    await other.members().attach(member, { role: 'admin' });
    await MachineFactory.new().for(acme).create({ name: 'web-1', services_count: 1, last_backup_at: new Date() });
    await acme.forceFill({ theme_css: 'body { color: red; }\n', theme_draft_css: 'body { color: blue; }\n', theme_draft_user_id: owner.id }).save();
    return { owner, member, acme, other };
}

test('a workspace page shares what PHP shares', async () => {
    const { owner, member, acme } = await seed();
    probeRoute();
    probeExtensions();

    const props = { ...(await actingAs(owner).get(Dashboard.url('acme', '/probe'))).assertOk().inertiaPage().props };
    delete props.auth;
    expect(props).toEqual(fixture('workspace_basics_owner.json'));

    const off = (await actingAs(member).get(Dashboard.url('acme', '/probe?theme=off'))).assertOk().inertiaPage().props;
    expect({ workspaceTheme: off.workspaceTheme, setupGuide: off.setupGuide, setupStepsLeft: off.setupStepsLeft, githubAppSetup: off.githubAppSetup }).toEqual(
        fixture('workspace_basics_member.json'),
    );

    const expected = fixture<Record<string, unknown>>('workspace_basics_extensions.json');
    const ext = extensions();
    const visits = await db().selectFrom('workspace_visits').select(['workspace_id', 'user_id', 'day', 'source']).orderBy('id').execute();
    expect({
        nav: await ext.navFor(acme, owner),
        settings: await ext.settingsFor(acme, owner),
        upgrade: ext.upgradeFor(acme),
        adminNavAdmin: await ext.adminNavFor(owner.forceFill({ is_admin: true })),
        adminNavGuest: await ext.adminNavFor(null),
        visits: visits.map((v) => ({ ...v, day: String(v.day).slice(0, 10) })),
    }).toEqual(expected);
});

test('a workspace’s own domain serves it, and its URLs point there', async () => {
    const { member, acme } = await seed();
    probeRoute();
    await acme.domains().create({ purpose: 'dashboard', hostname: 'ops.acme.test', state: 'active', verified_at: new Date() });
    await CustomDomains.forget();

    const page = (await actingAs(member).get('https://ops.acme.test/probe')).assertOk().inertiaPage();
    const sent = await actingAs(member).get(Dashboard.url('acme', '/probe?x=1'));

    // Outside a request the sync readers need the map loaded first (PHP reads it lazily).
    await CustomDomains.map();
    const props = page.props as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect({
        url: page.url,
        workspaces: props.workspaces,
        workspaceBase: props.workspaceBase,
        setupGuideHrefs: (props.setupGuide.groups as { steps: { href: string }[] }[]).flatMap((g) => g.steps.map((s) => s.href)),
        themeSettingsUrl: props.workspaceTheme.settingsUrl,
        sendToCustomDomain: [sent.status, sent.headers.get('location')],
        routes: {
            home: route('workspace.home', { workspace: 'acme' }),
            machines: route('workspace.machines.index', { workspace: 'acme' }),
            machinesQuery: route('workspace.machines.index', { workspace: 'acme', tab: 'all' }),
            machinesRelative: route('workspace.machines.index', { workspace: 'acme' }, false),
            homeRelative: route('workspace.home', { workspace: 'acme' }, false),
            beta: route('workspace.machines.index', { workspace: 'beta' }),
            mcp: route('mcp', { workspace: 'acme' }),
            go: route('workspace.domains.go', { workspace: 'acme', to: '/machines' }),
        },
        resolve: {
            ops: await CustomDomains.resolve('OPS.acme.test'),
            dashboard: await CustomDomains.resolve(Dashboard.host()),
            unknown: await CustomDomains.resolve('nope.example'),
        },
        host: acme.host(),
        wsUrl: acme.url('machines'),
    }).toEqual(fixture('workspace_basics_custom_domain.json'));
});

test('only the install’s admin may set up the GitHub App', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    const first = (await UserFactory.new().create()) as User;
    const second = (await UserFactory.new().create()) as User;
    const admin = (await UserFactory.new().create({ is_admin: true })) as User;
    const mine = (await WorkspaceFactory.new().create({ owner_id: first.id })) as Workspace;
    const theirs = (await WorkspaceFactory.new().create({ owner_id: second.id })) as Workspace;
    const admins = (await WorkspaceFactory.new().create({ owner_id: admin.id })) as Workspace;
    await mine.members().syncWithoutDetaching({ [second.id]: { role: 'admin' } });

    const out: Record<string, boolean> = {
        firstOwner: await canManage(first, mine),
        secondOwner: await canManage(second, theirs),
        adminOwner: await canManage(admin, admins),
        notOwner: await canManage(second, mine),
        guest: await canManage(null, mine),
    };
    config({ 'serveros.edition': 'cloud' });
    out.cloud = await canManage(first, mine);
    expect(out).toEqual(fixture('workspace_basics_github_app.json'));
});

test('a custom domain serves only its own workspace', async () => {
    const { member, acme } = await seed();
    probeRoute();
    await acme.domains().create({ purpose: 'dashboard', hostname: 'ops.acme.test', state: 'active', verified_at: new Date() });
    await CustomDomains.forget();

    (await actingAs(member).get('https://ops.acme.test/acme/probe')).assertOk();
    (await actingAs(member).get('https://ops.acme.test/beta/probe')).assertNotFound();
    (await actingAs(member).get('https://elsewhere.acme.test/probe')).assertNotFound();
});

test('the proxy picks page or dispatch by the route a custom domain becomes', async () => {
    const { acme } = await seed();
    await acme.domains().create({ purpose: 'dashboard', hostname: 'ops.acme.test', state: 'active', verified_at: new Date() });
    await CustomDomains.forget();
    const html = new Headers({ accept: 'text/html' });

    // Raw, `/` on any host is the marketing home route; on acme's domain it is the workspace home page.
    expect(classify('GET', 'https://ops.acme.test/', html)).toBe('dispatch');
    const routed = await routedUrl('GET', 'https://ops.acme.test/?tab=all');
    expect(routed).toBe(Dashboard.url('acme') + '?tab=all');
    expect(classify('GET', routed, html)).toBe('page');

    expect(await routedUrl('GET', Dashboard.url('acme', '/machines'))).toBe(Dashboard.url('acme', '/machines'));
    expect(await routedUrl('GET', 'https://ops.acme.test/beta/machines')).toBe('https://ops.acme.test/beta/machines');
});

test('the dashboard sends a workspace to its own domain, and that domain keeps its own session cookie', async () => {
    const { member, acme } = await seed();
    probeRoute();
    await acme.domains().create({ purpose: 'dashboard', hostname: 'ops.acme.test', state: 'active', verified_at: new Date() });
    await CustomDomains.forget();
    config({ 'session.domain': '.serveros.test' });

    const url = Dashboard.url('acme', '/probe?x=1');
    const plain = await actingAs(member).get(url);
    const json = await actingAs(member).getJson(url);
    const inertiaVisit = await actingAs(member).withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Version': inertiaVersion() }).get(url);
    testClient().flushHeaders();
    const cookieDomain = (res: typeof plain) => [...res.baseResponse.cookies].reverse().find((c) => c.name === String(config_('session.cookie')))?.domain ?? null;
    const dashboard = await testClient().get(Dashboard.url('acme', '/probe'));
    const custom = await testClient().get('https://ops.acme.test/probe');

    expect({
        plain: [plain.status, plain.headers.get('location')],
        json: json.status,
        inertia: [inertiaVisit.status, inertiaVisit.headers.get('x-inertia-location')],
        sessionCookieDomain: { dashboard: cookieDomain(dashboard), custom: cookieDomain(custom) },
    }).toEqual(fixture('workspace_basics_send.json'));
});
