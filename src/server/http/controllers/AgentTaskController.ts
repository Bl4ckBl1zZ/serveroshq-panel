/**
 * App\Http\Controllers\AgentTaskController (app/Http/Controllers/AgentTaskController.php): the
 * Agents page, a task's page, starting agents on a task, and acting on what they hand back.
 * Every route answers 404 unless config('serveros.agents') is on.
 *
 *   index      GET     {workspace}/agents
 *   store      POST    {workspace}/agents                               #[Audited]
 *   templates  GET     {workspace}/agents/machines/{machine}/templates
 *   show       GET     {workspace}/agents/{task}
 *   more       POST    {workspace}/agents/{task}/runs                   #[Audited]
 *   changes    GET     {workspace}/agents/{task}/runs/{run}/changes
 *   merge      POST    {workspace}/agents/{task}/runs/{run}/merge       #[Audited]
 *   deploy     POST    {workspace}/agents/{task}/runs/{run}/deploy      #[Audited]
 *   preview    POST    {workspace}/agents/{task}/runs/{run}/preview     #[Audited]
 *   stop       POST    {workspace}/agents/{task}/stop                   #[Audited]
 *   destroy    DELETE  {workspace}/agents/{task}                        #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { config } from '@/server/laravel/config';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { blank } from '@/server/laravel/validation/support';
import { Activity } from '@/server/models/Activity';
import { AgentTask } from '@/server/models/AgentTask';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { AgentContext } from '@/server/support/Agents/AgentContext';
import { AgentTasks, type AgentTaskInput } from '@/server/support/Agents/AgentTasks';
import { PullRequestsUnavailable } from '@/server/support/Agents/PullRequestsUnavailable';
import { phpTruthy } from '@/server/support/Ai/php';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { agentHosting } from '@/server/support/Extensions/AgentHosting';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { AgentShots } from '@/server/support/Workflows/AgentShots';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { inertia } from '../inertia';
import type { Request } from '../Request';
import { back, toRoute } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { props as aiKeyProps } from './WorkspaceAiController';

export const audit: ControllerAudit = {
    store: Audited,
    more: Audited,
    merge: Audited,
    deploy: Audited,
    preview: Audited,
    stop: Audited,
    destroy: Audited,
};

type Bag = Record<string, unknown>;

function enabled(): void {
    abortUnless(Boolean(config('serveros.agents')), 404);
}

function own(workspace: Workspace, task: AgentTask): void {
    abortUnless(task.workspace_id === workspace.id, 404);
}

async function canRun(req: Request, workspace: Workspace): Promise<void> {
    if (!(await workspace.hasAutomations())) {
        throw ValidationException.withMessages({ prompt: 'Agents come with Pro. Choose Pro or Scale to use them.' });
    }
    if (!(req.user<User>() as User).hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ prompt: 'Turn on two-factor authentication to run agents.' });
    }
}

const recent = (workspace: Workspace, limit: number) =>
    AgentTask.query().where('workspace_id', workspace.id).with('machine', 'user').latest('updated_at').limit(limit).get() as Promise<AgentTask[]>;

/** The run, by its id in the route, among the task's own. */
async function runOf(req: Request, task: AgentTask): Promise<WorkflowRun> {
    const id = Number(req.routeParameter<string>('run'));
    return (await task.runs().findOrFail(id)) as WorkflowRun;
}

export const index: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>() as User;
    const tasks = AgentTasks.make();
    const list = await recent(workspace, 200);
    const from = req.string('from');
    const context = from !== '' && (await Gate.allows('manageMachines', workspace)) ? await AgentContext.resolve(workspace, from) : null;

    return inertia('workspace/Agents', {
        workspace: await workspace.toPageProps(),
        tasks: await tasks.rows(list),
        boxes: () => AgentTasks.machines(workspace),
        // The sidebar's AI keys dialog, as on Settings › AI and MCP.
        aiKeys: async () => aiKeyProps(workspace, await Gate.allows('manageSettings', workspace)),
        // Somewhere to run agents without a machine of their own, when a package offers it.
        hosting: async () => ((await Gate.allows('manageMachines', workspace)) ? agentHosting().offer(workspace, user) : null),
        context:
            context === null
                ? null
                : {
                      ref: context.ref,
                      kind: context.kind,
                      label: context.label,
                      preview: [...context.text].slice(-1200).join(''),
                      lines: context.text.split('\n').length,
                      prompt: context.prompt,
                      repo: context.repo,
                      branch: context.branch,
                      machineId: context.machine_id,
                  },
        planAllows: await workspace.hasAutomations(),
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
    });
};

