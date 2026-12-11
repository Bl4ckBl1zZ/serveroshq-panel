/**
 * App\Http\Controllers\WorkflowController (app/Http/Controllers/WorkflowController.php):
 * the Workflows list, the editor, saving and turning workflows on, running them by hand,
 * approving or declining an agent's run, cancelling a run, rolling a release back, and
 * the webhook that starts one.
 *
 *   index          GET     {workspace}/workflows
 *   store          POST    {workspace}/workflows                                     #[Audited]
 *   show           GET     {workspace}/workflows/{workflow}
 *   update         PUT     {workspace}/workflows/{workflow}                          #[Audited]
 *   destroy        DELETE  {workspace}/workflows/{workflow}                          #[Audited]
 *   agentAccess    PUT     {workspace}/workflows/{workflow}/agent-access             #[Audited]
 *   run            POST    {workspace}/workflows/{workflow}/run                      #[Audited]
 *   approve        POST    {workspace}/workflows/{workflow}/runs/{run}/approve       #[Audited]
 *   decline        POST    {workspace}/workflows/{workflow}/runs/{run}/decline       #[Audited]
 *   undo           POST    {workspace}/workflows/{workflow}/runs/{run}/undo/{node}   #[Audited]
 *   rollback       POST    {workspace}/workflows/{workflow}/runs/{run}/rollback/{node} #[Audited]
 *   cancel         POST    {workspace}/workflows/{workflow}/runs/{run}/cancel        #[Audited]
 *   rotateWebhook  POST    {workspace}/workflows/{workflow}/webhook                  #[Audited]
 *   hook           POST    api/hooks/workflows/{token}
 */
