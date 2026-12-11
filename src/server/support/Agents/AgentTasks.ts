/**
 * App\Support\Agents\AgentTasks. Agent tasks ride on the workflow engine: a task owns a
 * one-step workflow (manual trigger, then an agent step), and every agent working on it is a
 * run of that workflow. The engine already clones the repository, runs the agent in the
 * machine's container and opens the pull request.
 *
 * Around that: agents queue when their machine is full or were asked to run tonight, a task can
 * start from a failed deploy or a machine's logs, and a pull request can be merged and deployed
 * from the task.
 */
import { createHash } from 'node:crypto';
import { transaction } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Http } from '@/server/httpClient';
import type { PendingRequest } from '@/server/httpClient/PendingRequest';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { blank } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import { AgentQueued } from '@/server/models/AgentQueued';
import { AgentTask } from '@/server/models/AgentTask';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { mbSubstr } from '@/server/support/Ai/php';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { agentHosting, type AgentHosting } from '@/server/support/Extensions/AgentHosting';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { Previews } from '@/server/support/Projects/Previews';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { PullRequestsUnavailable } from './PullRequestsUnavailable';

type Row = Record<string, unknown>;

export interface AgentTaskInput {
    prompt: string;
    title?: string | null;
    machine_id: number;
    service: string;
    agent: string;
    model?: string | null;
    repo?: string | null;
    branch?: string | null;
    pull_request: boolean;
    agents: number;
    setup?: string | null;
    check?: string | null;
    allow_hosts?: string | null;
    minutes?: number | null;
}

export interface AgentTaskContext {
    ref: string;
    kind: string;
    label: string;
    text: string;
}

export interface PullRequestState {
    state: string;
    merged: boolean;
    mergeSha: string | null;
    headSha: string | null;
    headRef: string | null;
    headRepo: string | null;
}

export interface PullRequestFile {
    path: string;
    status: string;
    additions: number;
    deletions: number;
    patch: string | null;
}

interface FeedStep {
    k: string;
    t: string;
    d: string | null;
}

interface PlanItem {
    t: string;
    s: string;
}

const isRow = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);

/** PHP `trim((string) $v) ?: null`. */
const trimmedOrNull = (v: unknown): string | null => {
    const s = String(v ?? '').trim();
    return s === '' || s === '0' ? null : s;
};

/** PHP's bare array_filter(): drops null, false, 0, '', '0' and []. */
const truthy = (v: unknown): boolean => !(v === null || v === undefined || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && v.length === 0));

const stepOf = (run: WorkflowRun): Row => (isRow(run.steps?.[AgentTasks.NODE]) ? (run.steps[AgentTasks.NODE] as Row) : {});

const dataOf = (run: WorkflowRun): Row => (isRow(run.trigger?.data) ? (run.trigger.data as Row) : {});

const sha1 = (value: string) => createHash('sha1').update(value).digest('hex');

/** The machine's inventory services, as a list. */
function servicesOf(machine: Machine): unknown[] {
    const inventory = isRow(machine.inventory) ? machine.inventory : {};
    const services = inventory.services;
    return Array.isArray(services) ? services : isRow(services) ? Object.values(services) : [];
}

/** The parts of `at` as wall-clock time in `zone`. */
function wallClock(at: number, zone: string): { y: number; m: number; d: number; h: number; i: number; s: number } {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(new Date(at));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), i: get('minute'), s: get('second') };
}

/** The instant that's `y-m-d h:00` on the wall clock of `zone`. */
function zonedInstant(y: number, m: number, d: number, h: number, zone: string): number {
    const guess = Date.UTC(y, m - 1, d, h, 0, 0);
    let at = guess;
    for (let i = 0; i < 2; i++) {
        const w = wallClock(at, zone);
        const offset = Date.UTC(w.y, w.m - 1, w.d, w.h, w.i, w.s) - at;
        at = guess - offset;
    }
    return at;
}

/** timezone_identifiers_list(): the canonical zones, and UTC. */
function knownZone(zone: unknown): zone is string {
    if (typeof zone !== 'string') return false;
    if (zone === 'UTC') return true;
    try {
        return (Intl as unknown as { supportedValuesOf(key: string): string[] }).supportedValuesOf('timeZone').includes(zone);
    } catch {
        return false;
    }
}

export class AgentTasks {
    static readonly KEY = 'App\\Support\\Agents\\AgentTasks';

    static readonly NODE = 'agent';

    static readonly TRIGGER = 'agent_task';

    /** What one agent needs, roughly: the agent itself plus the installs and tests it runs. */
    static readonly GB_PER_AGENT = 2;

    static readonly MAX_SLOTS = 6;

    /** Busier than this (CPU %), a machine isn't quiet enough for tonight's agents. */
    static readonly QUIET_CPU = 40;

    /** How long after 1am tonight's agents may still start, before waiting for the next night. */
    static readonly QUIET_WINDOW_HOURS = 5;

    static readonly MAX_WAITING_PER_TASK = 20;

    static readonly MAX_WAITING_PER_WORKSPACE = 60;