export const show: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    const user = req.user<User>() as User;
    const tasks = AgentTasks.make();
    await task.load('machine', 'user');
    const canManage = await Gate.allows('manageMachines', workspace);

    return inertia('workspace/AgentTaskShow', {
        workspace: await workspace.toPageProps(),
        task: await tasks.detail(task, true, canManage),
        // The rail of other tasks, like a chat app's history.
        tasks: async () => tasks.rows(await recent(workspace, 60)),
        canManage,
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
        maxAgents: AgentTask.MAX_AGENTS,
        aiKeys: async () => aiKeyProps(workspace, await Gate.allows('manageSettings', workspace)),
        // A package's machine still being made for it: the setup screen.
        setup: () => agentHosting().progress(task),
    });
};

export const store: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>() as User;
    const tasks = AgentTasks.make();
    const hosting = agentHosting();
    await Gate.authorize('manageMachines', workspace);
    // Agents on ServerOS's machines need no plan: they're paid in agent time.
    if (!req.boolean('hosted')) {
        await canRun(req, workspace);
    }

    const input = (await req.validate(
        {
            prompt: ['required', 'string', 'max:' + AgentSpec.MAX_PROMPT],
            title: ['nullable', 'string', 'max:160'],
            hosted: ['boolean'],
            machine_id: ['required_unless:hosted,true', 'nullable', 'integer'],
            service: ['required_unless:hosted,true', 'nullable', 'string', 'max:255', 'starts_with:docker:'],
            agent: ['required', Rule.in(Object.keys(AgentSpec.AGENTS))],
            model: ['nullable', 'string', 'max:80', 'regex:#^[A-Za-z0-9._:/\\[\\]-]{1,80}$#'],
            repo: ['nullable', 'string', 'max:200'],
            branch: ['nullable', 'string', 'max:200'],
            pull_request: ['boolean'],
            agents: ['required', 'integer', 'min:1', 'max:' + AgentTask.MAX_AGENTS],
            setup: ['nullable', 'string', 'max:500'],
            check: ['nullable', 'string', 'max:500'],
            allow_hosts: ['nullable', 'string', 'max:1000'],
            minutes: ['nullable', 'integer', 'min:' + AgentSpec.MIN_MINUTES, 'max:' + AgentSpec.MAX_MINUTES],
            context: ['nullable', 'string', 'max:200'],
            when: ['nullable', Rule.in(['now', 'tonight'])],
        },
        { 'model.regex': 'That isn’t a model name, like opus or gpt-5-codex.', 'service.starts_with': 'Agents run inside containers: choose one.' },
    )) as Bag;

    const repo = String(input.repo ?? '').trim();
    if (repo !== '') {
        const parsed = ReleaseSpec.github(repo);
        if (parsed === null) {
            throw ValidationException.withMessages({ repo: 'Enter the repository as owner/name, or its GitHub URL.' });
        }
        input.repo = `${parsed[0]}/${parsed[1]}`;
    }
    const branch = String(input.branch ?? '').trim();
    if (!ReleaseSpec.validBranch(branch === '' || branch === '0' ? 'main' : branch)) {
        throw ValidationException.withMessages({ branch: 'That isn’t a branch name.' });
    }
    if (input.agent === 'opencode' && blank(input.model ?? null)) {
        throw ValidationException.withMessages({ model: 'Choose OpenCode’s model, like ollama/qwen3-coder:30b.' });
    }
    input.pull_request = phpTruthy(input.pull_request ?? false);
    const context = !blank(input.context ?? null) ? await AgentContext.resolve(workspace, String(input.context)) : null;
    if (!blank(input.context ?? null) && context === null) {
        throw ValidationException.withMessages({ prompt: 'What this task started from is gone.' });
    }

    if (req.boolean('hosted')) {
        try {
            const [machine, service] = await hosting.place(workspace, user, Math.trunc(Number(input.agents)));
            input.machine_id = machine.id;
            input.service = service;
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw ValidationException.withMessages({ prompt: e.message });
        }
    }

    let task: AgentTask;
    try {
        // All or nothing: a task the line has no room for isn't left behind.
        task = await transaction(async () => {
            const created = await tasks.create(
                workspace,
                user,
                { ...input, machine_id: Math.trunc(Number(input.machine_id)), agents: Math.trunc(Number(input.agents)) } as unknown as AgentTaskInput,
                context,
            );
            const when = String(req.input('when') ?? '') || 'now';
            await tasks.request(created, user, created.agents, null, null, when);
            await Activity.record(workspace, 'agent.task', created.title, null, user, { task: created.id, agents: created.agents });

            return created;
        });
    } catch (e) {
        if (e instanceof PullRequestsUnavailable) {
            throw ValidationException.withMessages({ pull_request: e.message });
        }
        if (e instanceof RuntimeException) {
            throw ValidationException.withMessages({ prompt: e.message });
        }
        throw e;
    }

    return toRoute('workspace.agents.show', { workspace: workspace.slug, task: task.id });
};

