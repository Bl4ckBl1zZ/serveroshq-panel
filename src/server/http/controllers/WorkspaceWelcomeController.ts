/**
 * App\Http\Controllers\WorkspaceWelcomeController (app/Http/Controllers/WorkspaceWelcomeController.php).
 *
 *   show     GET   {workspace}/welcome          workspace.welcome.show     (welcome/Welcome)
 *   about    POST  {workspace}/welcome/about    workspace.welcome.about    #[NotAudited]
 *   control  POST  {workspace}/welcome/control  workspace.welcome.control  #[Audited]
 *   plan     POST  {workspace}/welcome/plan     workspace.welcome.plan     #[Audited]
 *   card     POST  {workspace}/welcome/card     workspace.welcome.card     #[Audited] (JSON)
 *   finish   POST  {workspace}/welcome/finish   workspace.welcome.finish   #[NotAudited]
 */
import { BillingInterval } from '@/server/enums/BillingInterval';
import { Currency } from '@/server/enums/Currency';
import { Plan } from '@/server/enums/Plan';
import { ConnectionException } from '@/server/httpClient/exceptions';
import { config } from '@/server/laravel/config';
import { report } from '@/server/log';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { now } from '@/server/laravel/clock';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import { trialCards } from '@/server/models/seams';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { prices } from '@/server/support/Extensions/Prices';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import type { Request } from '../Request';
import { abortIf, abortUnless, json } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    about: NotAudited('Answers to the welcome questions, kept on the workspace'),
    control: Audited,
    plan: Audited,
    card: Audited,
    finish: NotAudited('Marks the welcome flow as seen'),
};

export const SEGMENTS = ['own', 'agency', 'hosting', 'exploring'] as const;

export const SERVERS = ['1', '2-5', '6-20', '20+'] as const;

type Answers = Record<string, unknown>;

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    if (!welcoming(req, workspace)) {
        return toRoute('workspace.home', { workspace: workspace.slug });
    }

    return inertia('welcome/Welcome', await props(req, workspace));
};

/** What the welcome steps show. The site's onboarding reads the same payload. */
export async function props(req: Request, workspace: Workspace): Promise<Record<string, unknown>> {
    const answers: Answers = workspace.welcome ?? {};
    const policy = await MachinePolicies.defaultFor(workspace);
    const currency = await Currency.forWorkspace(workspace, req);
    const cards = trialCards();
    const plans = [];
    for (const plan of Plan.cases()) {
        plans.push({
            key: plan,
            label: Plan.label(plan),
            monthly: await prices().plan(plan, BillingInterval.Monthly, currency, workspace),
            annual: await prices().plan(plan, BillingInterval.Annual, currency, workspace),
            machines: Plan.machineLimit(plan),
        });
    }

    return {
        workspace: await workspace.toPageProps(),
        answers: {
            segment: answers.segment ?? null,
            servers: answers.servers ?? null,
            team: answers.team ?? null,
            plan: answers.plan ?? null,
            interval: answers.interval ?? BillingInterval.Monthly,
            control: (answers.control ?? false) ? policy.settings() : null,
        },
        presets: MachinePolicy.PRESETS,
        recommended: recommend(answers),
        plans,
        currency,
        trialDays: Workspace.TRIAL_DAYS,
        cardRequired: await needsCard(workspace),
        cardTrialDays: await cards.trialDays(workspace),
        cardVerifyUrl: await cards.verifyPath(workspace),
        canConnect: Boolean(config('daemon.install_ready')),
        apiUrl: `${String(config('app.url') ?? '').replace(/\/+$/, '')}/api/v1/machines`,
        choosePlan: !Edition.selfHosted(),
    };
}

export const about: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(welcoming(req, workspace), 403);
    const data = await req.validate({
        segment: ['required', Rule.in([...SEGMENTS])],
        servers: ['required', Rule.in([...SERVERS])],
        team: ['required', 'boolean'],
    });

    const answers: Answers = { ...(workspace.welcome ?? {}), ...data, team: boolish(data.team) };
    answers.recommended = recommend(answers);
    await workspace.forceFill({ welcome: answers }).save();

    if (!(answers.control ?? false)) {
        await (await MachinePolicies.defaultFor(workspace)).fill(MachinePolicy.preset(String(data.segment))).save();
    }

    return back();
};