    constructor(
        private readonly engine: WorkflowEngine = WorkflowEngine.make(),
        private readonly github: GitHubApp = GitHubApp.make(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly previews: Previews = Previews.make(),
        private readonly hosting: AgentHosting = agentHosting(),
    ) {}

    static make(): AgentTasks {
        return app.make<AgentTasks>(AgentTasks.KEY, () => new AgentTasks());
    }

    async create(workspace: Workspace, user: User, input: AgentTaskInput, context: AgentTaskContext | null = null): Promise<AgentTask> {
        const machine = (await workspace.machines().find(input.machine_id)) as Machine | null;
        if (machine === null) {
            throw new RuntimeException('Choose one of this workspace’s machines.');
        }

        const prompt = input.prompt.trim();
        const title = trimmedOrNull(input.title ?? '') ?? AgentTasks.titleFrom(prompt);
        const repo = trimmedOrNull(input.repo ?? '');
        const branch = trimmedOrNull(input.branch ?? '') ?? 'main';
        const rules: Row = Object.fromEntries(
            Object.entries({
                machine_id: machine.id,
                service: input.service,
                agent: input.agent,
                model: trimmedOrNull(input.model ?? ''),
                prompt,
                repo,
                // Each run says which branch it starts from, so a follow-up can build on an
                // earlier agent's branch.
                branch: repo === null ? null : '{{data.base}}',
                pull_request: repo !== null && input.pull_request,
                pr_title: repo !== null ? title : null,
                setup: repo !== null ? trimmedOrNull(input.setup ?? '') : null,
                check: repo !== null ? trimmedOrNull(input.check ?? '') : null,
                // More hosts a fresh run's container may reach, on top of the model's API, GitHub and package registries.
                allow_hosts: trimmedOrNull(input.allow_hosts ?? ''),
                minutes: AgentSpec.minutes(input.minutes ?? null),
            }).filter(([, v]) => v !== null),
        );

        const graph = WorkflowSteps.clean({
            nodes: [
                { id: 'trigger', kind: 'trigger', x: -200, y: 0, title: 'From the Agents page', description: '', rules: { event: 'manual' } },
                { id: AgentTasks.NODE, kind: 'agent', x: -200, y: 200, title, description: '', rules },
            ],
            edges: [{ id: 'e1', source: 'trigger', port: 'out', target: AgentTasks.NODE }],
        });
        const problems = await WorkflowSteps.problems(graph, workspace);
        if (Object.keys(problems).length > 0) {
            throw new RuntimeException(String(Object.values(problems)[0]));
        }
        if (repo !== null) {
            await this.checkRepository(workspace, machine, repo, branch, Boolean(rules.pull_request));
        }

        return transaction(async () => {
            const workflow = (await workspace.workflows().create({
                name: mbSubstr(`Agent task: ${title}`, 0, 120),
                graph,
                trigger: 'manual',
                run_as: user.id,
                enabled: false,
                internal: true,
            })) as Workflow;

            const task = new AgentTask({
                user_id: user.id,
                workflow_id: workflow.id,
                machine_id: machine.id,
                service: input.service,
                title,
                prompt,
                context: context === null ? null : Object.fromEntries(Object.entries(context).filter(([k]) => ['ref', 'kind', 'label', 'text'].includes(k))),
                agent: input.agent,
                model: rules.model ?? null,
                repo,
                branch,
                pull_request: rules.pull_request,
                agents: Math.max(1, Math.min(AgentTask.MAX_AGENTS, input.agents)),
            });
            task.workspace_id = workspace.id;
            await task.save();

            return task;
        });
    }

    /**
     * What GitHub says about the repository before any agent starts: an empty one, or a branch
     * that isn't there, would only fail on the machine. On a package's machine there's no token of
     * the container's own, so pull requests need ServerOS's GitHub App on the repository.
     */
    private async checkRepository(workspace: Workspace, machine: Machine, repo: string, branch: string, pullRequests: boolean): Promise<void> {
        const at = repo.indexOf('/');
        const [owner, name] = at < 0 ? [repo, ''] : [repo.slice(0, at), repo.slice(at + 1)];
        const branches = await this.github.branchesFor(workspace, owner, name);
        if (Array.isArray(branches) && branches.length === 0) {
            throw new RuntimeException(`${repo} is empty, so agents have nothing to start from. Add a first commit (a README is enough), then send it again.`);
        }
        if (Array.isArray(branches) && !branches.includes(branch)) {
            throw new RuntimeException(`${repo} has no branch called ${branch}.`);
        }
        if (pullRequests && machine.hosted_by !== null && (await this.github.tokenFor(workspace, owner, name)) === null) {
            throw new PullRequestsUnavailable(
                `ServerOS’s GitHub App isn’t on ${repo}, so agents can’t open pull requests there. Install it from Settings › Integrations, or send without them: the agents still hand back what they did and their screenshots.`,
            );
        }
    }

    /**
     * Asks for $count agents on the task. They start now if their machine has room, and wait in
     * line otherwise; "tonight" waits for the small hours on the machine's clock and a quiet
     * machine. A follow-up passes what the person wants changed and the run it follows on from.
     * Agents the hourly limit won't let start yet wait in line rather than being lost.
     */
    async request(
        task: AgentTask,
        user: User,
        count: number,
        notes: string | null = null,
        after: WorkflowRun | null = null,
        when = 'now',
    ): Promise<{ started: WorkflowRun[]; queued: number }> {
        count = Math.max(1, Math.min(AgentTask.MAX_AGENTS, count));
        const machine = (await task.related<Machine>('machine'))!;
        if (machine.hosted_by !== null) {
            const refusal = await this.hosting.refusal(task, count);
            if (refusal !== null) throw new RuntimeException(refusal);
        }
        const waitingForTask = await task.queued().count();
        const waitingInWorkspace = await AgentQueued.query()
            .whereIn('agent_task_id', AgentTask.query().where('workspace_id', task.workspace_id).select('id'))
            .count();
        if (waitingForTask + count > AgentTasks.MAX_WAITING_PER_TASK || waitingInWorkspace + count > AgentTasks.MAX_WAITING_PER_WORKSPACE) {
            throw new RuntimeException('Too many agents are already waiting. Stop some, or wait for them to start.');
        }

        const turn = Str.random(10).toLowerCase();
        notes = !blank(notes) ? mbSubstr(String(notes).trim(), 0, 4000) : null;
        const tonight = when === 'tonight';
        // A package's machine may still be starting: its agents wait in line.
        const room = tonight || !(await this.ready(task)) ? 0 : Math.max(0, AgentTasks.slots(machine) - (await AgentTasks.running(machine)) - (await this.waiting(machine)));

        const started: WorkflowRun[] = [];
        for (let i = 0; i < Math.min(count, room); i++) {
            try {
                started.push(await this.startOne(task, user, turn, notes, after));
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                break; // The hourly limit: the rest wait in line.
            }
        }
        const queued = count - started.length;
        for (let i = 0; i < queued; i++) {
            await task.queued().create({
                user_id: user.id,
                turn,
                notes,
                after_run_id: after?.id ?? null,
                not_before: tonight ? AgentTasks.tonight(machine) : null,
                quiet: tonight,
            });
        }
        await task.touch();

        return { started, queued };
    }

    /** Starts what's waiting, oldest first, wherever there's room and the hour has come. Runs every minute, on one server. */
    async dispatch(): Promise<number> {
        let started = 0;
        const room = new Map<number, number>();
        const due = (await AgentQueued.query()
            .where((q) => q.whereNull('not_before').orWhere('not_before', '<=', now()))
            .with('task.machine', 'task.workflow', 'task.workspace', 'user')
            .orderBy('id')
            .limit(500)
            .get()) as AgentQueued[];
        for (const item of due) {
            const task = (await item.related<AgentTask>('task'))!;
            const machine = (await task.related<Machine>('machine'))!;
            const workspace = (await task.related<Workspace>('workspace'))!;
            const user = (await item.related<User | null>('user')) ?? (await task.related<User | null>('user'));

            // Whoever asked has to still be allowed to, and the plan still cover it.
            if (user === null || !(await workspace.allows(user, WorkspacePermission.ManageMachines)) || !(await AgentTasks.mayRun(task, user))) {
                await item.delete();

                continue;
            }
            if (item.quiet && !(await AgentTasks.quiet(machine))) {
                // Still busy at the end of the night: try again the next night.
                if (item.not_before !== null && item.not_before.addHours(AgentTasks.QUIET_WINDOW_HOURS).isPast()) {
                    await item.update({ not_before: AgentTasks.tonight(machine) });
                }

                continue;
            }
            if ((await this.queue.unavailable(machine)) !== null || !(await this.ready(task))) {
                continue;
            }
            if (machine.hosted_by !== null && (await this.hosting.refusal(task, 1)) !== null) {
                continue;
            }
            if (!room.has(machine.id)) room.set(machine.id, AgentTasks.slots(machine) - (await AgentTasks.running(machine)));
            if (room.get(machine.id)! <= 0) {
                continue;
            }
            const after = item.after_run_id !== null ? ((await task.runs().find(item.after_run_id)) as WorkflowRun | null) : null;
            try {
                const claimed = await transaction(async () => {
                    // Whoever deletes the row starts the agent: a Stop, or a second dispatcher, that
                    // got there first wins.
                    if ((await AgentQueued.query().whereKey(item.id).delete()) !== 1) {
                        return false;
                    }
                    await this.startOne(task, user, item.turn, item.notes, after);

                    return true;
                });
                if (claimed) {
                    room.set(machine.id, room.get(machine.id)! - 1);
                    started++;
                }
            } catch (e) {
                // The hourly limit: it stays in line for a later minute.
                if (!(e instanceof RuntimeException)) report(e);
            }
        }

        return started;
    }

    /**
     * The workspace's own machines with a container that can run an agent: the Coding agent
     * template's, or any managed container whose name says agent. With how many agents fit on
     * each at once, and how many are working there. A package's machines are offered on their own.
     */
    static async machines(workspace: Workspace): Promise<
        { id: number; name: string; online: boolean; slots: number; running: number; containers: { key: string; name: string; agent: boolean }[] }[]
    > {
        const machines = (await workspace.machines().whereNull('hosted_by').orderBy('name').get()) as Machine[];
        const out = [];
        for (const machine of machines) {
            const containers: { key: string; name: string; agent: boolean }[] = [];
            for (const s of servicesOf(machine)) {
                if (!isRow(s) || typeof s.key !== 'string' || !s.key.startsWith('docker:') || (isRow(s.details) ? s.details.managed : null) !== 'true') {
                    continue;
                }
                const name = String(s.name ?? s.key);
                containers.push({ key: s.key, name, agent: /agent/i.test(`${name} ${s.key}`) });
            }
            // usort by agent descending (stable, like PHP 8's sort).
            containers.sort((a, b) => Number(b.agent) - Number(a.agent));

            out.push({
                id: machine.id,
                name: machine.name,
                online: machine.disconnected_at === null && machine.last_seen_at !== null && machine.last_seen_at.gt(now().subSeconds(60)),
                slots: AgentTasks.slots(machine),
                running: await AgentTasks.running(machine),
                containers,
            });
        }

        return out;
    }

    /**
     * Whether the task's agents can start on its machine. A package's machine isn't until it's
     * connected and its container is there; any other machine always is, and an agent there
     * fails with the reason if not.
     */
    async ready(task: AgentTask): Promise<boolean> {
        const machine = (await task.related<Machine>('machine'))!;
        if (machine.hosted_by === null) {
            return true;
        }
        if ((await this.queue.unavailable(machine)) !== null) {
            return false;
        }

        return servicesOf(machine).some((s) => isRow(s) && (s.key ?? null) === task.service);
    }

    /** Moves the task to another machine or container: its agents from now on run there. */
    async moveTo(task: AgentTask, machine: Machine, service: string): Promise<void> {
        if (machine.workspace_id !== task.workspace_id) {
            throw new RuntimeException('That machine belongs to another workspace.');
        }
        await transaction(async () => {
            const workflow = (await task.related<Workflow>('workflow'))!;
            const graph = { ...(workflow.graph as Row) };
            const nodes = Array.isArray(graph.nodes) ? [...(graph.nodes as Row[])] : isRow(graph.nodes) ? Object.values(graph.nodes as Row) : [];
            graph.nodes = nodes.map((node) =>
                isRow(node) && (node.id ?? null) === AgentTasks.NODE ? { ...node, rules: { ...(isRow(node.rules) ? node.rules : {}), machine_id: machine.id, service } } : node,
            );
            await workflow.forceFill({ graph }).save();
            await task.forceFill({ machine_id: machine.id, service }).save();
        });
        task.setRelation('machine', machine);
    }

    /**
     * Whether this person may run agents on the task's machine besides managing machines. Their
     * own machines: Pro and two-factor, since an agent runs code there. A package's machine
     * (ServerOS's) is paid for by agent time and runs nothing of theirs, so neither is needed.
     */
    static async mayRun(task: AgentTask, user: User): Promise<boolean> {
        const machine = (await task.related<Machine>('machine'))!;
        if (machine.hosted_by !== null) return true;
        const workspace = (await task.related<Workspace>('workspace'))!;
        return workspace.hasAutomations() && user.hasEnabledTwoFactorAuthentication();
    }

    /** How many agents fit on the machine at once, from its total memory. */
    static slots(machine: Machine): number {
        const facts = isRow(machine.facts) ? machine.facts : {};
        const bytes = facts.memory_bytes ?? null;
        const numeric = typeof bytes === 'number' || (typeof bytes === 'string' && bytes.trim() !== '' && !Number.isNaN(Number(bytes)));
        if (!numeric || Math.trunc(Number(bytes)) <= 0) {
            return 2;
        }

        return Math.max(1, Math.min(AgentTasks.MAX_SLOTS, Math.floor(Math.trunc(Number(bytes)) / (AgentTasks.GB_PER_AGENT * 1024 ** 3))));
    }

    /** Agents working on the machine right now. */
    static async running(machine: Machine): Promise<number> {
        return WorkflowRun.query()
            .where('state', 'running')
            .whereIn('workflow_id', AgentTask.query().where('machine_id', machine.id).select('workflow_id'))
            .count();
    }

    private async waiting(machine: Machine): Promise<number> {
        return AgentQueued.query()
            .whereNull('not_before')
            .whereIn('agent_task_id', AgentTask.query().where('machine_id', machine.id).select('id'))
            .count();
    }

    /** Quiet: it reported in the last 10 minutes, and its CPU stayed low. */
    static async quiet(machine: Machine): Promise<boolean> {
        const cpu = await MachineSample.query().where('machine_id', machine.id).where('ts', '>=', now().subMinutes(10).getTimestamp()).avg('cpu');

        return cpu !== null && Number(cpu) < AgentTasks.QUIET_CPU;
    }

    /** 1am on the machine's own clock, tonight or tomorrow night once it's past. */
    static tonight(machine: Machine): Carbon {
        const facts = isRow(machine.facts) ? machine.facts : {};
        const zone = knownZone(facts.timezone) ? facts.timezone : 'UTC';
        const today = wallClock(now().getTime(), zone);
        let at = zonedInstant(today.y, today.m, today.d, 1, zone);
        if (at < now().getTime()) {
            const next = new Date(Date.UTC(today.y, today.m - 1, today.d + 1));
            at = zonedInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 1, zone);
        }

        return new Carbon(at);
    }