export const more: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    const user = req.user<User>() as User;
    await Gate.authorize('manageMachines', workspace);
    const machine = (await task.related<Machine>('machine'))!;
    if (machine.hosted_by === null) {
        await canRun(req, workspace);
    }

    const input = (await req.validate({
        agents: ['required', 'integer', 'min:1', 'max:' + AgentTask.MAX_AGENTS],
        notes: ['nullable', 'string', 'max:4000'],
        after: ['nullable', 'integer'],
        when: ['nullable', Rule.in(['now', 'tonight'])],
    })) as Bag;
    const hasAfter = input.after !== undefined && input.after !== null;
    const after = hasAfter ? ((await task.runs().find(Number(input.after))) as WorkflowRun | null) : null;
    if (hasAfter && after === null) {
        throw ValidationException.withMessages({ notes: 'That agent isn’t part of this task.' });
    }
    if (after !== null && blank(input.notes ?? null)) {
        throw ValidationException.withMessages({ notes: 'Say what to change.' });
    }

    let asked: { started: WorkflowRun[]; queued: number };
    try {
        asked = await AgentTasks.make().request(
            task,
            user,
            Math.trunc(Number(input.agents)),
            (input.notes as string | null | undefined) ?? null,
            after,
            String(input.when ?? 'now'),
        );
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ notes: e.message });
    }
    await Activity.record(workspace, after !== null ? 'agent.follow_up' : 'agent.more', task.title, null, user, {
        started: asked.started.length,
        waiting: asked.queued,
    });

    return back();
};

export const changes: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    await Gate.authorize('manageMachines', workspace);
    const found = await runOf(req, task);
    const pr = AgentTasks.prFor(task, found);
    if (pr === null) {
        return json({ pr: null, files: [] });
    }
    const files = await AgentTasks.make().pullRequestFiles(workspace, pr);

    return json({ pr, files: files ?? [], unavailable: files === null });
};

async function act(req: Request, action: (task: AgentTask, run: WorkflowRun, workspace: Workspace, user: User) => Promise<unknown>) {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    await Gate.authorize('manageMachines', workspace);
    const user = req.user<User>() as User;
    if (!user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ task: 'Turn on two-factor authentication to merge and deploy.' });
    }
    const found = await runOf(req, task);

    try {
        await action(task, found, workspace, user);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ task: e.message });
    }

    return back();
}

export const merge: Handler = (req) =>
    act(req, async (task, run, workspace, user) => {
        const sha = await AgentTasks.make().merge(task, run, user);
        await Activity.record(workspace, 'agent.merge', task.title, null, user, { commit: sha.substring(0, 7) });
    });

export const deploy: Handler = (req) => act(req, (task, run, _workspace, user) => AgentTasks.make().deploy(task, run, user));

export const preview: Handler = (req) => act(req, (task, run) => AgentTasks.make().startPreview(task, run));

/** The deploy dialog's templates for one machine, to set up a Coding agent from the Agents page. */
export const templates: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    return json({ templates: ServiceTemplateCatalog.make().toPageProps(machine) });
};

export const stop: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    await Gate.authorize('manageMachines', workspace);

    await AgentTasks.make().stop(task, req.user<User>() as User);

    return back();
};

export const destroy: Handler = async (req) => {
    enabled();
    const workspace = req.routeParameter<Workspace>('workspace');
    const task = req.routeParameter<AgentTask>('task');
    own(workspace, task);
    await Gate.authorize('manageMachines', workspace);
    if (await task.runs().where('state', 'running').exists()) {
        throw ValidationException.withMessages({ task: 'Stop its agents before you delete it.' });
    }

    // Its workflow goes too, with every run of it and their screenshots.
    const workflow = await task.related<Workflow | null>('workflow');
    for (const run of (await task.runs().get()) as WorkflowRun[]) {
        await AgentShots.forget(run);
    }
    await task.delete();
    await workflow?.delete();
    await Activity.record(workspace, 'agent.task.delete', task.title);

    return toRoute('workspace.agents.index', { workspace: workspace.slug });
};

