/** Workspace: entitlements ("ask the workspace"), roles and permissions, addresses. */
import { describe, expect, it } from 'vitest';
import { app } from '@/server/laravel/container';
import { route } from '@/server/http/router';
import { withLocale } from '@/server/laravel/translator';
import { setConfig } from '@/server/laravel/config';
import { travelTo } from '@/server/laravel/clock';
import { Feature, Limit, Plan, WorkspacePermission, WorkspaceRole } from '@/server/enums';
import { McpToken, PlanEntitlements, SelfHostedEntitlements, User, Workspace, WorkspaceCustomRole, entitlements, type Entitlements } from '@/server/models';
import type { Billing } from '@/server/support/Extensions/Billing';
import { UserFactory, WorkspaceFactory } from '@tests/factories';

describe('entitlements', () => {
    it('uses PlanEntitlements on cloud and SelfHostedEntitlements self-hosted', () => {
        expect(entitlements()).toBeInstanceOf(PlanEntitlements);
        setConfig({ 'serveros.edition': 'self-hosted' });
        expect(entitlements()).toBeInstanceOf(SelfHostedEntitlements);
    });

    it('lets a bound implementation win, like an extension binding', () => {
        const all: Entitlements = { active: () => true, has: () => true, limit: () => 7 };
        app.instance('entitlements', all);
        const workspace = new Workspace({ name: 'x', slug: 'x' });
        expect(workspace.hasFeature(Feature.Sso)).toBe(true);
        expect(workspace.limitOf(Limit.Monitors)).toBe(7);
    });

    it('gives a trial the trial plan and nothing once it ends', () => {
        travelTo('2026-12-03 10:00:00');
        const trial = new Workspace({ trial_ends_at: '2026-12-10 10:00:00' });
        expect(trial.onTrial()).toBe(true);
        expect(trial.effectivePlan()).toBe(Workspace.TRIAL_PLAN);
        expect(trial.isActive()).toBe(true);
        expect(trial.hasStaffRoles()).toBe(true);
        expect(trial.hasCustomRoles()).toBe(true);
        expect(trial.machineLimit()).toBe(10);
        const ended = new Workspace({ trial_ends_at: '2026-12-01 10:00:00' });
        expect(ended.effectivePlan()).toBeNull();
        expect(ended.isActive()).toBe(false);
        expect(ended.hasStatusPages()).toBe(false);
        expect(ended.hasStaffRoles() || ended.hasCustomRoles() || ended.hasSso() || ended.hasScim()).toBe(false);
        expect(ended.machineLimit()).toBe(0);
        expect(ended.logRetentionDays()).toBe(1);
        expect(ended.logLinesPerDay()).toBe(50_000);
        expect(ended.activityRetentionDays()).toBe(90);
        expect(ended.minMonitorInterval()).toBe(300);
    });

    it('reads plan limits and per-workspace overrides', () => {
        const business = new Workspace({ plan: Plan.Business });
        expect(business.hasCustomRoles() && business.hasSso() && business.hasScim() && business.hasCustomDomains() && business.hasOwnLogStorage() && business.hasFleetStatusPage()).toBe(true);
        expect([business.machineLimit(), business.mcpCallLimit(), business.monitorLimit(), business.logRetentionDays()]).toEqual([25, 10000, 250, 30]);
        expect(business.limitOf(Limit.StatusSubscribers)).toBe(10_000);
        expect(business.limitOf(Limit.AppCopies)).toBeNull();
        const essential = new Workspace({ plan: Plan.Essential });
        expect(essential.hasStaffRoles() && essential.hasCustomRoles() && essential.hasSso() && essential.hasScim()).toBe(true);
        expect(essential.hasCustomDomains()).toBe(false);
        expect(essential.hasAutomations()).toBe(false);
        expect(essential.limitOf(Limit.ApiRequestsPerMinute)).toBe(60);
        const unlimited = new Workspace({ plan: Plan.Pro });
        unlimited.forceFill({ machine_limit_override: -1, mcp_call_limit_override: 5 });
        expect(unlimited.machineLimit()).toBeNull();
        expect(unlimited.mcpCallLimit()).toBe(5);
        unlimited.forceFill({ machine_limit_override: 3 });
        expect(unlimited.machineLimit()).toBe(3);
    });

    it('reads self-hosted limits from config and gives the free features', () => {
        setConfig({ 'serveros.edition': 'self-hosted', 'serveros.self_hosted.monitors': '1000', 'serveros.self_hosted.machines': '' });
        const workspace = new Workspace({});
        expect(workspace.isActive()).toBe(true);
        expect(workspace.monitorLimit()).toBe(1000);
        expect(workspace.machineLimit()).toBeNull();
        expect(workspace.hasStaffRoles() && workspace.hasStatusPages() && workspace.hasAutomations()).toBe(true);
        expect(workspace.hasSso() && workspace.hasScim() && workspace.hasCustomRoles()).toBe(true);
        expect(workspace.hasCustomDomains()).toBe(false);
    });
});

