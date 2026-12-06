/** tests/Feature/EntitlementsTest.php */
import { expect, test } from 'vitest';
import { Feature } from '@/server/enums/Feature';
import { Limit } from '@/server/enums/Limit';
import { Plan } from '@/server/enums/Plan';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { entitlements } from '@/server/support/Entitlements/Entitlements';
import { PlanEntitlements } from '@/server/support/Entitlements/PlanEntitlements';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { WorkspaceFactory } from '@tests/factories';
import { config } from '@/server/laravel/config';
import { config as setConfig, labelled, pestTest } from '@tests/harness';

function useEdition(edition: string): void {
    setConfig({ 'serveros.edition': edition });
    app.forgetInstance('entitlements');
    // app()->singleton(...): an instance here, so the binding ends with the test like Laravel's app.
    app.instance('entitlements', edition === 'self-hosted' ? new SelfHostedEntitlements() : new PlanEntitlements());
}

test('serveros.com is the default edition, where the plan decides', async () => {
    expect(entitlements()).not.toBeInstanceOf(SelfHostedEntitlements);

    const business = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const essential = await WorkspaceFactory.new().onPlan(Plan.Essential).create();

    expect(business.isActive()).toBe(true);
    expect(business.hasFeature(Feature.Sso)).toBe(true);
    expect(business.hasFeature(Feature.CustomRoles)).toBe(true);
    expect(business.limitOf(Limit.Machines)).toBe(25);
    expect(essential.hasFeature(Feature.StaffRoles)).toBe(true);
    expect(essential.hasFeature(Feature.CustomRoles)).toBe(true);
    expect(essential.hasFeature(Feature.Sso)).toBe(true);
    expect(essential.hasFeature(Feature.Scim)).toBe(true);
    expect(essential.hasFeature(Feature.Automations)).toBe(false);
    expect(essential.limitOf(Limit.Machines)).toBe(2);
    expect(essential.limitOf(Limit.ApiRequestsPerMinute)).toBe(Math.trunc(Number(config('api.rate_limits.starter'))));
});

pestTest(
    'on serveros.com every feature and limit matches the plan',
    labelled<[Plan]>({
        "(App\\Enums\\Plan Enum (Essential, 'starter'))": [Plan.Essential],
        "(App\\Enums\\Plan Enum (Pro, 'pro'))": [Plan.Pro],
        "(App\\Enums\\Plan Enum (Business, 'business'))": [Plan.Business],
    }),
    async (plan: Plan) => {
        const workspace = await WorkspaceFactory.new().onPlan(plan).create();

        expect(workspace.hasFeature(Feature.StaffRoles)).toBe(Plan.hasStaffRoles(plan));
        expect(workspace.hasFeature(Feature.CustomRoles)).toBe(Plan.hasCustomRoles(plan));
        expect(workspace.hasFeature(Feature.Sso)).toBe(Plan.hasSso(plan));
        expect(workspace.hasFeature(Feature.Scim)).toBe(Plan.hasScim(plan));
        expect(workspace.hasFeature(Feature.CustomDomains)).toBe(Plan.hasCustomDomains(plan));
        expect(workspace.hasFeature(Feature.OwnLogStorage)).toBe(Plan.hasOwnLogStorage(plan));
        expect(workspace.hasFeature(Feature.FleetStatusPage)).toBe(Plan.hasFleetStatusPage(plan));
        expect(workspace.hasFeature(Feature.StatusPages)).toBe(plan !== Plan.Essential);
        expect(workspace.hasFeature(Feature.Automations)).toBe(plan !== Plan.Essential);
        expect(workspace.machineLimit()).toBe(Plan.machineLimit(plan));
        expect(workspace.mcpCallLimit()).toBe(Plan.mcpCallLimit(plan));
        expect(workspace.logRetentionDays()).toBe(Plan.logRetentionDays(plan));
        expect(workspace.logLinesPerDay()).toBe(Plan.logLinesPerDay(plan));
        expect(workspace.activityRetentionDays()).toBe(Plan.activityRetentionDays(plan));
        expect(workspace.monitorLimit()).toBe(Plan.monitorLimit(plan));
        expect(workspace.minMonitorInterval()).toBe(Plan.minMonitorInterval(plan));
        expect(workspace.limitOf(Limit.StatusSubscribers)).toBe(Plan.statusSubscriberLimit(plan));
    },
);