import crypto from 'node:crypto';
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { isArr, toInt, toStr } from '@/server/support/Ai/php';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { phpJsonEncode } from '@/server/casts/WorkflowGraph';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { AgentUndo } from '@/server/support/Workflows/AgentUndo';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowInputs } from '@/server/support/Workflows/WorkflowInputs';
import { WorkflowSchedule } from '@/server/support/Workflows/WorkflowSchedule';
import { type Graph, WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';
import { WorkflowText } from '@/server/support/Workflows/WorkflowText';
import { inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import { abort, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    destroy: Audited,
    agentAccess: Audited,
    run: Audited,
    cancel: Audited,
    approve: Audited,
    decline: Audited,
    undo: Audited,
    rollback: Audited,
    rotateWebhook: Audited,
};

type Bag = Record<string, unknown>;

function graphOf(workflow: { graph: unknown }): Graph {
    const g = workflow.graph;
    return (isArr(g) ? g : { nodes: [], edges: [] }) as unknown as Graph;
}

function nodesOf(graph: unknown): Bag[] {
    return (isArr(graph) && isArr(graph.nodes) ? Object.values(graph.nodes) : []) as Bag[];
}

function triggerRulesOf(graph: Graph): Bag {
    const trigger = graph.nodes.find((n) => n.kind === 'trigger');
    return (isArr(trigger?.rules) ? trigger.rules : {}) as Bag;
}

function own(workspace: Workspace, workflow: Workflow): void {
    abortUnless(workflow.workspace_id === workspace.id, 404);
}

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflows = await workspace.workflows().orderBy('name').get();
    const runs = workflows.length === 0 ? [] : await WorkflowRun.query().whereIn('workflow_id', workflows.map((w) => w.id)).where('started_at', '>=', now().subDays(7)).get();
    const allows = await workspace.hasAutomations();

    return inertia('workspace/Workflows', {
        workspace: await workspace.toPageProps(),
        workflows: workflows.map((w) => {
            const recent = runs.filter((r) => r.workflow_id === w.id);
            const last = [...recent].sort((a, b) => b.id - a.id)[0] ?? null;

            return {
                id: w.id,
                name: w.name,
                description: w.description,
                enabled: w.enabled,
                trigger: w.trigger,
                rules: { ...w.triggerRules() },
                steps: Math.max(0, nodesOf(w.graph).length - 1),
                lastRun: last !== null ? { state: last.state, at: last.started_at.toIso8601String() } : null,
                lastRunAt: w.last_run_at?.toIso8601String() ?? null,
                runs7d: recent.length,
                failed7d: recent.filter((r) => r.state === 'failed').length,
                nextRunAt: w.enabled ? (w.next_run_at?.toIso8601String() ?? null) : null,
            };
        }),
        approvals: await approvals(workspace),
        templates: WorkflowTemplates.list(),
        planAllows: allows,
        preview: allows
            ? null
            : {
                  graph: (await WorkflowTemplates.build('ci-deploy', workspace)).graph,
                  options: await WorkflowInputs.options(workspace),
              },
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    if (!(await workspace.hasAutomations())) {
        throw ValidationException.withMessages({ template: 'Workflows come with Pro. Choose Pro or Scale to use them.' });
    }
    if ((await workspace.workflows().count()) >= 100) {
        throw ValidationException.withMessages({ template: 'A workspace can have 100 workflows.' });
    }

    const key = String((await req.validate({ template: ['required', Rule.in(WorkflowTemplates.list().map((t) => t.key))] })).template);
    const template = await WorkflowTemplates.build(key, workspace);
    const user = req.user<User>() as User;

    const workflow = await workspace.workflows().create({
        name: template.name,
        graph: template.graph,
        trigger: toStr(triggerRulesOf(template.graph).event ?? 'manual'),
        run_as: user.id,
        enabled: false,
    });
    if (workflow.trigger === 'webhook') {
        workflow.rotateWebhook();
        await workflow.save();
    }
    await Activity.record(workspace, 'workflow.add', workflow.name);

    return toRoute('workspace.workflows.show', { workspace: workspace.slug, workflow: workflow.id });
};

async function runProps(run: WorkflowRun, canManage: boolean): Promise<Bag> {
    return { ...(await run.toPageProps(canManage)), graph: canManage ? run.graph : WorkflowSteps.withoutSecrets(graphOf(run)) };
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    const canManage = await Gate.allows('manageMachines', workspace);
    const runId = req.integer('run') || null;
    const run = runId !== null ? await workflow.runs().find(runId) : null;
    const user = req.user<User>() as User;
    const runAs = await workflow.related<User | null>('runAs');

    return inertia('workspace/WorkflowEditor', {
        workspace: await workspace.toPageProps(),
        workflow: {
            id: workflow.id,
            name: workflow.name,
            description: workflow.description,
            enabled: workflow.enabled,
            agentAccess: AgentAccess.of(workflow),
            agentCeiling: AgentAccess.ceiling(workflow.graph),
            destructive: AgentAccess.destructiveKinds(workflow.graph).map((kind) => WorkflowText.kindLabel(kind)),
            trigger: workflow.trigger,
            graph: canManage ? workflow.graph : WorkflowSteps.withoutSecrets(graphOf(workflow)),
            webhookUrl: canManage ? workflow.webhookUrl() : null,
            nextRunAt: workflow.enabled ? (workflow.next_run_at?.toIso8601String() ?? null) : null,
            runAs: runAs?.name ?? null,
            updatedAt: workflow.updated_at?.toIso8601String() ?? null,
        },
        problems: { ...(await WorkflowSteps.problems(WorkflowSteps.clean(workflow.graph), workspace)) },
        options: await options(workspace),
        runs: async () => {
            const rows = await workflow.runs().latest('id').limit(30).get();
            const out: Bag[] = [];
            for (const r of rows) {
                const trigger = (isArr(r.trigger) ? r.trigger : {}) as Bag;
                out.push({
                    id: r.id,
                    state: r.state,
                    agent: AgentRuns.of(r)?.name ?? null,
                    trigger: trigger.summary ?? '',
                    kind: trigger.kind ?? 'manual',
                    user: await r.startedByName(),
                    startedAt: r.started_at.toIso8601String(),
                    seconds: Math.trunc(r.started_at.diffInSeconds(r.finished_at ?? now())),
                });
            }
            return out;
        },
        run: async () => (run !== null ? runProps(run, canManage) : null),
        lastRun: async () => {
            const last = await workflow.runs().latest('id').first();
            return last !== null ? runProps(last, canManage) : null;
        },
        waiting: async () => (await workflow.runs().where('state', AgentRuns.STATE).latest('id').pluck('id')).map((id) => toInt(id)),
        canManage,
        planAllows: await workspace.hasAutomations(),
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
    });
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        name: ['required', 'string', 'max:80'],
        description: ['nullable', 'string', 'max:280'],
        enabled: ['required', 'boolean'],
        graph: ['required', 'array'],
        'graph.nodes': ['present', 'array', 'max:' + WorkflowSteps.MAX_NODES],
        'graph.edges': ['present', 'array', 'max:' + WorkflowSteps.MAX_EDGES],
    });
    const enabled = [true, 1, '1', 'true', 'on'].includes(data.enabled as never);
    const user = req.user<User>() as User;

    const graph = WorkflowSteps.clean(data.graph);
    const problems = await WorkflowSteps.problems(graph, workspace);
    if (enabled && !(await workspace.hasAutomations())) {
        throw ValidationException.withMessages({ enabled: 'Workflows come with Pro. Choose Pro or Scale to turn one on.' });
    }
    if (enabled && Object.keys(problems).length > 0) {
        throw ValidationException.withMessages({ enabled: 'Fix the steps marked with a warning before turning it on.' });
    }
    if (WorkflowSteps.hasCommand(graph) && !user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ graph: 'Workflows that run commands run them as you, so turn on two-factor authentication first.' });
    }

    const rules = triggerRulesOf(graph);
    const event = toStr(rules.event ?? 'manual');
    const wasEnabled = workflow.enabled;
    const description = data.description;

    workflow.fill({
        name: String(data.name).trim(),
        description: typeof description === 'string' && description.trim() !== '' ? description.trim() : null,
        enabled,
        graph,
        trigger: event,
        run_as: user.id,
        next_run_at: event === 'schedule' ? WorkflowSchedule.next(rules) : null,
    });
    if (event === 'webhook' && workflow.webhook_token === null) {
        workflow.rotateWebhook();
    }
    await workflow.save();

    await Activity.record(workspace, enabled && !wasEnabled ? 'workflow.enable' : !enabled && wasEnabled ? 'workflow.disable' : 'workflow.update', workflow.name);

    return back();
};