    private async startOne(task: AgentTask, user: User, turn: string, notes: string | null, after: WorkflowRun | null): Promise<WorkflowRun> {
        let base: string = task.branch;
        let context: Row | null = null;
        if (after !== null) {
            const step = stepOf(after);
            const pr = AgentTasks.prFor(task, after);
            // Build on the earlier agent's branch while its pull request is open; once it's merged
            // or closed, start again from the task's.
            if (pr !== null && step.merged === undefined && step.closed === undefined) {
                base = AgentSpec.pullRequestBranch(after, AgentTasks.NODE);
            }
            context = Object.fromEntries(
                Object.entries({
                    summary: typeof step.summary === 'string' ? mbSubstr(step.summary, 0, 4000) : null,
                    pr,
                    state: after.state,
                }).filter(([, v]) => truthy(v)),
            );
        }

        const by = AuditContext.viewAsSession(user) === null ? user.name : AuditContext.SUPPORT;
        const machine = (await task.related<Machine>('machine'))!;
        const workflow = (await task.related<Workflow>('workflow'))!;
        const data = Object.fromEntries(
            Object.entries({
                task: task.id,
                turn,
                by,
                after: after?.id ?? null,
                base,
                notes,
                previous: context !== null && Object.keys(context).length > 0 ? context : null,
                evidence: task.context === null ? null : { label: task.context.label, text: task.context.text },
            }).filter(([, v]) => v !== null && v !== undefined),
        );
        const run = await this.engine.start(workflow, AgentTasks.TRIGGER, after !== null ? `Follow-up by ${by}` : `Started by ${by}`, data, user, true, machine.hosted_by !== null);
        if (run === null) {
            throw new RuntimeException('This task has started too many agents in the last hour; the rest wait in line.');
        }

        return run;
    }

