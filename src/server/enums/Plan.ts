/**
 * App\Enums\Plan: the cloud plans. Code asks the workspace (`hasFeature`/`limitOf`),
 * which asks the Entitlements seam; only PlanEntitlements and billing read these.
 *
 * `summary()` and `features()` run their English text through `__()` (the current
 * locale); pass `t` to translate otherwise.
 * `toPageProps()` is async: the bound Prices may answer a promise.
 */
import { __ } from '@/server/laravel/translator';
import type { Workspace } from '@/server/models/Workspace';
import { prices } from '@/server/support/Extensions/Prices';
import { BillingInterval } from './BillingInterval';
import type { Currency } from './Currency';
import { backedEnum, type EnumValue } from './enum';

const cases = { Essential: 'starter', Pro: 'pro', Business: 'business' } as const;
type P = (typeof cases)[keyof typeof cases];
type Translate = (text: string) => string;
const same: Translate = (text) => __(text);

const pick = <T>(plan: P, essential: T, pro: T, business: T): T => (plan === cases.Essential ? essential : plan === cases.Pro ? pro : business);

export const Plan = backedEnum('App\\Enums\\Plan', cases, {
    label: (plan: P): string => pick(plan, 'Essential', 'Pro', 'Scale'),
    machineLimit: (plan: P): number => pick(plan, 2, 10, 25),
    mcpCallLimit: (plan: P): number => pick(plan, 500, 2500, 10000),
    hasStaffRoles: (plan: P): boolean => plan !== cases.Essential,
    hasCustomRoles: (plan: P): boolean => plan === cases.Business,
    hasSso: (plan: P): boolean => plan === cases.Business,
    hasScim: (plan: P): boolean => plan === cases.Business,
    hasCustomDomains: (plan: P): boolean => plan === cases.Business,
    hasOwnLogStorage: (plan: P): boolean => plan === cases.Business,
    hasFleetStatusPage: (plan: P): boolean => plan === cases.Business,
    logRetentionDays: (plan: P): number => pick(plan, 3, 14, 30),
    logLinesPerDay: (plan: P): number => pick(plan, 200_000, 1_000_000, 2_000_000),
    statusSubscriberLimit: (plan: P): number => pick(plan, 100, 1_000, 10_000),
    activityRetentionDays: (plan: P): number => pick(plan, 90, 180, 365),
    monitorLimit: (plan: P): number => pick(plan, 10, 50, 250),
    minMonitorInterval: (plan: P): number => pick(plan, 180, 60, 30),

    summary(plan: P, t: Translate = same): string {
        return t(pick(plan, 'For individual developers.', 'For developers and small teams.', 'For agencies and MSPs.'));
    },

    features(plan: P, t: Translate = same): string[] {
        return pick(
            plan,
            ['Import existing servers', 'Unlimited apps and sites', 'Deployments and backups', 'Monitoring and alerts'],
            ['Everything in Essential', 'Workflows', 'Server and coding agents', 'Status pages for each machine', 'Staff roles'],
            ['Everything in Pro', 'One status page for every machine', 'Custom roles', 'Single sign-on (SAML, OIDC)', 'Logs in your own database', 'SLA'],
        ).map((text) => t(text));
    },

    /** Plan::toPageProps(): the plan for pricing pages, with prices from the bound Prices (added by mcp-api). */
    async toPageProps(plan: P, currency: Currency = 'GBP', workspace: Workspace | null = null): Promise<Record<string, unknown>> {
        const bound = prices();
        return {
            value: plan,
            label: Plan.label(plan),
            summary: Plan.summary(plan),
            monthlyPrice: await bound.plan(plan, BillingInterval.Monthly, currency, workspace),
            annualPrice: await bound.plan(plan, BillingInterval.Annual, currency, workspace),
            machineLimit: Plan.machineLimit(plan),
            mcpCallLimit: Plan.mcpCallLimit(plan),
            monitorLimit: Plan.monitorLimit(plan),
            minMonitorInterval: Plan.minMonitorInterval(plan),
            logRetentionDays: Plan.logRetentionDays(plan),
            logLinesPerDay: Plan.logLinesPerDay(plan),
            activityRetentionDays: Plan.activityRetentionDays(plan),
            features: Plan.features(plan),
        };
    },
});
export type Plan = EnumValue<typeof Plan>;