export const agentAccess: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    await Gate.authorize('manageMachines', workspace);
    if (workflow.internal) abort(404);

    const access = String((await req.validate({ access: ['required', Rule.in([...AgentAccess.LEVELS])] })).access);
    if (access === AgentAccess.AUTO && AgentAccess.ceiling(workflow.graph) === AgentAccess.ASK) {
        throw ValidationException.withMessages({ access: 'It has a step that stops or replaces things, so agents always need a person to approve it.' });
    }
    if (workflow.agent_access === access) {
        AuditContext.nothingChanged();

        return back();
    }

    workflow.agent_access = access;
    await workflow.save();
    await Activity.record(workspace, 'workflow.agent_access', workflow.name, null, null, { access });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    await Gate.authorize('manageMachines', workspace);

    await Activity.record(workspace, 'workflow.remove', workflow.name);
    await workflow.delete();

    return toRoute('workspace.workflows.index', { workspace: workspace.slug });
};

export const run: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    await Gate.authorize('manageMachines', workspace);
    if (!(await workspace.hasAutomations())) {
        throw ValidationException.withMessages({ run: 'Workflows come with Pro.' });
    }
    const problems = await WorkflowSteps.problems(WorkflowSteps.clean(workflow.graph), workspace);
    if (Object.keys(problems).length > 0) {
        throw ValidationException.withMessages({ run: 'Fix the steps marked with a warning first.' });
    }

    const user = req.user<User>() as User;
    const data = await WorkflowInputs.sampleData(workflow);
    const by = AuditContext.viewAsSession(user) === null ? user.name : AuditContext.SUPPORT;
    const started = await WorkflowEngine.make().start(workflow, 'manual', `Run by ${by}`, data, user);
    if (started === null) {
        throw ValidationException.withMessages({ run: 'It has run ' + Workflow.RUNS_PER_HOUR + ' times in the last hour; try again later.' });
    }

    return toRoute('workspace.workflows.show', { workspace: workspace.slug, workflow: workflow.id, run: started.id });
};