    /** Stops the task: what's waiting never starts, and each working agent is ended on its machine, with every process it started. */
    async stop(task: AgentTask, user: User): Promise<number> {
        let stopped = await task.queued().delete();
        for (const run of (await task.runs().where('state', 'running').get()) as WorkflowRun[]) {
            await this.engine.cancel(run, user);
            await this.kill(task, run, user);
            stopped++;
        }

        return stopped;
    }

    /** Ends a run's script and everything under it, found by the pid file the script writes. The run id is a number, so it's safe in the command. */
    private async kill(task: AgentTask, run: WorkflowRun, user: User): Promise<void> {
        const machine = (await task.related<Machine>('machine'))!;
        // A run in a container of its own stops with its job: the daemon removes the container.
        const job = (await DaemonJob.query().where('workflow_run_id', run.id).where('workflow_node', AgentTasks.NODE).latest().first()) as DaemonJob | null;
        if (job !== null && job.kind === 'agent_run') {
            if (['queued', 'running'].includes(job.state)) {
                await this.queue.stopWaiting(job);
            }

            return;
        }
        if ((await this.queue.unavailable(machine)) !== null) {
            return;
        }
        const id = Math.trunc(run.id);
        const command =
            'k() { for c in $(cat /proc/$1/task/*/children 2>/dev/null); do k "$c"; done; kill -TERM "$1" 2>/dev/null; }; ' +
            `p=$(cat /tmp/serveros-agent-run-${id}.pid 2>/dev/null) && [ -n "$p" ] && k "$p"; exit 0`;
        try {
            await this.queue.queue(
                machine,
                user,
                'service_exec',
                {
                    type: 'service_exec',
                    service: task.service,
                    command,
                    timeout_secs: 30,
                },
                task.service,
                60,
            );
        } catch (e) {
            // The machine is gone or has no plan: the agent stops at its time limit.
            if (!(e instanceof RuntimeException)) throw e;
        }
    }

    /** Per workspace: what one workspace's GitHub access can read is never served to another. */
    static filesKey(workspaceId: number, pr: string): string {
        return `agent-pr-files:${workspaceId}:` + sha1(pr);
    }

    static pullKey(workspaceId: number, pr: string): string {
        return `agent-pr:${workspaceId}:` + sha1(pr);
    }

    /** What a pull request changed, file by file with GitHub's patches, through the workspace's GitHub App. Kept for a minute. */
    async pullRequestFiles(workspace: Workspace, pr: string): Promise<PullRequestFile[] | null> {
        const parsed = AgentTasks.parsePr(pr);
        if (parsed === null) {
            return null;
        }
        const [owner, repo, number] = parsed;

        const files = await Cache.remember(AgentTasks.filesKey(workspace.id, pr), 60, async () => {
            const response = await (await this.api(workspace, owner, repo)).get(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}/files`, { per_page: 100 });
            const json = response.json() as unknown;
            if (!response.ok() || json === null || typeof json !== 'object') {
                return false;
            }

            return Object.values(json as Row)
                .filter(isRow)
                .map((f) => ({
                    path: String(f.filename ?? ''),
                    status: String(f.status ?? 'modified'),
                    additions: Math.trunc(Number(f.additions ?? 0)) || 0,
                    deletions: Math.trunc(Number(f.deletions ?? 0)) || 0,
                    patch: typeof f.patch === 'string' ? mbSubstr(f.patch, 0, 60_000) : null,
                }));
        });

        return Array.isArray(files) ? (files as PullRequestFile[]) : null;
    }

    /** Where the pull request stands on GitHub. Kept for a minute. */
    async pullRequest(workspace: Workspace, pr: string, fresh = false): Promise<PullRequestState | null> {
        const parsed = AgentTasks.parsePr(pr);
        if (parsed === null) {
            return null;
        }
        const [owner, repo, number] = parsed;
        if (fresh) {
            await Cache.forget(AgentTasks.pullKey(workspace.id, pr));
        }

        // A miss is kept too, as an empty answer, so a repository GitHub won't tell us about isn't
        // asked again on every page load. Anything could be cached under the key (an older entry,
        // a partial one), so it's read as it is and checked field by field below.
        const key = AgentTasks.pullKey(workspace.id, pr);
        let answer = (await Cache.get(key)) as unknown;
        if (answer === null || answer === undefined) {
            const response = await (await this.api(workspace, owner, repo)).get(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`);
            const json = response.ok() ? (response.json() as unknown) : null;
            if (!isRow(json)) {
                answer = [];
            } else {
                const head = isRow(json.head) ? json.head : {};
                const headRepo = isRow(head.repo) ? head.repo : {};
                answer = {
                    state: json.merged ? 'merged' : String(json.state ?? 'open'),
                    merged: Boolean(json.merged ?? false),
                    mergeSha: typeof json.merge_commit_sha === 'string' && json.merged ? json.merge_commit_sha : null,
                    headSha: typeof head.sha === 'string' ? head.sha : null,
                    headRef: typeof head.ref === 'string' ? head.ref : null,
                    headRepo: typeof headRepo.full_name === 'string' ? headRepo.full_name : null,
                };
            }
            await Cache.put(key, answer as never, 60);
        }

        if (!isRow(answer) || Object.keys(answer).length === 0) {
            return null;
        }

        // Whatever's cached (an older entry, a partial one) comes back whole.
        return {
            state: typeof answer.state === 'string' ? answer.state : 'open',
            merged: Boolean(answer.merged ?? false),
            mergeSha: typeof answer.mergeSha === 'string' ? answer.mergeSha : null,
            headSha: typeof answer.headSha === 'string' ? answer.headSha : null,
            headRef: typeof answer.headRef === 'string' ? answer.headRef : null,
            headRepo: typeof answer.headRepo === 'string' ? answer.headRepo : null,
        };
    }