export const control: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(welcoming(req, workspace), 403);
    const data = await req.validate({
        discovery: ['required', 'boolean'],
        logs: ['required', 'boolean'],
        log_ip_masking: ['required', Rule.in([...MachinePolicy.MASKING])],
        security_watch: ['required', 'boolean'],
        error_reports: ['sometimes', 'boolean'],
        status_page_new: ['required', 'boolean'],
        updates: ['required', Rule.in([...MachinePolicy.UPDATES])],
    });

    const policy = await MachinePolicies.defaultFor(workspace);
    policy.fill(Object.fromEntries(Object.entries(data).map(([key, value]) => [key, typeof value === 'string' ? value : boolish(value)])));
    if (policy.isDirty()) {
        await policy.save();
        const machines = (await (await MachinePolicies.following(policy)).pluck<number>('id')) as number[];
        await MachinePolicies.push(machines);
        await Activity.record(workspace, 'machine_policy.update', policy.name, null, null, { machines: machines.length });
    } else {
        AuditContext.nothingChanged();
    }
    await workspace.forceFill({ welcome: { ...(workspace.welcome ?? {}), control: true } }).save();

    return back();
};

export const plan: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(welcoming(req, workspace), 403);
    abortIf(Edition.selfHosted(), 404);
    abortIf(await trialCards().needsCard(workspace), 403, 'Add a card to start your trial.');
    await savePlan(req, workspace);

    return back();
};

export const card: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortIf(Edition.selfHosted(), 404);
    abortUnless(welcoming(req, workspace) && (await trialCards().needsCard(workspace)), 403);
    const data = await savePlan(req, workspace);

    const cards = trialCards();
    if (!cards.checkout) return json({ message: 'Adding a card isn’t set up here.' }, 503);

    let checkoutUrl: string;
    try {
        checkoutUrl = await cards.checkout(
            await workspace.refresh(),
            data.plan as Plan,
            data.interval,
            req.user<User>() as User,
            route('workspace.welcome.show', { workspace: workspace.slug }),
        );
    } catch (e) {
        if (e instanceof ConnectionException) {
            return json({ message: 'Unable to reach checkout right now. Please try again.' }, 503);
        }
        if (isRuntimeException(e)) {
            return json({ message: e.message }, 503);
        }
        report(e);

        return json({ message: 'Unable to start checkout right now. Please try again.' }, 503);
    }

    return json({ checkoutUrl });
};

async function savePlan(req: Request, workspace: Workspace): Promise<{ plan: string; interval: string }> {
    const data = (await req.validate({
        plan: ['required', Rule.enum(Plan)],
        interval: ['required', Rule.enum(BillingInterval)],
    })) as { plan: string; interval: string };

    const before = workspace.effectivePlan();
    await workspace
        .forceFill({
            welcome: { ...(workspace.welcome ?? {}), ...data },
            trial_plan: workspace.onTrial() ? data.plan : workspace.trial_plan,
        })
        .save();

    if (workspace.onTrial() && before !== workspace.effectivePlan()) {
        const after = workspace.effectivePlan();
        await Activity.record(workspace, 'workspace.trial_plan', after === null ? null : Plan.label(after), null, null, {
            from: before === null ? null : Plan.label(before),
        });
    }

    return { plan: data.plan, interval: data.interval };
}

/** PHP's (bool) on a validated boolean ('0', '1', 'true', 'false', true, 1...). */
function boolish(value: unknown): boolean {
    return !(value === false || value === 0 || value === '0' || value === '' || value === null || value === undefined || value === 'false');
}

export const finish: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(workspace.owner_id === (req.user<User>() as User).id, 403);
    const data = await req.validate({ skipped_at: ['nullable', 'string', 'in:about,control,plan,connect'] });

    if (await needsCard(workspace)) {
        return toRoute('workspace.welcome.show', { workspace: workspace.slug });
    }

    if (workspace.onboarded_at == null) {
        await workspace
            .forceFill({
                onboarded_at: now(),
                welcome: { ...(workspace.welcome ?? {}), skipped_at: (data.skipped_at as string | null | undefined) ?? null },
            })
            .save();
    }

    return toRoute('workspace.home', { workspace: workspace.slug });
};

async function needsCard(workspace: Workspace): Promise<boolean> {
    return !Edition.selfHosted() && (await trialCards().needsCard(workspace));
}

function welcoming(req: Request, workspace: Workspace): boolean {
    return workspace.onboarded_at == null && workspace.owner_id === (req.user<User>() as User).id;
}

/** WorkspaceWelcomeController::recommend(): the plan the answers point to. */
export function recommend(answers: Answers): Plan {
    const servers = answers.servers ?? null;
    const team = Boolean(answers.team ?? false);
    const business = ['hosting', 'agency'].includes(answers.segment as string) && team;

    if (servers === null) return Workspace.TRIAL_PLAN;
    if (servers === '6-20' || servers === '20+' || business) return Plan.Business;
    if (servers === '2-5' || team) return Plan.Pro;
    return Plan.Essential;
}