export const cancel: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    const run = req.routeParameter<WorkflowRun>('run');
    own(workspace, workflow);
    abortUnless(run.workflow_id === workflow.id, 404);
    await Gate.authorize('manageMachines', workspace);

    await WorkflowEngine.make().cancel(run, req.user<User>() as User);

    return back();
};

export const approve: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    const run = req.routeParameter<WorkflowRun>('run');
    own(workspace, workflow);
    abortUnless(run.workflow_id === workflow.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const user = req.user<User>() as User;
    if (!user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ approve: 'Turn on two-factor authentication to approve an agent’s run: it acts on your machines.' });
    }
    if (AgentAccess.of(workflow) === AgentAccess.OFF) {
        throw ValidationException.withMessages({ approve: 'Agents can’t run this workflow any more: its agent access is off. Decline it, or turn agent access back on first.' });
    }
    try {
        await AgentRuns.make().approve(run, user);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ approve: e.message });
        throw e;
    }

    return toRoute('workspace.workflows.show', { workspace: workspace.slug, workflow: workflow.id, run: run.id });
};

export const decline: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    const run = req.routeParameter<WorkflowRun>('run');
    own(workspace, workflow);
    abortUnless(run.workflow_id === workflow.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const why = (await req.validate({ why: ['nullable', 'string', 'max:500'] })).why;
    try {
        await AgentRuns.make().decline(run, req.user<User>() as User, typeof why === 'string' ? why : null);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ approve: e.message });
        throw e;
    }

    return toRoute('workspace.workflows.show', { workspace: workspace.slug, workflow: workflow.id, run: run.id });
};

export const undo: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    const run = req.routeParameter<WorkflowRun>('run');
    const node = String(req.routeParameter<string>('node'));
    own(workspace, workflow);
    abortUnless(run.workflow_id === workflow.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        kind: ['required', Rule.in(AgentUndo.KINDS)],
        confirm: [Rule.requiredIf(req.input('kind') === 'restore'), 'accepted_if:kind,restore'],
    });
    const user = req.user<User>() as User;
    if (!user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ undo: 'Turn on two-factor authentication to undo an agent’s steps: it acts on your machines.' });
    }

    let job;
    try {
        job = await AgentUndo.make().undo(run, node, String(data.kind), user);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ undo: e.message });
        throw e;
    }

    return toRoute('workspace.machines.show', { workspace: workspace.slug, machine: job.machine_id, job: job.id });
};

/** WorkflowController::approvals(): agents' runs waiting for a person, newest first. */
export async function approvals(workspace: Workspace): Promise<Bag[]> {
    const ids = (await workspace.workflows().pluck('id')).map((id) => toInt(id));
    if (ids.length === 0) return [];
    const runs = await WorkflowRun.query().whereIn('workflow_id', ids).where('state', AgentRuns.STATE).with('workflow').with('user').latest('id').limit(50).get();
    const out: Bag[] = [];
    for (const r of runs) {
        const workflow = await r.related<Workflow>('workflow');
        out.push({
            id: r.id,
            workflowId: r.workflow_id,
            workflow: workflow.name,
            agent: AgentRuns.props(r),
            by: await r.startedByName(),
            at: r.started_at.toIso8601String(),
        });
    }
    return out;
}

export const rollback: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    const run = req.routeParameter<WorkflowRun>('run');
    const node = String(req.routeParameter<string>('node'));
    own(workspace, workflow);
    abortUnless(run.workflow_id === workflow.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const steps = (isArr(run.steps) && !Array.isArray(run.steps) ? run.steps : {}) as Record<string, Bag>;
    const step = steps[node] ?? null;
    const rules = (nodesOf(run.graph).find((n) => n.id === node)?.rules ?? {}) as Bag;
    const commit = isArr(step) ? (step.rollbackTo ?? null) : null;
    const machine: Machine | null = await workspace.machines().find(toInt(rules.machine_id ?? 0));
    if (typeof commit !== 'string' || machine === null || (step?.rolledBack ?? false)) abort(404);
    const user = req.user<User>() as User;
    if (!user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ rollback: 'Turn on two-factor authentication to roll back releases.' });
    }
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine!, 'release');
    if (reason !== null) {
        throw ValidationException.withMessages({ rollback: reason });
    }

    let job;
    try {
        job = await queue.queue(machine!, user, 'release', await ReleaseSpec.job(workspace, rules, commit as string), toStr(rules.service), WorkflowEngine.JOB_TIMEOUT_MINUTES * 60 - 60);
    } catch (e) {
        if (e instanceof RuntimeException) throw ValidationException.withMessages({ rollback: e.message });
        throw e;
    }
    run.steps = { ...steps, [node]: { ...(step as Bag), rolledBack: true } } as WorkflowRun['steps'];
    await run.save();

    return toRoute('workspace.machines.show', { workspace: workspace.slug, machine: machine!.id, job: job.id });
};