    /** Merges the agent's pull request on GitHub, as a squash. */
    async merge(task: AgentTask, run: WorkflowRun, user: User): Promise<string> {
        const [pr] = await this.verified(task, run);
        if (stepOf(run).merged !== undefined) {
            throw new RuntimeException('It’s already merged.');
        }
        const parsed = AgentTasks.parsePr(pr);
        if (parsed === null) throw new RuntimeException('That isn’t a GitHub pull request.');
        const [owner, repo, number] = parsed;
        const workspace = (await task.related<Workspace>('workspace'))!;
        const response = await (await this.api(workspace, owner, repo, true)).put(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}/merge`, {
            merge_method: 'squash',
            commit_title: mbSubstr(task.title, 0, 200) + ` (#${number})`,
        });
        if (!response.ok() || typeof response.json('sha') !== 'string') {
            throw new RuntimeException(String(response.json('message') ?? 'GitHub didn’t merge it.'));
        }
        const sha = String(response.json('sha'));
        await this.remember(run, { merged: { sha, at: now().getTimestamp(), by: user.name } });
        await Cache.forget(AgentTasks.pullKey(task.workspace_id, pr));
        // The same message's agents that haven't started yet aren't needed now.
        const turn = dataOf(run).turn ?? null;
        if (typeof turn === 'string') {
            await task.queued().where('turn', turn).delete();
        }
        await this.closeSiblings(task, run);

