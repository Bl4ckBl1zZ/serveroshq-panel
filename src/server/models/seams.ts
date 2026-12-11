/**
 * What the models ask of the rest of the app, behind container keys so the
 * domain ports (and extensions, like Laravel's container bindings) can replace them.
 *
 * - `entitlements`  App\Support\Entitlements\Entitlements: PlanEntitlements on cloud,
 *                   SelfHostedEntitlements self-hosted (AppServiceProvider::register).
 *                   An extension binds its own with `app.singleton('entitlements', ...)`.
 * - `trialCards`    App\Support\Extensions\TrialCards (only awaitingFirstCharge is read
 *                   here). Default NoTrialCards.
 * - `customDomains.dashboardHostFor`  CustomDomains::dashboardHostFor($slug): the domains
 *                   port binds a resolver; until then no workspace has a custom dashboard host.
 *
 * Both entitlement classes are ported in full here because Workspace::hasFeature() /
 * limitOf() can't work without them; they read only the workspace, its plan and config.
 */
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { Edition } from '@/server/support/Edition';
import { Storage } from '@/server/storage';
import { Feature } from '@/server/enums/Feature';
import { Limit } from '@/server/enums/Limit';
import { Plan } from '@/server/enums/Plan';
import type { Currency } from '@/server/enums/Currency';
import type { Workspace } from './Workspace';
import type { User } from './User';

/** App\Support\Entitlements\Entitlements. */
export interface Entitlements {
    active(workspace: Workspace): boolean;
    has(workspace: Workspace, feature: Feature): boolean;
    limit(workspace: Workspace, limit: Limit): number | null;
}

/** Activity::KEEP_DAYS, inlined to keep this module free of model imports. */
const ACTIVITY_KEEP_DAYS = 90;

/** App\Support\Entitlements\PlanEntitlements. */
export class PlanEntitlements implements Entitlements {
    active(workspace: Workspace): boolean {
        return workspace.effectivePlan() !== null;
    }

    has(workspace: Workspace, feature: Feature): boolean {
        const plan = workspace.effectivePlan();
        if (plan === null) return false;
        switch (feature) {
            case Feature.StaffRoles:
                return Plan.hasStaffRoles(plan);
            case Feature.CustomRoles:
                return Plan.hasCustomRoles(plan);
            case Feature.Sso:
                return Plan.hasSso(plan);
            case Feature.Scim:
                return Plan.hasScim(plan);
            case Feature.CustomDomains:
                return Plan.hasCustomDomains(plan);
            case Feature.OwnLogStorage:
                return Plan.hasOwnLogStorage(plan);
            case Feature.FleetStatusPage:
                return Plan.hasFleetStatusPage(plan);
            case Feature.StatusPages:
            case Feature.Automations:
                return plan === Plan.Pro || plan === Plan.Business;
            case Feature.LoadBalancing:
            case Feature.ElasticScaling:
                return true;
        }
    }

    limit(workspace: Workspace, limit: Limit): number | null {
        const plan = workspace.effectivePlan();
        switch (limit) {
            case Limit.Machines:
                return this.machines(workspace, plan);
            case Limit.McpCalls: {
                const override = workspace.mcp_call_limit_override;
                if (override !== null && override !== undefined && override < 0) return null;
                if (override !== null && override !== undefined) return override;
                return plan === null ? 0 : Plan.mcpCallLimit(plan);
            }
            case Limit.LogRetentionDays:
                return plan === null ? 1 : Plan.logRetentionDays(plan);
            case Limit.LogLinesPerDay:
                return plan === null ? 50_000 : Plan.logLinesPerDay(plan);
            case Limit.ActivityRetentionDays:
                return plan === null ? ACTIVITY_KEEP_DAYS : Plan.activityRetentionDays(plan);
            case Limit.Monitors:
                return plan === null ? 0 : Plan.monitorLimit(plan);
            case Limit.MinMonitorInterval:
                return plan === null ? 300 : Plan.minMonitorInterval(plan);
            case Limit.StatusSubscribers:
                return plan === null ? 0 : Plan.statusSubscriberLimit(plan);
            case Limit.ApiRequestsPerMinute: {
                if (plan === null) return 60;
                const limits = config<Record<string, unknown> | null>('api.rate_limits', null) ?? {};
                return Math.trunc(Number(limits[plan] ?? 60));
            }
            case Limit.AppCopies:
                return null;
        }
    }

    private machines(workspace: Workspace, plan: Plan | null): number | null {
        if (plan === null) return 0;
        const override = workspace.machine_limit_override;
        if (override === null || override === undefined) return Plan.machineLimit(plan);
        return override < 0 ? null : override;
    }
}