export const rotateWebhook: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const workflow = req.routeParameter<Workflow>('workflow');
    own(workspace, workflow);
    await Gate.authorize('manageMachines', workspace);

    workflow.rotateWebhook();
    await workflow.save();
    await Activity.record(workspace, 'workflow.webhook', workflow.name);

    return back();
};

export const hook: Handler = async (req) => {
    const token = String(req.routeParameter<string>('token'));
    const workflow = await Workflow.query().with('workspace').where('webhook_hash', crypto.createHash('sha256').update(token).digest('hex')).first();
    const stored = Buffer.from(toStr(workflow?.webhook_token ?? ''));
    const given = Buffer.from(token);
    if (workflow === null || stored.length !== given.length || !crypto.timingSafeEqual(stored, given)) {
        return json({ error: 'Unknown webhook.' }, 404);
    }
    if (!workflow.enabled || workflow.trigger !== 'webhook') {
        return json({ error: 'This workflow is turned off.' }, 409);
    }

    const body = req.isJson() ? req.json<unknown>() : req.except([]);
    let data: Bag = Object.fromEntries(Object.entries(isArr(body) ? body : {}).slice(0, 50));
    if (Buffer.byteLength(phpJsonEncode(data)) > 16_000) {
        data = { _truncated: true };
    }

    const started = await WorkflowEngine.make().start(workflow, 'webhook', 'Webhook from ' + (req.ip() || 'unknown'), data);
    if (started === null) {
        return json({ error: 'It has run too often in the last hour.' }, 429);
    }

    return json({ run: started.id, state: started.state }, 202);
};

async function options(workspace: Workspace): Promise<Bag> {
    const opts = await WorkflowInputs.options(workspace);
    const machines = new Map((await workspace.machines().get()).map((m) => [m.id, m]));
    const monitors = new Map((await workspace.monitors().get()).map((m) => [m.id, m]));

    const monitorRows = opts.monitors.map((m) => {
        const monitor = monitors.get(m.id);
        let target: string | null = null;
        if (monitor !== undefined) {
            if (monitor.type === 'tcp') target = monitor.target();
            else {
                const host = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/.exec(toStr(monitor.url))?.[1] ?? '';
                target = host !== '' ? host : monitor.target();
            }
        }
        return { ...m, target };
    });
    const machineRows = opts.machines.map((m) => {
        const machine = machines.get(m.id) ?? null;
        const inventory: Record<string, Bag> = {};
        const raw = isArr(machine?.inventory) ? (machine.inventory as Bag).services : null;
        for (const service of isArr(raw) ? Object.values(raw) : []) {
            if (isArr(service) && typeof service.key === 'string') inventory[service.key] = service as Bag;
        }

        return {
            ...m,
            isolates: machine !== null && DaemonJobQueue.canRunIsolatedAgents(machine),
            services: m.services.map((s) => {
                const found = inventory[s.key] ?? null;
                const image = found?.image ?? (isArr(found?.details) ? (found.details as Bag).image : undefined) ?? null;

                return {
                    ...s,
                    label: machine !== null && found !== null ? (ServiceLabels.for(machine, found) ?? AppReleases.parse(s.name)?.app ?? null) : null,
                    image: typeof image === 'string' ? image : null,
                    icon: machine !== null && found !== null ? ServiceLabels.iconUrl(machine, found) : null,
                };
            }),
        };
    });

    return { ...opts, monitors: monitorRows, machines: machineRows };
}