test('on serveros.com a trial workspace uses its trial plan for activity retention', async () => {
    const trial = await WorkspaceFactory.new().create();
    const businessTrial = await WorkspaceFactory.new().create({ trial_plan: Plan.Business });

    expect(trial.isActive()).toBe(true);
    expect(trial.effectivePlan()).toBe(Plan.Pro);
    expect(trial.logRetentionDays()).toBe(Plan.logRetentionDays(Plan.Pro));
    expect(trial.activityRetentionDays()).toBe(Plan.activityRetentionDays(Plan.Pro));
    expect(businessTrial.effectivePlan()).toBe(Plan.Business);
    expect(businessTrial.activityRetentionDays()).toBe(Plan.activityRetentionDays(Plan.Business));
});

test('on serveros.com a workspace with no plan or trial is inactive and gets the no-plan values', async () => {
    const lapsed = await WorkspaceFactory.new().create({ plan: null, trial_ends_at: now().subDay() });

    expect(lapsed.isActive()).toBe(false);
    expect(lapsed.hasFeature(Feature.StaffRoles)).toBe(false);
    expect(lapsed.machineLimit()).toBe(0);
    expect(lapsed.mcpCallLimit()).toBe(0);
    expect(lapsed.logRetentionDays()).toBe(1);
    expect(lapsed.logLinesPerDay()).toBe(50_000);
    expect(lapsed.activityRetentionDays()).toBe(Activity.KEEP_DAYS);
    expect(lapsed.monitorLimit()).toBe(0);
    expect(lapsed.minMonitorInterval()).toBe(300);
});

test('on serveros.com deals set from admin still replace the plan', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ machine_limit_override: -1, mcp_call_limit_override: 42 });

    expect(workspace.machineLimit()).toBeNull();
    expect(workspace.mcpCallLimit()).toBe(42);
});

test('a self-hosted workspace is active without a plan, with the free features and no paid ones', async () => {
    useEdition('self-hosted');

    const workspace = await WorkspaceFactory.new().create({ plan: null, trial_ends_at: now().subYear() });

    expect(workspace.isActive()).toBe(true);
    expect(workspace.hasFeature(Feature.StaffRoles)).toBe(true);
    expect(workspace.hasFeature(Feature.StatusPages)).toBe(true);
    expect(workspace.hasFeature(Feature.Automations)).toBe(true);
    expect(workspace.hasSso()).toBe(true);
    expect(workspace.hasScim()).toBe(true);
    expect(workspace.hasCustomRoles()).toBe(true);
    expect(workspace.hasCustomDomains()).toBe(false);
    expect(workspace.hasFleetStatusPage()).toBe(false);
    expect(await workspace.canAddMachine()).toBe(true);
    expect(workspace.machineLimit()).toBeNull();
    expect(workspace.mcpCallLimit()).toBeNull();
    expect(workspace.logRetentionDays()).toBe(30);
    expect(workspace.monitorLimit()).toBe(1_000);
    expect(workspace.minMonitorInterval()).toBe(30);
});

test('a self-hosted install can set its own numbers', async () => {
    useEdition('self-hosted');
    setConfig({ 'serveros.self_hosted.log_retention_days': 90, 'serveros.self_hosted.machines': 3 });

    const workspace = await WorkspaceFactory.new().create({ plan: null });

    expect(workspace.logRetentionDays()).toBe(90);
    expect(workspace.machineLimit()).toBe(3);
});