describe('roles and permissions', () => {
    it('grants by role, or by custom role when the plan has custom roles', async () => {
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
        const owner = (await workspace.related<User>('owner'))!;
        const viewer = await UserFactory.new().create();
        const outsider = await UserFactory.new().create();
        await workspace.members().attach(viewer.id, { role: 'viewer' });
        expect(await workspace.roleOf(viewer)).toBe(WorkspaceRole.Viewer);
        expect(await workspace.roleOf(outsider)).toBeNull();
        expect(await workspace.allows(owner, WorkspacePermission.ManageBilling)).toBe(true);
        expect(await workspace.allows(viewer, WorkspacePermission.ManageMachines)).toBe(false);
        expect(await workspace.permissionsOf(outsider)).toEqual([]);

        const role = await WorkspaceCustomRole.forceCreate({ workspace_id: workspace.id, name: 'Ops', permissions: ['manage-machines'] });
        await workspace.members().updateExistingPivot(viewer.id, { custom_role_id: role.id });
        expect((await workspace.customRoleOf(viewer))!.id).toBe(role.id);
        expect(await workspace.allows(viewer, WorkspacePermission.ManageMachines)).toBe(true);
        expect(await workspace.permissionsOf(viewer)).toEqual([WorkspacePermission.ManageMachines]);
        expect(await workspace.canGrant(viewer, [WorkspacePermission.ManageMachines], false)).toBe(true);
        expect(await workspace.canGrant(viewer, [WorkspacePermission.ManageMembers], false)).toBe(false);
    });

    it('lists permissions for a role', () => {
        expect(Workspace.permissionsFor(WorkspaceRole.Owner)).toEqual(WorkspacePermission.cases());
        expect(Workspace.permissionsFor(WorkspaceRole.Member)).toEqual([WorkspacePermission.ManageMachines]);
        expect(WorkspaceRole.toPageProps(WorkspaceRole.Admin, true)).toEqual({
            value: 'admin',
            label: 'Admin',
            description: 'Everything except deleting the workspace.',
            staff: false,
            permissions: ['manage-settings', 'manage-members', 'manage-machines'],
        });
    });

    it('has room for a machine on a new plan', async () => {
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
        expect(await workspace.canAddMachine()).toBe(true);
    });
});

describe('billing summary', () => {
    it('names what a workspace with no plan is on when its billing does, and the plan otherwise', async () => {
        const lapsed = await WorkspaceFactory.new().trialExpired().create();
        const pro = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        expect((await lapsed.billingSummary()).planLabel).toBeNull();

        const billing: Billing = {
            isBilled: () => true,
            currency: () => null,
            summary: () => ({ subscriptionStatus: null, hasBillingPortal: false, contract: null, planLabel: 'Free' }),
        };
        app.instance('billing', billing);

        expect(await lapsed.billingSummary()).toMatchObject({ plan: null, planLabel: 'Free' });
        expect(await pro.billingSummary()).toMatchObject({ plan: Plan.Pro, planLabel: 'Pro' });
    });
});

