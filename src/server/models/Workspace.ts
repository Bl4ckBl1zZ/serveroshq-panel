/**
 * App\Models\Workspace (app/Models/Workspace.php), table `workspaces`.
 *
 * Ask the workspace, not the plan: hasFeature()/limitOf() go through the
 * Entitlements seam (./seams.ts: PlanEntitlements on cloud, SelfHostedEntitlements
 * self-hosted, or an extension's binding). Enum columns (`plan`, `trial_plan`,
 * `billing_interval`) hold the backing value ('pro'), see server/enums/enum.ts.
 *
 * Hook: saving remembers a new trial end in `trial_last_ends_at` and, when an
 * existing workspace's trial is extended into the future, clears the reminder flags.
 *
 * url()/host() follow CustomDomains::dashboardHostFor() through the seam in ./seams.ts.
 * Methods that take Edition::withoutBilling() in PHP take it as an argument here.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { Feature } from '@/server/enums/Feature';
import { Limit } from '@/server/enums/Limit';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { scoped } from '@/server/context';
import { db } from '@/server/db';
import { Model } from '@/server/orm/Model';
import { enumCast } from '@/server/orm/casts';
import { extensions } from '@/server/support/Extensions/Extensions';
import type { BelongsTo, BelongsToMany, HasMany, HasOne } from '@/server/orm/relations';
import { BillingInterval } from '@/server/enums/BillingInterval';
import { Plan } from '@/server/enums/Plan';
import { BackupDestination } from './BackupDestination';
import { ContainerRegistry } from './ContainerRegistry';
import { GitHubInstallation } from './GitHubInstallation';
import { Integration } from './Integration';
import { Machine } from './Machine';
import { MachinePolicy } from './MachinePolicy';
import { Membership } from './Membership';
import { Monitor } from './Monitor';
import { Project } from './Project';
import { StatusIncident } from './StatusIncident';
import { ServiceGroup } from './ServiceGroup';
import { Tag } from './Tag';
import { User } from './User';
import { Workflow } from './Workflow';
import { WorkspaceCustomRole } from './WorkspaceCustomRole';
import { WorkspaceDomain } from './WorkspaceDomain';
import { WorkspaceEmailDomain } from './WorkspaceEmailDomain';
import { WorkspaceInvitation } from './WorkspaceInvitation';
import { WorkspaceJoinRequest } from './WorkspaceJoinRequest';
import { WorkspaceStatusPage } from './WorkspaceStatusPage';
import { billing, dashboardHostFor, entitlements, publicStorageUrl, trialCards, type BillingContract } from './seams';
import { Edition } from '@/server/support/Edition';
import type { Request } from '@/server/http/Request';
import { route } from '@/server/http/router';
import { now } from '@/server/laravel/clock';

export interface WorkspaceAttributes {
    id: number;
    owner_id: number;
    name: string;
    slug: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    plan: Plan | null;
    billing_interval: BillingInterval | null;
    trial_ends_at: Carbon | null;
    logo_path: string | null;
    alert_email: boolean;
    alert_webhook_url: string | null;
    summary_sent_at: string | null;
    plan_source: string | null;
    manual_plan_until: Carbon | null;
    machine_limit_override: number | null;
    plan_note: string | null;
    dismissed_issues: Record<string, string | null> | null;
    require_two_factor: boolean;
    mcp_call_limit_override: number | null;
    plan_grace_until: Carbon | null;
    followup_sent_at: string | null;
    company_legal_name: string | null;
    company_number: string | null;
    company_tax_id: string | null;
    company_address: string | null;
    company_country: string | null;
    company_contact_name: string | null;
    company_contact_title: string | null;
    company_contact_email: string | null;
    connect_nudge_sent_at: string | null;
    alert_muted: string[] | null;
    welcome: { segment?: string; servers?: string; team?: boolean; recommended?: string; plan?: string; interval?: string; control?: boolean; skipped_at?: string | null } | null;
    onboarded_at: Carbon | null;
    trial_plan: Plan | null;
    trial_reminded_3d_at: Carbon | null;
    trial_reminded_1d_at: Carbon | null;
    trial_ended_emailed_at: Carbon | null;
    trial_emails_off_at: Carbon | null;
    trial_last_ends_at: Carbon | null;
    theme_css: string | null;
    theme_draft_css: string | null;
    theme_draft_user_id: number | null;
    theme_published_at: Carbon | null;
    domain_join: string;
    domain_join_role: string;
    domain_join_custom_role_id: number | null;
    require_google_sign_in: boolean;
    alert_telegram_chat: string | null;
    alert_telegram_token: string | null;
    code_repository: Record<string, unknown> | null;
    /** column added by an extension package migration (not in this repo's schema) */
    require_sso?: boolean | null;
    /** column added by an extension package migration (SCIM) */
    scim_default_role?: string;
    /** column added by an extension package migration (SCIM) */
    scim_default_custom_role_id?: number | null;
    /** column added by an extension package migration (not in this repo's schema) */
    cloud_credit_used_at?: Carbon | null;
}

