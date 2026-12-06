/** tests/Feature/SelfHostedFixesTest.php */
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { Feature } from '@/server/enums/Feature';
import type { Limit } from '@/server/enums/Limit';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { Scopes } from '@/server/mcp/Scopes';
import type { McpContext } from '@/server/mcp/McpContext';
import type { Tool } from '@/server/mcp/Tool';
import { McpToken } from '@/server/models/McpToken';
import { entitlements, type Entitlements } from '@/server/models/seams';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { DomainResolver } from '@/server/support/Domains/DomainResolver';
import { extensions } from '@/server/support/Extensions/Extensions';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, get, getJson, mcpCall, mcpKey, mcpRequest, post, travel, withHeader } from '@tests/harness';

async function fixesSelfHosted(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted', 'services.cloudflare.token': null, 'services.cloudflare.zone_id': null });
    app.forgetInstance('entitlements');
    extensions().setUpgradeLink(null);
    await db().updateTable('install_identity').set({ set_up_at: now() } as never).where('id', '=', 1).execute();
}

function fixesUrl(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

function fixesResolver(addresses: Record<string, string[]>, cnames: Record<string, string> = {}): void {
    app.instance(
        DomainResolver.KEY,
        new (class extends DomainResolver {
            override async addresses(domain: string): Promise<string[]> {
                return addresses[domain] ?? [];
            }

            override async cname(domain: string): Promise<string | null> {
                return cnames[domain] ?? null;
            }
        })(),
    );
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('a package’s tool guard refuses a tool through MCP and the REST API alike, and leaves the tool listed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    extensions().addToolGuard((tool: Tool, _context: McpContext) => (tool.name() === 'update_workspace' ? 'Not today.' : null));

    const callResult = await mcpCall(workspace, await mcpKey(workspace), 'update_workspace', { name: 'Renamed' });
    expect(callResult.error).toBe(true);
    expect(callResult.text).toContain('Not today.');
    const listed = (await mcpRequest(workspace, await mcpKey(workspace), 'tools/list')).json('result.tools') as { name: string }[];
    expect(listed.map((tool) => tool.name)).toContain('update_workspace');

    const [, key] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    (await withHeader('Authorization', `Bearer ${key}`).postJson('/api/v1/tools/update_workspace', { name: 'Renamed' })).assertForbidden().assertJsonPath('error.message', 'Not today.');
    expect(((await workspace.fresh()) as Workspace | null)?.name).not.toBe('Renamed');
});

test('a package’s head tags go in the page’s head, and there are none without one', async () => {
    const login = 'https://' + String(readConfig('app.domain')) + '/login';
    const before = (await get(login)).getContent();

    extensions().addHeadTag((page) => (page.component === 'auth/Login' ? '<meta name="x-test" content="yes">' : null));
    const html = (await get(login)).getContent();

    expect(html).toContain('<meta name="x-test" content="yes">');
    expect(html.indexOf('x-test')).toBeLessThan(html.indexOf('</head>'));
    expect(before).not.toContain('x-test');
});

test('a self-hosted install without billing has no billing permission or billing wording in roles', async () => {
    const cloud = [WorkspaceRole.description(WorkspaceRole.Owner, false), WorkspaceRole.description(WorkspaceRole.Admin, false), WorkspacePermission.offered(false)] as const;
    expect(cloud[0]).toBe('Full access, including billing.');
    expect(cloud[2]).toEqual(WorkspacePermission.cases());

    await fixesSelfHosted();
    const workspace = await WorkspaceFactory.new().create();
    const { Edition } = await import('@/server/support/Edition');
    const withoutBilling = await Edition.withoutBilling();

    expect(WorkspaceRole.description(WorkspaceRole.Owner, withoutBilling)).toBe('Full access, including deleting the workspace.');
    expect(WorkspaceRole.description(WorkspaceRole.Admin, withoutBilling)).toBe('Everything except deleting the workspace.');
    expect(WorkspacePermission.offered(withoutBilling)).not.toContain(WorkspacePermission.ManageBilling);

    actingAs(await ownerOf(workspace));
    (await get(fixesUrl(workspace, '/settings/members'))).assertInertia((page) =>
        page
            .where('permissions', (permissions: { value: string }[]) => !permissions.map((p) => p.value).includes('manage-billing'))
            .where('roles.0.permissions', (permissions: string[]) => !permissions.includes('manage-billing'))
            .where('roles.0.description', 'Full access, including deleting the workspace.'),
    );

    const roles = (await mcpCall(workspace, await mcpKey(workspace), 'list_roles')).data;
    expect(JSON.stringify(roles)).not.toContain('manage-billing');
    expect(JSON.stringify(roles)).not.toContain('leaves Scale');
});

test('locked paid features on a self-hosted install say they need a license, not a plan', async () => {
    await fixesSelfHosted();
    const workspace = await WorkspaceFactory.new().create();

    expect(workspace.hasFeature(Feature.CustomDomains)).toBe(false);
    (await actingAs(await ownerOf(workspace)).post(fixesUrl(workspace, '/settings/domains'), { purpose: 'dashboard', hostname: 'ops.acme.test' })).assertSessionHasErrors({
        hostname: 'Your own domains need a ServerOS license.',
    });
    (
        await actingAs(await ownerOf(workspace)).put(fixesUrl(workspace, '/settings/status-page'), {
            enabled: true,
            public: true,
            slug: 'acme-fleet',
            title: 'Acme',
            description: null,
            notice: null,
            notice_kind: null,
            show_uptime: true,
            machines: null,
        })
    ).assertSessionHasErrors({ enabled: 'One status page for every machine needs a ServerOS license.' });
    (await actingAs(await ownerOf(workspace)).post(fixesUrl(workspace, '/settings/roles'), { name: 'Ops', permissions: ['manage-machines'] })).assertSessionHasNoErrors();
    expect(await workspace.customRoles().count()).toBe(1);

    const text = JSON.stringify((await mcpCall(workspace, await mcpKey(workspace), 'get_fleet_status_page')).data);
    expect(text).toContain('needs a ServerOS license');
    expect(text).not.toContain('Scale');
});

test('the machine and monitor limits on a self-hosted install say what applies there', async () => {
    await fixesSelfHosted();
    config({ 'serveros.self_hosted.machines': 1, 'serveros.self_hosted.monitors': 0, 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).create();

    (await actingAs((await workspace.related<User>('owner'))!).postJson(fixesUrl(workspace, '/machines/connect'), {}))
        .assertStatus(409)
        .assertJsonPath('error', 'This install allows 1 machines per workspace. Remove one, or ask whoever runs this install to raise SERVEROS_SELF_HOSTED_MACHINES.');
    const result = await mcpCall(workspace, await mcpKey(workspace), 'add_machine');
    expect(result.text).toContain('SERVEROS_SELF_HOSTED_MACHINES');
    expect(result.text).not.toContain('plan');
    expect(await MonitorSettings.limitReached(workspace)).toContain('This install allows 0 monitors');
});

test('a licensed self-hosted workspace connects its own domain without Cloudflare, checked by DNS, and Caddy may get its certificate', async () => {
    await fixesSelfHosted();
    Http.fake();
    const workspace = await WorkspaceFactory.new().create({ slug: 'acme' });
    const free = entitlements();
    app.instance('entitlements', {
        active: () => true,
        has: (w: Workspace, feature: Feature) => feature === Feature.CustomDomains || free.has(w, feature),
        limit: (w: Workspace, limit: Limit) => free.limit(w, limit),
    } satisfies Entitlements);
    const panel = String(readConfig('app.domain'));
    fixesResolver({ [panel]: ['198.51.100.7'] });

    const url = fixesUrl(workspace, '/settings/domains');
    actingAs(await ownerOf(workspace));
    (await get(url)).assertInertia((page) => page.where('ready', true).where('direct', true).where('cnameTarget', panel));

    actingAs(await ownerOf(workspace));
    (await post(url, { purpose: 'dashboard', hostname: 'ops.acme.test' })).assertSessionHasNoErrors();
    Http.assertNothingSent();
    const domain = (await WorkspaceDomain.query().sole()) as WorkspaceDomain;
    expect(domain.state).toBe('pending');
    expect(domain.cloudflare_id).toBeNull();
    expect((domain.verification as Record<string, unknown>).records).toEqual([{ type: 'CNAME', name: 'ops.acme.test', value: panel }]);
    expect(domain.error).toBe('It doesn’t point anywhere yet.');

    const ask = async (host: string) => (await call('GET', '/api/internal/tls-check', { domain: host }, {}, {}, { REMOTE_ADDR: '127.0.0.1' })).status;
    expect(await ask('ops.acme.test')).toBe(200);
    expect(await ask('other.acme.test')).toBe(404);

    fixesResolver({ [panel]: ['198.51.100.7'], 'ops.acme.test': ['203.0.113.1'] });
    actingAs(await ownerOf(workspace));
    (await post(fixesUrl(workspace, `/settings/domains/${domain.id}/check`))).assertRedirect();
    let fresh = (await domain.fresh()) as WorkspaceDomain;
    expect(fresh.state).toBe('pending');
    expect(fresh.error).toBe('It points at 203.0.113.1, not at this panel (198.51.100.7).');

    fixesResolver({ [panel]: ['198.51.100.7'], 'ops.acme.test': ['198.51.100.7'] });
    travel(2).minutes();
    await artisan('domains:check').assertSuccessful();
    fresh = (await domain.fresh()) as WorkspaceDomain;
    expect(fresh.state).toBe('active');
    expect(fresh.error).toBeNull();
    expect(fresh.verification).toBeNull();
    expect(await CustomDomains.resolve('ops.acme.test')).toMatchObject({ workspace: workspace.id, purpose: WorkspaceDomain.DASHBOARD });
    expect(((await workspace.fresh()) as Workspace | null)?.host()).toBe('ops.acme.test');
});

test('serveros.com’s domains page is as it was', async () => {
    config({ 'services.cloudflare.token': 'cf-token', 'services.cloudflare.zone_id': 'zone', 'services.cloudflare.cname_target': 'customers.serveros.com' });
    const workspace = await WorkspaceFactory.new().create();

    expect(CustomDomains.direct()).toBe(false);
    expect(CustomDomains.target()).toBe('customers.serveros.com');
    actingAs(await ownerOf(workspace));
    (await get(fixesUrl(workspace, '/settings/domains'))).assertInertia((page) => page.where('ready', true).missing('direct').where('cnameTarget', 'customers.serveros.com'));
});

test('making another workspace on a self-hosted install mentions no trial or plan', async () => {
    const workspace = await WorkspaceFactory.new().create();
    actingAs(await ownerOf(workspace));
    (await getJson('/workspaces/movable-machines')).assertOk().assertJsonMissingPath('selfHosted');

    await fixesSelfHosted();
    actingAs(await ownerOf(workspace));
    (await getJson('/workspaces/movable-machines')).assertOk().assertJsonPath('selfHosted', true).assertJsonPath('trial', false);
});