describe('addresses', () => {
    it('opens on the dashboard host, or its custom domain', () => {
        const workspace = new Workspace({ slug: 'acme' });
        expect(workspace.url()).toBe('https://cloud.serveros.test/acme');
        expect(workspace.url('/machines')).toBe('https://cloud.serveros.test/acme/machines');
        expect(workspace.host()).toBe('cloud.serveros.test');
        expect(workspace.address()).toBe('cloud.serveros.test/acme');
        expect(workspace.url()).toBe(route('workspace.home', { workspace: 'acme' }).replace(/\/+$/, ''));
        setConfig({ 'serveros.edition': 'self-hosted' });
        expect(workspace.url('machines')).toBe(`${route('workspace.home', { workspace: 'acme' }).replace(/\/+$/, '')}/machines`);
        setConfig({ 'serveros.edition': 'cloud' });
        app.instance('customDomains.dashboardHostFor', (slug: string) => (slug === 'acme' ? 'panel.acme.com' : null));
        expect(workspace.url('machines')).toBe('https://panel.acme.com/machines');
        expect(workspace.host()).toBe('panel.acme.com');
    });

    it('serves uploads from the public disk', () => {
        expect(new Workspace({}).logoUrl()).toBeNull();
        const workspace = new Workspace({});
        workspace.forceFill({ logo_path: 'workspace-logos/a.png' });
        expect(workspace.logoUrl()).toBe('https://serveros.test/storage/workspace-logos/a.png');
        const user = new User({});
        user.forceFill({ avatar_path: 'avatars/a.png' });
        expect(user.toArray().avatar).toBe('https://serveros.test/storage/avatars/a.png');
        expect(user.toArray()).not.toHaveProperty('avatar_path');
    });
});

describe('translated text', () => {
    it('runs plan copy and the support name through the translator', async () => {
        expect(withLocale('de', () => Plan.summary(Plan.Business))).toBe('Für Agenturen und MSPs.');
        const invitation = (await import('@/server/models')).WorkspaceInvitation;
        const sent = new invitation({});
        sent.forceFill({ impersonation_session_id: 1 });
        expect(await withLocale('de', () => sent.inviterName())).toBe('ServerOS-Support');
        expect(await new invitation({}).inviterName()).toBeNull();
    });
});

describe('McpToken', () => {
    it('issues keys whose secret is only stored hashed, and finds them again', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const user = (await workspace.related<User>('owner'))!;
        const [token, secret] = await McpToken.issueKey(workspace, user, 'CI', ['workspace:commands', 'nope'], McpToken.API);
        expect(secret).toMatch(/^sos_[A-Za-z0-9]{40}$/);
        expect(token.token_prefix).toBe(secret.slice(0, 12));
        expect(token.token_hash).toBe(McpToken.hash(secret));
        expect(token.scopes).toEqual(['workspace:read']);
        expect(token.audience).toBe('api');
        expect(token.toArray()).not.toHaveProperty('token_hash');
        expect((await McpToken.findActive(secret))!.id).toBe(token.id);
        await token.revoke();
        expect(await McpToken.findActive(secret)).toBeNull();
        expect(McpToken.secret('refresh')).toMatch(/^sor_[A-Za-z0-9]{48}$/);
        expect(McpToken.secret('access')).toMatch(/^soa_[A-Za-z0-9]{48}$/);
        expect(new McpToken().audience).toBe(McpToken.WORKSPACE);
    });

    it('ignores expired tokens', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().create();
        const [token, secret] = await McpToken.issueKey(workspace, (await workspace.related<User>('owner'))!, 'x', ['workspace:write', 'workspace:commands']);
        expect(token.scopes).toEqual(['workspace:read', 'workspace:write', 'workspace:commands']);
        await token.forceFill({ expires_at: '2026-12-03 09:00:00' }).save();
        expect(await McpToken.findActive(secret)).toBeNull();
    });
});