interface MembershipEntry {
    role: WorkspaceRole | null;
    customRoleId: number | null;
    custom?: Promise<WorkspaceCustomRole | null>;
}

/** What membershipOf() read of each person, per workspace model: it goes with the model. */
const memberships = new WeakMap<Workspace, Map<number, Promise<MembershipEntry>>>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Workspace extends WorkspaceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Workspace extends Model {
    static override table = 'workspaces';
    static override phpClass = 'App\\Models\\Workspace';
    static override fillable = ['name', 'slug', 'plan', 'billing_interval', 'trial_ends_at'];
    static override hidden = ['alert_telegram_token'];
    static override casts = {
        plan: enumCast(Plan),
        billing_interval: enumCast(BillingInterval),
        trial_ends_at: 'datetime',
        require_two_factor: 'boolean',
        require_google_sign_in: 'boolean',
        require_sso: 'boolean',
        manual_plan_until: 'datetime',
        plan_grace_until: 'datetime',
        cloud_credit_used_at: 'immutable_datetime',
        machine_limit_override: 'integer',
        mcp_call_limit_override: 'integer',
        alert_email: 'boolean',
        alert_webhook_url: 'encrypted',
        alert_telegram_token: 'encrypted',
        alert_muted: 'array',
        dismissed_issues: 'array',
        code_repository: 'array',
        welcome: 'array',
        onboarded_at: 'datetime',
        trial_plan: enumCast(Plan),
        trial_reminded_3d_at: 'datetime',
        trial_reminded_1d_at: 'datetime',
        trial_ended_emailed_at: 'datetime',
        trial_emails_off_at: 'datetime',
        trial_last_ends_at: 'datetime',
        theme_published_at: 'datetime',
    } as const;

    static readonly TRIAL_DAYS = 14;
    static readonly TRIAL_PLAN = Plan.Pro;
    static readonly GRACE_DAYS = 7;
    static readonly TRIAL_REMINDER_FLAGS = ['trial_reminded_3d_at', 'trial_reminded_1d_at', 'trial_ended_emailed_at'] as const;

    owner(): BelongsTo<User> {
        return this.belongsTo(User, 'owner_id', 'id');
    }

    members(): BelongsToMany<User> {
        // Whoever asks for the relation may be about to change it.
        memberships.delete(this);

        return this.belongsToMany(User, 'user_workspace', 'workspace_id', 'user_id').using(Membership).withPivot('role', 'custom_role_id').withTimestamps();
    }

    customRoles(): HasMany<WorkspaceCustomRole> {
        return this.hasMany(WorkspaceCustomRole, 'workspace_id', 'id').orderBy('name');
    }

    emailDomains(): HasMany<WorkspaceEmailDomain> {
        return this.hasMany(WorkspaceEmailDomain, 'workspace_id', 'id').orderBy('domain');
    }

    joinRequests(): HasMany<WorkspaceJoinRequest> {
        return this.hasMany(WorkspaceJoinRequest, 'workspace_id', 'id');
    }

    monitors(): HasMany<Monitor> {
        return this.hasMany(Monitor, 'workspace_id', 'id');
    }

    statusIncidents(): HasMany<StatusIncident> {
        return this.hasMany(StatusIncident, 'workspace_id', 'id');
    }

    machines(): HasMany<Machine> {
        return this.hasMany(Machine, 'workspace_id', 'id');
    }

    projects(): HasMany<Project> {
        return this.hasMany(Project, 'workspace_id', 'id');
    }

    tags(): HasMany<Tag> {
        return this.hasMany(Tag, 'workspace_id', 'id').orderBy('key');
    }

    machinePolicies(): HasMany<MachinePolicy> {
        return this.hasMany(MachinePolicy, 'workspace_id', 'id');
    }

    githubInstallations(): HasMany<GitHubInstallation> {
        return this.hasMany(GitHubInstallation, 'workspace_id', 'id');
    }

    /** The folders of the Services list: services from any machine, external services and other groups. */
    serviceGroups(): HasMany<ServiceGroup> {
        return this.hasMany(ServiceGroup, 'workspace_id', 'id');
    }

    containerRegistries(): HasMany<ContainerRegistry> {
        return this.hasMany(ContainerRegistry, 'workspace_id', 'id');
    }

    integrations(): HasMany<Integration> {
        return this.hasMany(Integration, 'workspace_id', 'id');
    }

    backupDestinations(): HasMany<BackupDestination> {
        return this.hasMany(BackupDestination, 'workspace_id', 'id');
    }

    invitations(): HasMany<WorkspaceInvitation> {
        return this.hasMany(WorkspaceInvitation, 'workspace_id', 'id');
    }

    domains(): HasMany<WorkspaceDomain> {
        return this.hasMany(WorkspaceDomain, 'workspace_id', 'id');
    }

    fleetStatusPage(): HasOne<WorkspaceStatusPage> {
        return this.hasOne(WorkspaceStatusPage, 'workspace_id', 'id');
    }

    workflows(): HasMany<Workflow> {
        return this.hasMany(Workflow, 'workspace_id', 'id').where('internal', false);
    }

    countedMachines(): HasMany<Machine> {
        return this.hasMany(Machine, 'workspace_id', 'id').whereNull('hosted_by');
    }

    protected static override booted(): void {
        this.saving((workspace: Workspace) => {
            if (!workspace.isDirty('trial_ends_at') || workspace.trial_ends_at == null) return;
            workspace.trial_last_ends_at = workspace.trial_ends_at;
            if (workspace.exists && workspace.trial_ends_at.isFuture()) {
                workspace.forceFill(Object.fromEntries(Workspace.TRIAL_REMINDER_FLAGS.map((flag) => [flag, null])));
            }
        });
    }

    // ------------------------------------------------------------ entitlements

    isActive(): boolean {
        return entitlements().active(this);
    }

    hasFeature(feature: Feature): boolean {
        return entitlements().has(this, feature);
    }

    limitOf(limit: Limit): number | null {
        return entitlements().limit(this, limit);
    }

    onTrial(): boolean {
        return this.plan == null && this.trial_ends_at?.isFuture() === true;
    }

    awaitingFirstCharge(): boolean {
        return this.plan == null && trialCards().awaitingFirstCharge(this);
    }

    effectivePlan(): Plan | null {
        if (this.plan != null) return this.plan;
        return this.onTrial() || this.awaitingFirstCharge() ? (this.trial_plan ?? Workspace.TRIAL_PLAN) : null;
    }

    hasManualPlan(): boolean {
        return this.plan != null && this.plan_source === 'manual';
    }

    hasCustomRoles(): boolean {
        return this.hasFeature(Feature.CustomRoles);
    }

    hasSso(): boolean {
        return this.hasFeature(Feature.Sso);
    }

    hasScim(): boolean {
        return this.hasFeature(Feature.Scim);
    }

    hasStaffRoles(): boolean {
        return this.hasFeature(Feature.StaffRoles);
    }

    hasGoogleTeamAccess(): boolean {
        return this.hasStaffRoles();
    }

    hasFleetStatusPage(): boolean {
        return this.hasFeature(Feature.FleetStatusPage);
    }

    hasCustomDomains(): boolean {
        return this.hasFeature(Feature.CustomDomains);
    }

    hasOwnLogStorage(): boolean {
        return this.hasFeature(Feature.OwnLogStorage);
    }

    hasStatusPages(): boolean {
        return this.hasFeature(Feature.StatusPages);
    }

    hasAutomations(): boolean {
        return this.hasFeature(Feature.Automations);
    }

    machineLimit(): number | null {
        return this.limitOf(Limit.Machines);
    }

    mcpCallLimit(): number | null {
        return this.limitOf(Limit.McpCalls);
    }

    logRetentionDays(): number {
        return Math.trunc(this.limitOf(Limit.LogRetentionDays) ?? 0);
    }

    logLinesPerDay(): number {
        return Math.trunc(this.limitOf(Limit.LogLinesPerDay) ?? 0);
    }

    activityRetentionDays(): number {
        return Math.trunc(this.limitOf(Limit.ActivityRetentionDays) ?? 0);
    }

    monitorLimit(): number {
        return Math.trunc(this.limitOf(Limit.Monitors) ?? 0);
    }

    minMonitorInterval(): number {
        return Math.trunc(this.limitOf(Limit.MinMonitorInterval) ?? 0);
    }

    /** Room for one more machine that uses the allowance. */
    async canAddMachine(): Promise<boolean> {
        const limit = this.machineLimit();
        return limit === null || (await this.countedMachines().count()) < limit;
    }

    async choosePlan(plan: Plan, interval: BillingInterval): Promise<void> {
        await this.forceFill({ plan, billing_interval: interval, trial_ends_at: null }).save();
    }

    // ------------------------------------------------------------ members and roles

    async hasMember(user: User): Promise<boolean> {
        return (await this.roleOf(user)) !== null;
    }

    async roleOf(user: User): Promise<WorkspaceRole | null> {
        return (await this.membershipOf(user)).role;
    }

    async customRoleOf(user: User): Promise<WorkspaceCustomRole | null> {
        if (!this.hasCustomRoles()) return null;
        const entry = await this.membershipOf(user);
        if (entry.customRoleId === null) return null;
        return (entry.custom ??= this.customRoles().whereKey(entry.customRoleId).first());
    }

    private membershipOf(user: User): Promise<MembershipEntry> {
        const read = async (): Promise<MembershipEntry> => {
            const row = await db().selectFrom('user_workspace').select(['role', 'custom_role_id']).where('workspace_id', '=', this.id).where('user_id', '=', user.id).executeTakeFirst();
            return {
                role: typeof row?.role === 'string' ? WorkspaceRole.tryFrom(row.role) : null,
                customRoleId: row?.custom_role_id == null ? null : Number(row.custom_role_id),
            };
        };
        if (!this.remembersMemberships()) return read();

        let known = memberships.get(this);
        if (known === undefined) memberships.set(this, (known = new Map()));
        let entry = known.get(user.id);
        if (entry === undefined) {
            entry = read();
            known.set(user.id, entry);
            // A failed read is not kept.
            const kept = known;
            entry.catch(() => kept.delete(user.id));
        }
        return entry;
    }

    /** Only the workspace a page is about, while reading: a page asks for the same role many times. */
    private remembersMemberships(): boolean {
        const req = scoped<Request>('request');
        return req !== undefined && ['GET', 'HEAD'].includes(req.method) && req.routeParameter<unknown>('workspace', null) === this;
    }

    async accessOf(user: User): Promise<WorkspaceAccess> {
        const role = await this.roleOf(user);
        return { role, custom: role === WorkspaceRole.Owner ? null : await this.customRoleOf(user) };
    }

    async allows(user: User, permission: WorkspacePermission): Promise<boolean> {
        return Workspace.grants(await this.accessOf(user), permission);
    }

    static grants(access: WorkspaceAccess, permission: WorkspacePermission): boolean {
        if (access.custom !== null) return access.custom.grants(permission);
        return access.role === null ? false : WorkspaceRole.can(access.role, permission);
    }

    static permissionsFor(role: WorkspaceRole, custom: WorkspaceCustomRole | null = null): WorkspacePermission[] {
        const access: WorkspaceAccess = { role, custom };
        return WorkspacePermission.cases().filter((p) => Workspace.grants(access, p));
    }

    async permissionsOf(user: User): Promise<WorkspacePermission[]> {
        const access = await this.accessOf(user);
        return access.role === null ? [] : Workspace.permissionsFor(access.role, access.custom);
    }

    /** PHP canGrant(): pass `Edition::withoutBilling()` (WorkspacePermission::offered() reads it). */
    async canGrant(actor: User, permissions: WorkspacePermission[], withoutBilling: boolean): Promise<boolean> {
        const held = await this.permissionsOf(actor);
        const offered = WorkspacePermission.offered(withoutBilling);
        return permissions.every((p) => !offered.includes(p) || held.includes(p));
    }

    /**
     * Workspace::signInRefusal(): why a sign-in rule added to the panel (single sign-on, say) keeps this person out,
     * or null. With a request it is about that session, as the dashboard asks it. Without one it is about a key or
     * token used for them.
     */
    async signInRefusal(user: User, req: Request | null = null): Promise<string | null> {
        for (const hooks of extensions().signInHooks()) {
            const why = await hooks.refuseWorkspace(this, user, req);
            if (why !== null) return why;
        }

        return null;
    }

    /** Workspace::satisfiesTwoFactor(): 2FA on, or (with a passkey) a passkey shown this session, or a sign-in hook says so. */
    async satisfiesTwoFactor(user: User, req: Request | null = null): Promise<boolean> {
        if (!this.require_two_factor || user.two_factor_confirmed_at != null) return true;

        const { Impersonation } = await import('@/server/http/impersonation');
        const { PasskeySignIn } = await import('@/server/support/Auth/PasskeySignIn');
        if ((await user.passkeys().exists()) && (req === null || !req.hasSession() || Impersonation.active(req) || PasskeySignIn.verified(req, user))) {
            return true;
        }

        if (req !== null) {
            for (const hooks of extensions().signInHooks()) {
                if (await hooks.meetsTwoFactor(this, user, req)) return true;
            }
        }
        return false;
    }

    async satisfiesGoogleSignIn(user: User, via: string | null, hd: string | null): Promise<boolean> {
        if (!this.require_google_sign_in || this.owner_id === user.id) return true;
        return via === 'google' && hd !== null && (await this.emailDomains().where('domain', hd.toLowerCase()).exists());
    }

    // ------------------------------------------------------------ page props

    /** Workspace::billingSummary(). Pass the number of counted machines when the page has them loaded. */
    async billingSummary(counted: number | null = null): Promise<WorkspaceBillingSummary> {
        const machineCount = counted ?? (await this.countedMachines().count());
        const limit = this.machineLimit();
        const onTrial = this.onTrial();
        const summary = await billing().summary(this);
        const plan = this.effectivePlan();
        return {
            plan: plan ?? null,
            // With no plan, whoever bills the workspace can still name what it's on.
            planLabel: plan === null ? (summary.planLabel ?? null) : Plan.label(plan),
            interval: this.billing_interval ?? null,
            subscriptionStatus: summary.subscriptionStatus,
            graceUntil: this.plan != null ? (this.plan_grace_until?.toIso8601String() ?? null) : null,
            hasBillingPortal: summary.hasBillingPortal,
            onTrial,
            trialEndsAt: onTrial ? (this.trial_ends_at?.toIso8601String() ?? null) : null,
            trialDaysLeft: onTrial ? Math.max(1, Math.ceil(now().diffInDays(this.trial_ends_at!))) : null,
            machineCount,
            machineLimit: limit,
            canAddMachine: limit === null || machineCount < limit,
            // Open: it can deploy, run commands and change things. Not the same as having a plan.
            active: this.isActive(),
            contract: summary.contract,
            ...(Edition.selfHosted() ? { selfHosted: true as const } : {}),
        };
    }

    /** Workspace::toPageProps(): what every workspace page gets as `workspace`. */
    async toPageProps(machineCount: number | null = null): Promise<WorkspacePageProps> {
        return {
            id: this.id,
            name: this.name,
            slug: this.slug,
            host: this.host(),
            url: this.url(),
            logoUrl: this.logoUrl(),
            billing: await this.billingSummary(machineCount),
        };
    }

    // ------------------------------------------------------------ addresses

    logoUrl(): string | null {
        return this.logo_path == null ? null : publicStorageUrl(this.logo_path);
    }

    /** The dashboard host it opens on: its custom domain, else Dashboard::host(). */
    host(): string {
        return dashboardHostFor(this.slug) ?? Dashboard.host();
    }

    /**
     * route('workspace.home', slug) plus a path; on its custom domain when it has one (CustomDomains::mapPath).
     * Like PHP, the scheme (and port) come from the current request, else APP_URL.
     */
    url(path = ''): string {
        const p = path.replace(/^\/+/, '');
        const custom = dashboardHostFor(this.slug);
        const home = custom !== null ? `https://${custom}` : route('workspace.home', { workspace: this.slug });
        return home.replace(/\/+$/, '') + (p === '' ? '' : `/${p}`);
    }

    address(): string {
        return this.url().replace(/^https?:\/\//, '');
    }
}

/** Workspace::accessOf(): the member's role and, unless they own it, their custom role. */
export interface WorkspaceAccess {
    role: WorkspaceRole | null;
    custom: WorkspaceCustomRole | null;
}

export interface WorkspaceBillingSummary {
    plan: string | null;
    planLabel: string | null;
    interval: string | null;
    subscriptionStatus: string | null;
    graceUntil: string | null;
    hasBillingPortal: boolean;
    onTrial: boolean;
    trialEndsAt: string | null;
    trialDaysLeft: number | null;
    machineCount: number;
    machineLimit: number | null;
    canAddMachine: boolean;
    active: boolean;
    contract: BillingContract | null;
    selfHosted?: true;
}

export interface WorkspacePageProps {
    id: number;
    name: string;
    slug: string;
    host: string;
    url: string;
    logoUrl: string | null;
    billing: WorkspaceBillingSummary;
}