        return sha;
    }

    /**
     * The run's pull request, checked with GitHub to be the one ServerOS opened for it: from this
     * agent's own branch, in the task's repository, not a fork's. What the machine printed is
     * never enough on its own.
     */
    private async verified(task: AgentTask, run: WorkflowRun): Promise<[string, PullRequestState]> {
        const pr = AgentTasks.prFor(task, run);
        if (pr === null) throw new RuntimeException('This agent didn’t open a pull request in ' + (task.repo ?? '') + '.');
        const workspace = (await task.related<Workspace>('workspace'))!;
        const github = await this.pullRequest(workspace, pr, true);
        if (github === null) throw new RuntimeException('GitHub didn’t answer about the pull request. Try again.');
        if (github.headRef !== AgentSpec.pullRequestBranch(run, AgentTasks.NODE) || String(github.headRepo ?? '').toLowerCase() !== String(task.repo ?? '').toLowerCase()) {
            throw new RuntimeException('That pull request isn’t the one ServerOS opened for this agent, so it won’t act on it.');
        }

        return [pr, github];
    }

    /** Agents that tried the same message side by side were alternatives: once one is merged, the others' pull requests are closed, with a note. */
    private async closeSiblings(task: AgentTask, merged: WorkflowRun): Promise<void> {
        const turn = dataOf(merged).turn ?? null;
        if (typeof turn !== 'string') {
            return;
        }
        const mergedPr = AgentTasks.prFor(task, merged);
        const workspace = (await task.related<Workspace>('workspace'))!;
        for (const run of (await task.runs().whereKeyNot(merged.id).get()) as WorkflowRun[]) {
            const pr = AgentTasks.prFor(task, run);
            if (pr === null || (dataOf(run).turn ?? null) !== turn || stepOf(run).merged !== undefined) {
                continue;
            }
            const parsed = AgentTasks.parsePr(pr);
            if (parsed === null) {
                continue;
            }
            const [owner, repo, number] = parsed;
            try {
                // Only the pull request ServerOS opened for that agent, never one it printed.
                const github = await this.pullRequest(workspace, pr, true);
                if (
                    github === null ||
                    github.headRef !== AgentSpec.pullRequestBranch(run, AgentTasks.NODE) ||
                    github.headRepo === null ||
                    github.headRepo.toLowerCase() !== String(task.repo ?? '').toLowerCase()
                ) {
                    continue;
                }
                const api = async () => this.api(workspace, owner, repo, true);
                await (await api()).post(`https://api.github.com/repos/${owner}/${repo}/issues/${number}/comments`, {
                    body: 'Closed by ServerOS: another agent’s pull request for the same task was merged' + (mergedPr !== null ? ` (${mergedPr})` : '') + '.',
                });
                const closed = await (await api()).patch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, { state: 'closed' });
                if (closed.ok()) {
                    await this.remember(run, { closed: { at: now().getTimestamp(), because: merged.id } });
                    await Cache.forget(AgentTasks.pullKey(task.workspace_id, pr));
                }
            } catch (e) {
                // A pull request left open is the person's to close.
                if (!(e instanceof RuntimeException)) throw e;
            }
        }
    }

    /** Deploys the merged change wherever this repository was last deployed from, at the merge commit. */
    async deploy(task: AgentTask, run: WorkflowRun, user: User): Promise<DaemonJob> {
        const [, github] = await this.verified(task, run);
        // Only a change merged into the task's own branch is what runs there.
        if ((dataOf(run).base ?? task.branch) !== task.branch) {
            throw new RuntimeException(`This change was merged into another agent’s branch, not ${task.branch}. Merge that one to deploy it.`);
        }
        const mergedStep = stepOf(run).merged;
        const merged = (isRow(mergedStep) ? mergedStep.sha : undefined) ?? github.mergeSha;
        if (typeof merged !== 'string') {
            throw new RuntimeException('Merge the pull request first.');
        }
        if (stepOf(run).deployJob !== undefined && stepOf(run).deployJob !== null) {
            throw new RuntimeException('It’s already been deployed from here.');
        }
        const last = await this.lastDeployOf(task);
        if (last === null) {
            throw new RuntimeException(`Nothing on your machines is deployed from ${task.repo} yet.`);
        }
        const machine = (await last.related<Machine>('machine'))!;
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) {
            throw new RuntimeException(reason);
        }
        // Checked again under the run's lock, so two clicks at once deploy it once. The job is
        // sent once that's committed.
        const job = await DaemonJobQueue.afterCommit(() =>
            transaction(async () => {
                const locked = (await WorkflowRun.query().lockForUpdate().findOrFail(run.id)) as WorkflowRun;
                run.setRawAttributes(locked.getAttributes(), true);
                if (stepOf(run).deployJob !== undefined && stepOf(run).deployJob !== null) {
                    throw new RuntimeException('It’s already been deployed from here.');
                }
                const queued = await this.queue.deploy(machine, user, { ...((last.command as Row).job as Row), commit: merged });
                await this.remember(run, { deployJob: queued.id });

                return queued;
            }),
        );
        if (job.state === 'refused') {
            // The machine didn't take it: it can be deployed again.
            await this.remember(run, { deployJob: null });
            throw new RuntimeException(isRow(job.error) && typeof job.error.message === 'string' ? job.error.message : 'The machine didn’t take the deploy.');
        }

        return job;
    }

    /** Opens the pull request's preview in the project that has previews on for this repository, if GitHub's webhook hasn't already. */
    async startPreview(task: AgentTask, run: WorkflowRun): Promise<ProjectEnvironment> {
        const [pr, github] = await this.verified(task, run);
        const project = await this.previewProject(task);
        if (project === null) throw new RuntimeException(`Turn on previews for ${task.repo} in a project first.`);
        const head = github.headSha;
        if (typeof head !== 'string') {
            throw new RuntimeException('GitHub didn’t say what the pull request’s latest commit is.');
        }
        const number = Math.trunc(Number(AgentTasks.parsePr(pr)?.[2] ?? 0));
        const app = await Previews.composeApp(project);
        if (app !== null) {
            throw new RuntimeException(Previews.composeReason(app));
        }

        const opened = await this.previews.opened(project, number, head);
        if (opened === null) throw new RuntimeException('The project couldn’t open another preview. Close one, or raise its limit.');

        return opened;
    }

    private async remember(run: WorkflowRun, values: Row): Promise<void> {
        await transaction(async () => {
            const locked = (await WorkflowRun.query().lockForUpdate().findOrFail(run.id)) as WorkflowRun;
            const steps = { ...(locked.steps ?? {}) } as Record<string, Row>;
            steps[AgentTasks.NODE] = { ...(isRow(steps[AgentTasks.NODE]) ? steps[AgentTasks.NODE] : {}), ...values };
            locked.steps = steps as WorkflowRun['steps'];
            await locked.save();
            run.setRawAttributes(locked.getAttributes(), true);
        });
    }

    private async lastDeployOf(task: AgentTask): Promise<DaemonJob | null> {
        if (task.repo === null) {
            return null;
        }
        const workspace = (await task.related<Workspace>('workspace'))!;
        const jobs = (await DaemonJob.query()
            .whereIn('machine_id', workspace.machines().select('id'))
            // A deploy only: a workflow's release job carries a token of its own.
            .where('kind', 'deploy')
            .where('state', 'succeeded')
            .with('machine')
            .latest()
            .limit(100)
            .get()) as DaemonJob[];

        return (
            jobs.find((job) => {
                const spec = isRow(job.command) && isRow(job.command.job) ? job.command.job : {};
                const repo = typeof spec.repo === 'string' ? ReleaseSpec.github(spec.repo) : null;

                return repo !== null && `${repo[0]}/${repo[1]}`.toLowerCase() === String(task.repo).toLowerCase();
            }) ?? null
        );
    }

    private async previewProject(task: AgentTask): Promise<Project | null> {
        if (task.repo === null) {
            return null;
        }
        const workspace = (await task.related<Workspace>('workspace'))!;
        const projects = (await workspace.projects().whereNotNull('previews').get()) as Project[];

        return projects.find((p) => Previews.settings(p).enabled && Previews.settings(p).repo.toLowerCase() === String(task.repo).toLowerCase()) ?? null;
    }

    private async api(workspace: Workspace, owner: string, repo: string, write = false): Promise<PendingRequest> {
        const token = write ? await this.github.writeTokenFor(workspace, owner, repo) : await this.github.tokenFor(workspace, owner, repo);
        if (write && token === null) {
            throw new RuntimeException(`ServerOS’s GitHub App can’t reach ${owner}/${repo}. Connect it in Settings › GitHub.`);
        }

        let http = Http.timeout(5).connectTimeout(3).acceptJson().withHeaders({ 'User-Agent': 'ServerOS', 'X-GitHub-Api-Version': '2022-11-28' });
        if (token !== null) http = http.withToken(token);

        return http;
    }

    static parsePr(pr: string): [string, string, string] | null {
        const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/pull\/(\d{1,9})$/.exec(pr);
        if (m === null || ['.', '..'].includes(m[1]) || ['.', '..'].includes(m[2])) {
            return null;
        }

        return [m[1], m[2], m[3]];
    }

    /**
     * The run's pull request, when it's in the task's own repository. A run's PR comes from the
     * machine's output, so one that points anywhere else is ignored: nothing an agent prints can
     * get another repository's pull request merged, deployed or read with the workspace's GitHub
     * access.
     */
    static prFor(task: AgentTask, run: WorkflowRun): string | null {
        const pr = stepOf(run).pr ?? null;
        const parsed = typeof pr === 'string' ? AgentTasks.parsePr(pr) : null;
        if (parsed === null || task.repo === null || `${parsed[0]}/${parsed[1]}`.toLowerCase() !== task.repo.toLowerCase()) {
            return null;
        }

        return pr as string;
    }

    /** What the Agents table shows for each task. */
    async rows(tasks: AgentTask[]): Promise<Row[]> {
        const runs = new Map<number, WorkflowRun[]>();
        const queued = new Map<number, number>();
        if (tasks.length > 0) {
            const found = (await WorkflowRun.query()
                .whereIn(
                    'workflow_id',
                    tasks.map((t) => t.workflow_id),
                )
                .orderBy('id')
                .select('id', 'workflow_id', 'state', 'steps', 'started_at', 'finished_at')
                .get()) as WorkflowRun[];
            for (const run of found) runs.set(run.workflow_id, [...(runs.get(run.workflow_id) ?? []), run]);
            const waiting = (await AgentQueued.query()
                .whereIn(
                    'agent_task_id',
                    tasks.map((t) => t.id),
                )
                .get()) as AgentQueued[];
            for (const item of waiting) queued.set(item.agent_task_id, (queued.get(item.agent_task_id) ?? 0) + 1);
        }

        const out: Row[] = [];
        for (const task of tasks) {
            const agents = (runs.get(task.workflow_id) ?? []).map((run) => AgentTasks.brief(run, AgentTasks.prFor(task, run)));
            const waiting = queued.get(task.id) ?? 0;
            out.push({
                ...(await AgentTasks.header(task)),
                status: AgentTasks.status(agents, waiting),
                agents,
                waiting,
            });
        }

        return out;
    }

    async detail(task: AgentTask, remote = true, full = true): Promise<Row> {
        const runs = (await task.runs().orderBy('id').get()) as WorkflowRun[];
        const jobs = new Map<number, DaemonJob>();
        if (runs.length > 0) {
            for (const job of (await DaemonJob.query()
                .whereIn(
                    'workflow_run_id',
                    runs.map((r) => r.id),
                )
                .where('workflow_node', AgentTasks.NODE)
                .get()) as DaemonJob[]) {
                jobs.set(job.workflow_run_id!, job);
            }
        }
        const deployIds = runs.map((r) => stepOf(r).deployJob ?? null).filter((id) => truthy(id)) as string[];
        const deploys = new Map<string, DaemonJob>();
        if (deployIds.length > 0) {
            for (const job of (await DaemonJob.query().whereIn('id', deployIds).with('machine').get()) as DaemonJob[]) deploys.set(String(job.id), job);
        }
        const project = await this.previewProject(task);
        // Only worth the lookup once there's a pull request to deploy. Kept a minute: it reads
        // (and decrypts) recent deploys, and the page polls.
        const anyPr = runs.some((r) => AgentTasks.prFor(task, r) !== null);
        let canDeploy: Row | null = !anyPr
            ? null
            : ((await Cache.remember(`agent-can-deploy:${task.id}`, 60, async () => {
                  const last = await this.lastDeployOf(task);
                  if (last === null) return [];
                  const machine = (await last.related<Machine>('machine'))!;

                  return { service: last.service, machine: machine.name };
              })) as Row | unknown[]) as Row | null;
        if (Array.isArray(canDeploy) && canDeploy.length === 0) canDeploy = null;

        const workspace = (await task.related<Workspace>('workspace'))!;
        const agents: Row[] = [];
        for (const run of runs) {
            const job = jobs.get(run.id) ?? null;
            const outcome = job !== null ? AgentSpec.outcome(job) : null;
            let pr = AgentTasks.prFor(task, run);
            const step = stepOf(run);
            const data = dataOf(run);
            const merged = step.merged ?? null;
            const deployJob = step.deployJob !== undefined && step.deployJob !== null ? (deploys.get(String(step.deployJob)) ?? null) : null;
            let github = pr !== null && remote ? await this.pullRequest(workspace, pr) : null;
            // GitHub says the PR comes from some other branch: not one ServerOS opened.
            if (github !== null && github.headRef !== null && github.headRef !== AgentSpec.pullRequestBranch(run, AgentTasks.NODE)) {
                pr = null;
                github = null;
            }
            const feed = job === null || !full ? { steps: [], plan: null } : await this.feed(run, job);
            const brief = AgentTasks.brief(run, pr);
            const deployMachine = deployJob !== null ? await deployJob.related<Machine>('machine') : null;

            agents.push({
                ...brief,
                // Failures can quote the machine's errors.
                message: full || run.state !== 'failed' ? brief.message : null,
                // The agent's answer can quote what it read on the machine.
                summary: full ? String(step.summary ?? outcome?.summary ?? '') : '',
                model: step.model ?? outcome?.model ?? null,
                stat: outcome?.stat ?? null,
                // A fresh container that reached only the hosts it was allowed, or the Coding agent's shared one.
                isolation: step.isolation ?? (job === null ? null : job.kind === 'agent_run' ? 'container' : 'shared'),
                blocked: Object.values((step.blocked ?? outcome?.blocked ?? []) as Record<string, unknown> | unknown[]),
                error: full ? (outcome?.error ?? null) : null,
                notes: data.notes ?? null,
                followsOn: data.previous !== undefined && data.previous !== null,
                after: typeof data.after === 'number' && Number.isInteger(data.after) ? data.after : null,
                turn: String(data.turn ?? `run-${run.id}`),
                by: typeof data.by === 'string' ? data.by : null,
                base: String(data.base ?? ''),
                prBranch: pr !== null ? AgentSpec.pullRequestBranch(run, AgentTasks.NODE) : null,
                prState: pr === null ? null : AgentTasks.prState(run) === 'open' ? (github?.state ?? 'open') : AgentTasks.prState(run),
                merged: isRow(merged)
                    ? {
                          sha: String(merged.sha ?? '').substring(0, 7),
                          by: merged.by ?? null,
                          at: merged.at !== undefined && merged.at !== null ? Carbon.createFromTimestamp(Math.trunc(Number(merged.at))).toIso8601String() : null,
                      }
                    : null,
                deploy:
                    deployJob === null
                        ? null
                        : {
                              id: deployJob.id,
                              state: deployJob.state,
                              service: deployJob.service,
                              machine: { id: deployJob.machine_id, name: deployMachine?.name ?? null },
                          },
                canDeploy,
                preview: pr !== null ? await AgentTasks.preview(project, Math.trunc(Number(AgentTasks.parsePr(pr)?.[2] ?? 0))) : null,
                // What it looks like, when the agent took screenshots.
                shots: full ? (Array.isArray(step.shots) ? step.shots : isRow(step.shots) ? Object.values(step.shots) : []).filter(isRow) : [],
                machineJob: job?.id ?? null,
                cost: job === null ? null : AgentTasks.cost(job),
                // What ran on the machine can hold secrets: like a workflow's command output, it's
                // for people who manage machines.
                log: job === null || !full ? [] : AgentTasks.log(job),
                ...feed,
            });
        }

        const waiting = ((await task.queued().get()) as AgentQueued[]).map((q) => ({
            turn: q.turn,
            notes: q.notes,
            after: q.after_run_id,
            tonight: q.quiet,
            at: q.not_before?.toIso8601String() ?? null,
        }));
        const machine = (await task.related<Machine>('machine'))!;

        return {
            ...(await AgentTasks.header(task)),
            prompt: task.prompt,
            context: task.context === null ? null : { kind: task.context.kind, label: task.context.label, text: full ? task.context.text : '' },
            service: task.service,
            status: AgentTasks.status(agents as { state: string; prState?: string | null }[], waiting.length),
            agents,
            waiting,
            capacity: { slots: AgentTasks.slots(machine), running: await AgentTasks.running(machine) },
            isolates: DaemonJobQueue.canRunIsolatedAgents(machine),
        };
    }

    private static async preview(project: Project | null, number: number): Promise<{ state: string; url: string | null; project: { id: number; name: string } | null }> {
        if (project === null || number < 1) {
            return { state: 'off', url: null, project: null };
        }
        const settings = Previews.settings(project);
        const environment = (await project.environments().where('pull_request', number).first()) as ProjectEnvironment | null;
        const app = await (await project.production()).nodes().where('kind', 'app').value<string>('name');
        const url = settings.domain !== null && typeof app === 'string' ? 'https://' + Previews.address(app, number, settings.domain) : null;

        return {
            state: environment === null ? 'none' : environment.removing_at !== null ? 'closing' : 'live',
            url: environment === null ? null : url,
            project: { id: project.id, name: project.name },
        };
    }

    private static async header(task: AgentTask): Promise<Row> {
        const machine = (await task.related<Machine>('machine'))!;
        const user = await task.related<User | null>('user');

        return {
            id: task.id,
            title: task.title,
            agent: task.agent,
            agentName: AgentSpec.AGENTS[task.agent] ?? task.agent,
            model: task.model,
            repo: task.repo,
            branch: task.branch,
            pullRequest: task.pull_request,
            context: task.context === null ? null : { kind: task.context.kind, label: task.context.label },
            machine: { id: task.machine_id, name: machine.name },
            user: user?.name ?? null,
            createdAt: task.created_at?.toIso8601String() ?? null,
            updatedAt: task.updated_at?.toIso8601String() ?? null,
        };
    }

    /** open, merged or closed, from what ServerOS did with the run's pull request. */
    private static prState(run: WorkflowRun): string {
        const step = stepOf(run);
        if (step.merged !== undefined && step.merged !== null) return 'merged';
        if (step.closed !== undefined && step.closed !== null) return 'closed';
        return 'open';
    }

    private static brief(
        run: WorkflowRun,
        pr: string | null,
    ): { run: number; state: string; phase: string | null; message: string | null; pr: string | null; prState: string | null; startedAt: string; seconds: number } {
        const step = stepOf(run);

        return {
            run: run.id,
            state: run.state,
            phase: typeof step.phase === 'string' ? step.phase : null,
            message: typeof step.message === 'string' ? step.message : null,
            pr,
            prState: pr === null ? null : AgentTasks.prState(run),
            startedAt: run.started_at.toIso8601String(),
            seconds: Math.trunc(run.started_at.diffInSeconds(run.finished_at ?? now())),
        };
    }

    /**
     * running: an agent is still working. queued: they're all waiting for room or for tonight.
     * review: a pull request is open. merged: one was merged and none is left open. done: they
     * finished without one. failed: every agent failed.
     */
    private static status(agents: { state: string; prState?: string | null }[], waiting = 0): string {
        const states = agents.map((a) => a.state);
        const prs = agents.map((a) => a.prState ?? null).filter((s) => truthy(s));

        if (states.includes('running')) return 'running';
        if (waiting > 0) return 'queued';
        if (agents.length === 0) return 'new';
        if (prs.includes('open')) return 'review';
        if (prs.includes('merged')) return 'merged';
        if (states.every((s) => s === 'failed' || s === 'cancelled')) return states.includes('failed') ? 'failed' : 'stopped';
        return 'done';
    }

    /** The machine's output, without ServerOS's own markers or the change it hands back. */
    private static log(job: DaemonJob): string[] {
        const lines: string[] = [];
        for (const raw of (Array.isArray(job.log) ? job.log : []).filter((l): l is string => typeof l === 'string')) {
            const line = raw.replace(/[ \t\n\r\0\x0B]+$/, '');
            if (line.startsWith(AgentSpec.SUMMARY)) {
                break;
            }
            if (line.startsWith('::serveros-')) {
                continue;
            }
            lines.push(mbSubstr(line, 0, 2000));
        }

        return lines.slice(-400);
    }

    /** The step feed, kept on the run as it grows: the machine's log only keeps its last 500 lines, so early steps would otherwise fall off. */
    private async feed(run: WorkflowRun, job: DaemonJob): Promise<{ steps: FeedStep[]; plan: PlanItem[] | null }> {
        const fresh = AgentTasks.steps(job);
        const step = stepOf(run);
        const stored = step.feed ?? null;
        const storedList = Array.isArray(stored) ? (stored as FeedStep[]) : isRow(stored) ? (Object.values(stored) as FeedStep[]) : null;
        const steps = storedList !== null ? AgentTasks.joinFeed(storedList, fresh.steps) : fresh.steps;
        const kept = step.plan ?? null;
        const keptList = Array.isArray(kept) ? kept : isRow(kept) ? Object.values(kept) : null;
        const plan =
            fresh.plan ??
            (keptList !== null
                ? keptList.filter(isRow).map((t) => ({
                      t: String(t.t ?? ''),
                      s: String(t.s ?? 'pending'),
                  }))
                : null);
        if (JSON.stringify(steps) !== JSON.stringify(stored) || JSON.stringify(plan) !== JSON.stringify(kept)) {
            // Only a copy of the machine's log, kept so early steps don't fall off: a page that
            // can't save it now still shows it, and the next look saves it.
            try {
                await this.remember(run, { feed: steps, plan });
            } catch (e) {
                report(e);
            }
        }

        return { steps, plan };
    }

    /** What was kept, then what's new: the fresh read starts somewhere inside what was kept, so it's joined where they overlap. */
    private static joinFeed(kept: FeedStep[], fresh: FeedStep[]): FeedStep[] {
        if (kept.length === 0 || fresh.length === 0) {
            return kept.length === 0 ? fresh : kept;
        }
        const same = (a: FeedStep[], b: FeedStep[]) => JSON.stringify(a) === JSON.stringify(b);
        for (let at = 0; at < kept.length; at++) {
            const tail = kept.slice(at);
            if (same(tail, fresh.slice(0, tail.length))) {
                return [...kept.slice(0, at), ...fresh].slice(-400);
            }
        }

        return [...kept, ...fresh].slice(-400);
    }

    /** What the agent's model calls cost, in dollars, when the agent says. */
    private static cost(job: DaemonJob): number | null {
        let cost: number | null = null;
        for (const line of (Array.isArray(job.log) ? job.log : []).filter((l): l is string => typeof l === 'string')) {
            if (!line.startsWith(AgentSpec.COST)) continue;
            const value = line.slice(AgentSpec.COST.length).trim();
            if (value !== '' && !Number.isNaN(Number(value)) && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value)) {
                cost = Math.max(0.0, Math.min(10_000.0, Number(value)));
            }
        }

        return cost;
    }

    /** What the agent did, step by step, as the machine reported it: files it read and edited, commands it ran, and its latest plan. */
    private static steps(job: DaemonJob): { steps: FeedStep[]; plan: PlanItem[] | null } {
        const steps: FeedStep[] = [];
        let plan: PlanItem[] | null = null;
        for (const line of (Array.isArray(job.log) ? job.log : []).filter((l): l is string => typeof l === 'string')) {
            if (!line.startsWith(AgentSpec.STEP)) {
                continue;
            }
            let step: unknown;
            try {
                step = JSON.parse(line.slice(AgentSpec.STEP.length).trim());
            } catch {
                continue;
            }
            if (!isRow(step) || typeof step.k !== 'string') {
                continue;
            }
            if (step.k === 'plan') {
                const todos = Array.isArray(step.todos) ? step.todos : isRow(step.todos) ? Object.values(step.todos) : [];
                plan = todos.filter(isRow).map((t) => ({
                    t: mbSubstr(String(t.t ?? ''), 0, 200),
                    s: ['pending', 'in_progress', 'completed'].includes(t.s as string) ? (t.s as string) : 'pending',
                }));

                continue;
            }
            steps.push({
                k: mbSubstr(step.k, 0, 16),
                t: mbSubstr(String(step.t ?? ''), 0, 300),
                d: typeof step.d === 'string' ? mbSubstr(step.d, 0, 160) : null,
            });
        }

        return { steps: steps.slice(-300), plan };
    }

    private static titleFrom(prompt: string): string {
        const first = (prompt.split('\n').find((part) => part !== '') ?? '').trim();

        return Str.limit(first !== '' ? first : 'Agent task', 80, '…');
    }
}