/** App\Support\Entitlements\SelfHostedEntitlements. */
export class SelfHostedEntitlements implements Entitlements {
    static readonly FREE_FEATURES: readonly Feature[] = [Feature.StaffRoles, Feature.CustomRoles, Feature.Sso, Feature.Scim, Feature.StatusPages, Feature.Automations, Feature.LoadBalancing, Feature.ElasticScaling];

    active(): boolean {
        return true;
    }

    has(_workspace: Workspace, feature: Feature): boolean {
        return SelfHostedEntitlements.FREE_FEATURES.includes(feature);
    }

    limit(_workspace: Workspace, limit: Limit): number | null {
        const value = config<unknown>(`serveros.self_hosted.${limit}`, null);
        // Set but empty in .env: not set.
        if (value === null || value === undefined || value === '') return null;
        return phpInt(value);
    }
}

/** PHP (int) cast of a config value. */
function phpInt(value: unknown): number {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    const m = /^\s*[+-]?\d+/.exec(String(value));
    return m ? Number(m[0]) : 0;
}

/**
 * The bound Entitlements. Laravel resolves the singleton once per app; here the
 * default follows the current edition on every call so tests can switch it with
 * config, while a binding (`app.singleton/instance('entitlements', ...)`) always wins.
 */
export function entitlements(): Entitlements {
    if (app.bound('entitlements')) return app.make<Entitlements>('entitlements');
    return Edition.selfHosted() ? new SelfHostedEntitlements() : new PlanEntitlements();
}

/** The part of App\Support\Extensions\TrialCards the models (and CreateWorkspace) use. */
export interface TrialCards {
    awaitingFirstCharge(workspace: Workspace): boolean;
    /** Called by CreateWorkspace for a new trial workspace its owner made, before it is saved. */
    assign(owner: User, workspace: Workspace): void | Promise<void>;
    /** Read by the welcome page (WorkspaceWelcomeController). */
    needsCard(workspace: Workspace): boolean | Promise<boolean>;
    trialDays(workspace: Workspace): number | Promise<number>;
    verifyPath(workspace: Workspace): string | null | Promise<string | null>;
    /** The card checkout's URL (WorkspaceWelcomeController@card); throws when a card can't be added here. */
    checkout?(workspace: Workspace, plan: Plan, interval: string, by: User, returnUrl: string): string | Promise<string>;
}

/** App\Support\Extensions\NoTrialCards (the default binding). */
export const noTrialCards: TrialCards = {
    awaitingFirstCharge: () => false,
    assign: () => {},
    needsCard: () => false,
    trialDays: () => 0,
    verifyPath: () => null,
    checkout: () => {
        throw new Error('Adding a card isn’t set up here.');
    },
};

export function trialCards(): TrialCards {
    return app.bound('trialCards') ? app.make<TrialCards>('trialCards') : noTrialCards;
}

/** CustomDomains::dashboardHostFor($slug), bound by the domains port. */
export type DashboardHostResolver = (slug: string) => string | null;

export function dashboardHostFor(slug: string): string | null {
    if (!app.bound('customDomains.dashboardHostFor')) return null;
    try {
        return app.make<DashboardHostResolver>('customDomains.dashboardHostFor')(slug);
    } catch {
        return null;
    }
}

/** Storage::disk('public')->url($path). */
export function publicStorageUrl(path: string): string {
    return Storage.disk('public').url(path);
}

/** App\Support\Extensions\Billing: what billingSummary() reads (key `billing`, default NoBilling). */
export interface BillingContract {
    key: string;
    label: string;
    machines: number;
    included: number;
    extra: number;
    price: number;
    extraPrice: number;
    interval: string;
}
export interface Billing {
    isBilled(workspace: Workspace): boolean | Promise<boolean>;
    /** Billing::currency(): the workspace's billing currency, if it has one (Currency::forWorkspace). */
    currency(workspace: Workspace): Currency | null | Promise<Currency | null>;
    /** `planLabel` names what a workspace with no plan is on, where there is such a thing. */
    summary(workspace: Workspace): BillingSummary | Promise<BillingSummary>;
}
export interface BillingSummary {
    subscriptionStatus: string | null;
    hasBillingPortal: boolean;
    contract: BillingContract | null;
    planLabel?: string;
}

/** App\Support\Extensions\NoBilling (the default binding). */
export const noBilling: Billing = {
    isBilled: () => false,
    currency: () => null,
    summary: () => ({ subscriptionStatus: null, hasBillingPortal: false, contract: null }),
};

export function billing(): Billing {
    return app.bound('billing') ? app.make<Billing>('billing') : noBilling;
}
