/**
 * App\Support\Workflows\WorkflowEngine (app/Support/Workflows/WorkflowEngine.php): runs a
 * workflow's graph. start() makes a run and advance() walks its frontier, one step at a
 * time, inside a lock on the run; steps that wait on a machine finish through jobFinished(),
 * timers and checks through tick(), and n8n or an agent's pull request through finishStep()
 * and agentPullRequest().
 */
import { sql } from 'kysely';
import { transaction } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { ConnectionException, CURLOPT_RESOLVE, Http, RequestException, type Response } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Log, report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { WorkflowMessage } from '@/server/notifications/WorkflowMessage';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { CodedRuntimeException, isArr, mbSubstr, toInt, toStr, ucfirst } from '@/server/support/Ai/php';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';
import { type HostResolver, hostResolver } from '@/server/support/Monitors/HostResolver';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { Environments } from '@/server/support/Projects/Environments';
import { ProjectData } from '@/server/support/Projects/ProjectData';
import { phpJsonEncode } from '@/server/casts/WorkflowGraph';
import { dataGet } from '@/server/httpClient/php';
import { AgentRuns } from './AgentRuns';
import { AgentShots } from './AgentShots';
import { AgentSpec } from './AgentSpec';
import { ReleaseSpec } from './ReleaseSpec';
import { WorkflowSteps } from './WorkflowSteps';
import { WorkflowText } from './WorkflowText';

/** What a step comes to (PHP's StepResult shape). */
export type StepResult = Record<string, unknown> & { state: string; message?: string };
type Node = Record<string, unknown> & { id: string; kind: string; title?: string; rules?: unknown };
type Rules = Record<string, unknown>;
type Step = Record<string, unknown>;

const FINISHED_JOB = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

function rulesOf(node: Node): Rules {
    return (isArr(node.rules) ? node.rules : {}) as Rules;
}

function stepsOf(run: WorkflowRun): Record<string, Step> {
    const steps = run.steps as unknown;
    if (!isArr(steps) || Array.isArray(steps)) return {};
    return { ...(steps as Record<string, Step>) };
}

function triggerOf(run: WorkflowRun): Record<string, unknown> {
    return (isArr(run.trigger) ? run.trigger : {}) as Record<string, unknown>;
}

function triggerData(run: WorkflowRun): Record<string, unknown> {
    const data = triggerOf(run).data;
    return (isArr(data) ? data : {}) as Record<string, unknown>;
}

/** parse_url() for an absolute http(s) URL: scheme, host (without brackets) and port. */
function parseUrl(url: string): { scheme: string; host: string; port: number | null } | null {
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d+))?/.exec(url);
    if (m === null || m[2] === '') return null;
    return { scheme: m[1], host: m[2], port: m[3] === undefined ? null : Number(m[3]) };
}

export class WorkflowEngine {
    static readonly KEY = 'App\\Support\\Workflows\\WorkflowEngine';
    static readonly MAX_STEPS = 50;
    static readonly JOB_TIMEOUT_MINUTES = 45;
    static readonly LOG_LIMIT = 400;
    static readonly COPY_TIMEOUT_MINUTES = 70;
    static readonly PROMOTE_TIMEOUT_MINUTES = 90;
    /** Steps an agent's run snapshots the service's data before. */
    static readonly SNAPSHOT_BEFORE = ['stop', 'command', 'release'];
    static readonly SNAPSHOT_TIMEOUT_MINUTES = 120;

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly monitors: MonitorRunner = MonitorRunner.make(),
        private readonly alerts: MonitorAlerts = MonitorAlerts.make(),
        private readonly backups: BackupRunner = new BackupRunner(),
        private readonly resolver: HostResolver = hostResolver(),
        private readonly data: ProjectData = ProjectData.make(),
        private readonly environments: Environments = Environments.make(),
    ) {}

    /** app(WorkflowEngine::class). */
    static make(): WorkflowEngine {
        return app.make<WorkflowEngine>(WorkflowEngine.KEY, () => new WorkflowEngine());
    }

    /**
     * @param paid the run is paid for some other way (an agent on a package's machine), so it needs no plan
     * @param agent the AI agent that asked for it (AgentRuns); a pending approval holds the run until a person decides
     */
    async start(
        workflow: Workflow,
        kind: string,
        summary: string,
        data: Record<string, unknown> = {},
        user: User | null = null,
        limited = true,
        paid = false,
        agent: Record<string, unknown> | null = null,
    ): Promise<WorkflowRun | null> {
        const workspace = await workflow.related<Workspace>('workspace');
        if (!paid && !(await workspace.hasAutomations())) {
            return null;
        }
        if (limited && (await workflow.runs().where('started_at', '>=', now().subHour()).count()) >= (workflow.constructor as typeof Workflow).RUNS_PER_HOUR) {
            Log.info('Workflow run skipped: hourly limit', { workflow: workflow.id });

            return null;
        }

        const trigger = workflow.triggerNode();
        const approval = agent !== null && isArr(agent.approval) ? (agent.approval as Record<string, unknown>) : null;
        const waiting = approval?.state === 'pending';
        const run = await workflow.runs().create({
            user_id: user?.id ?? null,
            impersonation_session_id: AuditContext.viewAsSession(user),
            state: waiting ? AgentRuns.STATE : 'running',
            agent,
            // Started through a connection that can't run commands, it deploys nothing that controls a machine.
            host_control: workflow.host_control && HostControl.allowed(),
            trigger: { kind, summary: mbSubstr(summary, 0, 200), data },
            graph: workflow.graph,
            steps: [],
            frontier: trigger !== null ? [trigger.id] : [],
            logs: [],
            started_at: now(),
        });
        await workflow.forceFill({ last_run_at: now() }).saveQuietly();

        const who = AgentRuns.meta(AgentRuns.of(run));
        if (waiting) {
            this.log(run, null, 'info', `${typeof agent?.name === 'string' ? agent.name : 'An agent'} asked to run it. It waits for someone to approve it.`);
            await run.save();
            await Activity.record(workspace, 'workflow.ask', workflow.name, null, user, { run: run.id, ...who });

            return run.refresh();
        }

        this.log(run, null, 'info', `Run #${run.id} started: ${summary}`);
        await Activity.record(workspace, 'workflow.run', workflow.name, null, user, { run: run.id, trigger: kind, ...who });

        await this.advance(run);

        return run.refresh();
    }

    async advance(run: WorkflowRun): Promise<void> {
        await transaction(async () => {
            const locked = await WorkflowRun.query().lockForUpdate().findOrFail(run.id);
            run.setRawAttributes(locked.getAttributes(), true);
            if (run.finished()) return;

            let taken = 0;
            let id: string | null;
            while ((id = this.shift(run)) !== null && taken < WorkflowEngine.MAX_STEPS) {
                const steps = stepsOf(run);
                if (steps[id]?.state !== undefined && steps[id].state !== 'pending') continue;
                const node = this.node(run, id);
                if (node === null) continue;
                taken++;

                steps[id] = { state: 'running', startedAt: now().getTimestamp(), ...(steps[id] ?? {}) };
                steps[id].state = 'running';
                run.steps = steps as WorkflowRun['steps'];

                let result: StepResult;
                try {
                    result = (await this.snapshotFirst(run, node)) ?? (await this.execute(run, node));
                } catch (e) {
                    report(e);
                    result = { state: 'failed', message: WorkflowEngine.failure(e) };
                }
                await this.settle(run, node, result);
            }

            if (Object.keys(stepsOf(run)).length >= WorkflowEngine.MAX_STEPS && (run.frontier ?? []).length > 0) {
                this.log(run, null, 'warning', 'Stopped after ' + WorkflowEngine.MAX_STEPS + ' steps.');
                run.frontier = [];
            }

            await this.finishIfDone(run);
            await run.save();
        });

        await this.afterFinish(run);
    }

    /** What waits on a run: a fix whose step started it. */
    private async afterFinish(run: WorkflowRun): Promise<void> {
        const agent = run.agent as unknown;
        if (run.finished() && isArr(agent) && (agent as Record<string, unknown>).fix !== undefined && (agent as Record<string, unknown>).fix !== null) {
            // Loaded here: the fix runner starts workflows through this engine.
            const { FixRunner } = await import('@/server/support/Fixes/FixRunner');
            await FixRunner.make().workflowFinished(run);
        }
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        const run = job.workflow_run_id ? await WorkflowRun.query().find(job.workflow_run_id) : null;
        if (run === null || run.finished() || job.workflow_node === null || job.workflow_node === undefined) return;
        const nodeId = job.workflow_node;

        await transaction(async () => {
            const locked = await WorkflowRun.query().lockForUpdate().findOrFail(run.id);
            run.setRawAttributes(locked.getAttributes(), true);
            const step = stepsOf(run)[nodeId] ?? null;
            const node = this.node(run, nodeId);
            if (step === null || step.state !== 'running' || node === null) return;

            const ids = Array.isArray(step.jobs) ? (step.jobs as string[]) : [];
            const jobs = ids.length === 0 ? [] : await DaemonJob.query().whereIn('id', ids).get();
            if (jobs.some((j) => !FINISHED_JOB.includes(j.state))) return;

            if (step.phase === 'snapshot') {
                let backup = await Backup.query().find(toInt(step.backup ?? 0));
                const finished = backup === null ? undefined : jobs.find((j) => j.id === backup!.daemon_job_id);
                if (backup !== null && ['queued', 'running'].includes(backup.state) && finished !== undefined) {
                    await BackupRunner.record(finished);
                    backup = await backup.refresh();
                }
                await this.snapshotTaken(run, node, backup);
                await run.save();

                return;
            }

            const copyFailed = (j: DaemonJob) => ['copy_data', 'command', 'agent'].includes(node.kind) && toInt((isArr(j.result) ? j.result.exit_code : null) ?? 0) !== 0;
            const failed = jobs.find((j) => j.state !== 'succeeded' || copyFailed(j)) ?? null;
            if (node.kind === 'agent') {
                if (step.phase === 'pull_request') return;
                await this.settle(run, node, await this.agentFinished(run, node, jobs[0] ?? null, failed !== null));
                await run.save();

                return;
            }
            if (failed !== null && node.kind === 'release' && WorkflowEngine.alreadyReleasing(failed)) {
                await this.settle(run, node, await this.held(run, toInt(step.releaseBy ?? now().addMinutes(WorkflowEngine.JOB_TIMEOUT_MINUTES).getTimestamp())));
                await run.save();

                return;
            }
            for (const j of jobs) {
                const log = Array.isArray(j.log) ? j.log : Object.values(j.log ?? {});
                for (const line of log.slice(-8)) {
                    this.log(run, node.id, 'info', mbSubstr(toStr(line), 0, 300));
                }
            }
            let result: StepResult;
            if (failed !== null) {
                result = {
                    state: 'failed',
                    message:
                        failed.state === 'succeeded' && copyFailed(failed)
                            ? (node.kind === 'command' ? 'The command' : 'A copy') + ' stopped (exit code ' + toInt((failed.result as Rules).exit_code) + '). Its log on the machine’s page says why.'
                            : this.jobError(failed),
                };
            } else {
                result = { state: 'succeeded', message: this.jobSuccess(node, jobs[0] ?? null) };
            }
            const done = (isArr(jobs[0]?.result) ? jobs[0].result : {}) as Rules;
            if (failed === null && node.kind === 'release' && done.release !== undefined && done.release !== null && done.previous !== undefined && done.previous !== null && done.previous !== (done.commit ?? null)) {
                result.rollbackTo = toStr(done.previous);
            }
            await this.settle(run, node, result);
            await run.save();
        });

        await this.advance(run);
    }

    async tick(): Promise<number> {
        let moved = 0;

        const runs = await WorkflowRun.query()
            .where('state', 'running')
            .where((q) => q.whereNull('wake_at').orWhere('wake_at', '<=', now()))
            .where('started_at', '<=', now().subSeconds(5))
            .limit(200)
            .get();
        for (const run of runs) {
            // Re-read under the run's lock, as advance() and jobFinished() do, so a step
            // settled since the list was read isn't written back as it was.
            const changed = await transaction(async () => {
                const locked = await WorkflowRun.query().lockForUpdate().find(run.id);
                if (locked === null) return false;
                run.setRawAttributes(locked.getAttributes(), true);
                if (run.finished()) return false;
                let touched = false;
                for (const [id, step] of Object.entries(stepsOf(run))) {
                    const node = this.node(run, id);
                    if (node === null) continue;
                    const minutes = toInt(step.timeout ?? WorkflowEngine.JOB_TIMEOUT_MINUTES);
                    if (step.state === 'waiting' && toInt(step.until ?? 0) <= now().getTimestamp()) {
                        await this.resume(run, node);
                        touched = true;
                    } else if (step.state === 'running' && toInt(step.startedAt ?? 0) < now().subMinutes(minutes).getTimestamp()) {
                        await this.settle(run, node, { state: 'failed', message: typeof step.expired === 'string' ? step.expired : `The machine didn’t report back within ${minutes} minutes.` });
                        touched = true;
                    }
                }
                if (touched) await run.save();

                return touched;
            });
            if (changed) {
                await this.advance(run);
                moved++;
            }
        }

        return moved;
    }

    async cancel(run: WorkflowRun, user: User): Promise<void> {
        if (run.finished()) {
            AuditContext.nothingChanged();

            return;
        }
        const steps = stepsOf(run);
        for (const [id, step] of Object.entries(steps)) {
            if (['running', 'waiting', 'pending'].includes(step.state as string)) {
                steps[id] = { ...step, state: 'cancelled', finishedAt: now().getTimestamp() };
            }
        }
        run.steps = steps as WorkflowRun['steps'];
        run.frontier = [];
        const by = AuditContext.viewAsSession(user) === null ? user.name : AuditContext.SUPPORT;
        this.log(run, null, 'warning', `Cancelled by ${by}.`);
        await run.forceFill({ state: 'cancelled', finished_at: now(), wake_at: null }).save();
        const workflow = await run.related<Workflow>('workflow');
        await Activity.record(workflow.workspace_id, 'workflow.cancel', workflow.name, null, user, { run: run.id, ...AgentRuns.meta(AgentRuns.of(run)) });
        await this.afterFinish(run);
    }

    private async execute(run: WorkflowRun, node: Node): Promise<StepResult> {
        const rules = rulesOf(node);
        const workflow = await run.related<Workflow>('workflow');

        // A run keeps the access it started with: what it deploys is held to it in the job queue (HostControl).
        return HostControl.within(run.host_control, () => AuditContext.within({ via: 'workflow', workflow: workflow.name, run: run.id }, async (): Promise<StepResult> => {
            switch (node.kind) {
                case 'trigger':
                    return { state: 'succeeded', message: triggerOf(run).summary as string };
                case 'redeploy':
                    return this.redeploy(run, node, rules);
                case 'release':
                    return this.release(run, node, rules);
                case 'restart':
                case 'start':
                case 'stop':
                    return this.serviceAction(run, node, rules, node.kind);
                case 'command':
                    return this.command(run, node, rules);
                case 'agent':
                    return this.agent(run, node, rules);
                case 'backup':
                    return this.backup(run, node, rules);
                case 'copy_data':
                    return this.copyData(run, node, rules);
                case 'promote':
                    return this.promote(run, node, rules);
                case 'check_monitor':
                    return this.checkMonitor(run, rules, now().getTimestamp() + 60 * Math.max(1, Math.min(30, toInt(rules.timeout ?? 5))));
                case 'http':
                    return this.http(run, rules);
                case 'n8n':
                    return (await N8nStep.make().start(run, node, rules)) as StepResult;
                case 'alert':
                    return this.alert(run, rules);
                case 'wait':
                    return {
                        state: 'waiting',
                        until: now().getTimestamp() + 60 * Math.max(1, Math.min(1440, toInt(rules.minutes ?? 1))),
                        message: 'Waiting ' + Math.max(1, toInt(rules.minutes ?? 1)) + ' min',
                    };
                case 'branch':
                    return this.branch(run, rules);
                default:
                    return { state: 'failed', message: `${workflow.name} has a step this version doesn’t know.` };
            }
        }));
    }

    /**
     * An agent's run snapshots a service's data before a step that stops or
     * changes it, when the machine has somewhere to keep backups. The step
     * runs once the snapshot is done, and never if it fails.
     *
     * @return null to run the step now
     */
    private async snapshotFirst(run: WorkflowRun, node: Node): Promise<StepResult | null> {
        if (!isArr(run.agent) || !WorkflowEngine.SNAPSHOT_BEFORE.includes(node.kind) || 'snapshot' in (stepsOf(run)[node.id] ?? {})) {
            return null;
        }
        const rules = rulesOf(node);
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null || machine === null || user === null) {
            return null;
        }
        const [key, service, serviceError] = this.service(run, machine, rules);
        if (serviceError !== null || service === null) {
            return null;
        }

        const steps = stepsOf(run);
        steps[node.id] = { ...(steps[node.id] ?? {}), snapshot: null };
        run.steps = steps as WorkflowRun['steps'];
        const label = node.title !== undefined && node.title !== '' ? String(node.title) : WorkflowText.kindLabel(node.kind);
        if (!machine.backupableServices().some((s) => s.key === key)) {
            return null;
        }
        const why = await this.backups.unavailable(machine);
        if (why !== null) {
            this.log(run, node.id, 'warning', `${label}: no snapshot first, as ${machine.name} can’t back up now: ${why}`);

            return null;
        }

        const since = now().subSecond();
        const name = toStr(service.name);
        try {
            await this.backups.run(machine, user, 'workflow', key);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;

            return { state: 'failed', message: `Couldn’t take a snapshot of ${name} first, so this step didn’t run: ${e.message}` };
        }
        const backup = await Backup.query().where('machine_id', machine.id).where('service', key).where('created_at', '>=', since).latest('id').first();
        if (backup === null || backup.daemon_job_id === null) {
            return { state: 'failed', message: `Couldn’t take a snapshot of ${name} first, so this step didn’t run` + (backup?.error != null ? `: ${backup.error}` : '.') };
        }
        await DaemonJob.query().whereKey(backup.daemon_job_id).update({ workflow_run_id: run.id, workflow_node: node.id });

        return {
            state: 'running',
            phase: 'snapshot',
            jobs: [backup.daemon_job_id],
            backup: backup.id,
            timeout: WorkflowEngine.SNAPSHOT_TIMEOUT_MINUTES,
            message: `Taking a snapshot of ${name} on ${machine.name} first`,
        };
    }

    private async snapshotTaken(run: WorkflowRun, node: Node, backup: Backup | null): Promise<void> {
        if (backup === null || !['succeeded', 'skipped'].includes(backup.state)) {
            await this.settle(run, node, { state: 'failed', message: 'The snapshot before this step failed, so it didn’t run' + (backup?.error != null ? `: ${backup.error}` : '.') });

            return;
        }

        const label = node.title !== undefined && node.title !== '' ? String(node.title) : WorkflowText.kindLabel(node.kind);
        const steps = stepsOf(run);
        steps[node.id] = { state: 'pending', snapshot: backup.state === 'succeeded' ? backup.id : null };
        run.steps = steps as WorkflowRun['steps'];
        run.frontier = [...(run.frontier ?? []), node.id];
        this.log(
            run,
            node.id,
            'info',
            label + ': ' + (backup.state === 'succeeded' ? `snapshot of ${backup.service_name} taken.` : `nothing to snapshot, ${backup.service_name} keeps no data outside its container.`),
        );
    }

    private async resume(run: WorkflowRun, node: Node): Promise<void> {
        const step = stepsOf(run)[node.id] ?? {};
        if (node.kind === 'check_monitor') {
            await this.settle(run, node, await this.checkMonitor(run, rulesOf(node), toInt(step.deadline ?? 0)));

            return;
        }
        if (node.kind === 'release') {
            let held = await this.held(run, toInt(step.releaseBy ?? 0));
            if (held.state === 'waiting') {
                const steps = stepsOf(run);
                steps[node.id] = { ...steps[node.id], startedAt: now().getTimestamp() };
                run.steps = steps as WorkflowRun['steps'];
                try {
                    held = await this.execute(run, node);
                } catch (e) {
                    report(e);
                    held = { state: 'failed', message: WorkflowEngine.failure(e) };
                }
            }
            await this.settle(run, node, held);

            return;
        }
        await this.settle(run, node, { state: 'succeeded', message: 'Waited ' + toInt(rulesOf(node).minutes) + ' min' });
    }

    private async settle(run: WorkflowRun, node: Node, result: StepResult): Promise<void> {
        const steps = stepsOf(run);
        const id = node.id;
        steps[id] = { ...(steps[id] ?? {}), ...result };
        const state = result.state;
        const label = node.title !== undefined && node.title !== '' ? String(node.title) : WorkflowText.kindLabel(node.kind);
        const edges = (isArr(run.graph) && isArr(run.graph.edges) ? Object.values(run.graph.edges) : []) as Record<string, unknown>[];

        if (state === 'succeeded' || state === 'failed') {
            steps[id].finishedAt = now().getTimestamp();
            const port = (result.port as string | undefined) ?? (state === 'succeeded' ? 'out' : 'failed');
            steps[id].port = port;
            this.log(run, id, state === 'succeeded' ? 'success' : 'error', label + ': ' + (result.message ?? (state === 'succeeded' ? 'done' : 'failed')));

            const next = edges.filter((e) => e.source == id && e.port == port).map((e) => e.target).filter((t): t is string => typeof t === 'string');
            if (state === 'failed' && next.length === 0) {
                steps[id].unhandled = true;
            }
            const traversed: unknown[] = [];
            for (const target of next) {
                steps[target] ??= { state: 'pending' };
                traversed.push(edges.find((e) => e.source === id && e.port === port && e.target === target)?.id ?? null);
            }
            steps[id].edges = traversed.filter((t) => t !== null && t !== undefined && t !== '' && t !== '0' && t !== 0 && t !== false);
            run.frontier = [...(run.frontier ?? []), ...next];
        } else if (state === 'waiting' && result.message !== undefined && stepsOf(run)[id]?.until === undefined) {
            this.log(run, id, 'info', `${label}: ${result.message}`);
        } else if (state === 'running' && result.message !== undefined) {
            this.log(run, id, 'info', `${label}: ${result.message}`);
        }

        run.steps = steps as WorkflowRun['steps'];
    }

    private async finishIfDone(run: WorkflowRun): Promise<void> {
        const steps = Object.values(stepsOf(run));
        const busy = steps.some((s) => ['running', 'waiting', 'pending'].includes(s.state as string));
        const waits = steps
            .filter((s) => s.state === 'waiting')
            .map((s) => s.until)
            .filter((u) => u !== null && u !== undefined && u !== 0 && u !== '' && u !== false)
            .map((u) => toInt(u));
        run.wake_at = waits.length === 0 ? null : now().setTimestamp(Math.min(...waits));

        if (busy || (run.frontier ?? []).length > 0) return;

        const failed = steps.some((s) => s.unhandled === true);
        run.state = failed ? 'failed' : 'succeeded';
        run.finished_at = now();
        const seconds = Math.trunc(run.started_at.diffInSeconds(now()));
        this.log(run, null, failed ? 'error' : 'success', failed ? 'Run failed after ' + MonitorAlerts.duration(seconds) + '.' : 'Run finished in ' + MonitorAlerts.duration(seconds) + '.');

        if (failed) {
            const workflow = await run.related<Workflow>('workflow');
            await Activity.system(workflow.workspace_id, 'workflow.failed', workflow.name, null, { run: run.id });

            if ((triggerOf(run).kind ?? 'manual') !== 'manual') {
                const step = steps.find((s) => s.unhandled === true);
                const workspace = await workflow.related<Workspace>('workspace');
                await this.alerts.notify(
                    workspace,
                    'workflow.failed',
                    `${workflow.name} failed`,
                    [step?.message ?? null, 'Started by: ' + toStr(triggerOf(run).summary)].filter((l): l is string => typeof l === 'string' && l !== '' && l !== '0'),
                    workspace.url(`/workflows/${workflow.id}?run=${run.id}`),
                    true,
                    'Open the run',
                );
            }
        }
    }

    private async redeploy(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const service = rules.service === WorkflowSteps.FROM_TRIGGER ? (triggerData(run).service ?? null) : rules.service;
        const last = await DaemonJob.query()
            .where('machine_id', machine!.id)
            .where('kind', 'deploy')
            .where('service', service)
            .whereNotNull('command')
            .orderByRaw(sql`case when state = 'succeeded' then 0 else 1 end`)
            .latest()
            .first();
        if (last === null) {
            return { state: 'failed', message: `There’s no earlier deploy of ${toStr(service)} on ${machine!.name} to repeat.` };
        }

        const spec = (isArr(last.command) && isArr(last.command.job) ? last.command.job : {}) as Rules;
        const pushed = WorkflowEngine.pushedCommit(spec, triggerData(run));
        if (pushed !== null) {
            const job = { ...spec, commit: pushed };
            // Only a push GitHub told the panel about names a commit for an app that
            // controls its machine: a webhook's or a test run's commit is anyone's.
            if (HostControl.of(job) !== null && (triggerOf(run).kind ?? null) !== 'git.push') {
                return { state: 'failed', message: `${toStr(service)} can control Docker on ${machine!.name} (root access), so a workflow deploys a new commit of it only when it starts from a push to its repository.` };
            }

            const deployed = await this.sent(run, node, () => this.queue.deploy(machine!, user!, job), 'Deploying ' + pushed.slice(0, 7) + ` of ${toStr(service)} on ${machine!.name}`);

            return { ...deployed, ...(await this.liveBefore(run, machine!, toStr(service))) };
        }

        const redeployed = await this.sent(run, node, () => this.queue.retry(last, user!), `Redeploying ${toStr(service)} on ${machine!.name}`);

        return { ...redeployed, ...(await this.liveBefore(run, machine!, toStr(service))) };
    }

    /** The version an agent's redeploy replaced, so it can be undone. */
    private async liveBefore(run: WorkflowRun, machine: Machine, appName: string): Promise<{ app?: string; before?: string }> {
        if (!isArr(run.agent)) {
            return {};
        }
        const live = (await AppVersions.for(machine, appName)).find((v) => v.live);

        return live !== undefined ? { app: appName, before: String(live.commit) } : {};
    }

    static pushedCommit(spec: Rules, data: Rules): string | null {
        const commit = toStr(data.commit ?? '').toLowerCase();
        const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(toStr(spec.repo ?? ''));
        if (!/^[0-9a-f]{40}$/.test(commit) || commit === toStr(spec.commit ?? '').toLowerCase() || m === null) {
            return null;
        }

        return m[1].toLowerCase() === toStr(data.repo ?? '').toLowerCase() ? commit : null;
    }

    private async release(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const [key, , serviceError] = this.service(run, machine!, rules);
        if (serviceError !== null) return { state: 'failed', message: serviceError };
        if (!user!.hasEnabledTwoFactorAuthentication()) {
            return { state: 'failed', message: `${user!.name} needs two-factor authentication on for workflows to release apps as them.` };
        }

        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');
        let commit: string;
        let job: Rules;
        try {
            commit = await ReleaseSpec.commit(workspace, rules, triggerData(run));
            job = await ReleaseSpec.job(workspace, rules, commit);
        } catch (e) {
            if (e instanceof RuntimeException) return { state: 'failed', message: e.message };
            throw e;
        }

        return this.sent(
            run,
            node,
            () => this.queue.queue(machine!, user!, 'release', job, key, WorkflowEngine.JOB_TIMEOUT_MINUTES * 60 - 60),
            'Releasing ' + commit.slice(0, 7) + ` to ${toStr(job.path)} on ${machine!.name}`,
        );
    }

    private async serviceAction(run: WorkflowRun, node: Node, rules: Rules, action: string): Promise<StepResult> {
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const [key, service, serviceError] = this.service(run, machine!, rules);
        if (serviceError !== null) return { state: 'failed', message: serviceError };
        const doing = action === 'restart' ? 'restarting' : action === 'start' ? 'starting' : 'stopping';

        return this.sent(
            run,
            node,
            () => this.queue.queue(machine!, user!, 'service_action', { type: 'service_action', service: key, action }, key),
            ucfirst(doing) + ` ${toStr(service!.name)} on ${machine!.name}`,
        );
    }

    private async command(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const [key, service, serviceError] = this.service(run, machine!, rules);
        if (serviceError !== null) return { state: 'failed', message: serviceError };
        if (!toStr(key).startsWith('docker:')) {
            return { state: 'failed', message: 'Commands run inside containers; ' + toStr(service!.name) + ' isn’t one.' };
        }
        if (!user!.hasEnabledTwoFactorAuthentication()) {
            return { state: 'failed', message: `${user!.name} needs two-factor authentication on for workflows to run commands as them.` };
        }

        const [command, env] = await WorkflowText.shell(toStr(rules.command), run);
        if (Object.keys(env).length > 0 && !DaemonJobQueue.canExecEnv(machine!)) {
            return { state: 'failed', message: `Update the ServerOS daemon on ${machine!.name} to use placeholders in commands.` };
        }
        const text = await WorkflowText.render(toStr(rules.command), run);

        return this.sent(
            run,
            node,
            () =>
                this.queue.queue(
                    machine!,
                    user!,
                    'service_exec',
                    { type: 'service_exec', service: key, command, timeout_secs: 300, ...(Object.keys(env).length === 0 ? {} : { env }) },
                    key,
                ),
            `Running “${text}” in ${toStr(service!.name)}`,
        );
    }

    private async agent(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const [key, service, serviceError] = this.service(run, machine!, rules);
        if (serviceError !== null) return { state: 'failed', message: serviceError };
        if (!toStr(key).startsWith('docker:')) {
            return { state: 'failed', message: 'Agents run inside containers; ' + toStr(service!.name) + ' isn’t one.' };
        }
        // On a package's own machine (ServerOS's) the agent runs nothing of theirs, so it
        // isn't the reason for two-factor that their own machines are.
        if ((machine!.hosted_by ?? null) === null && !user!.hasEnabledTwoFactorAuthentication()) {
            return { state: 'failed', message: `${user!.name} needs two-factor authentication on for workflows to run agents as them.` };
        }

        const minutes = AgentSpec.minutes(rules.minutes ?? null);
        // A daemon that can gives each run a fresh container that reaches only the hosts it's allowed.
        const isolated = DaemonJobQueue.canRunIsolatedAgents(machine!);
        let job: Rules;
        let secretEnv: Record<string, string>;
        let secretJob: Rules;
        try {
            const workflow = await run.related<Workflow>('workflow');
            [job, secretEnv, secretJob] = AgentSpec.withoutSecrets(await AgentSpec.job(await workflow.related<Workspace>('workspace'), run, node.id, toStr(key), rules, isolated));
        } catch (e) {
            if (e instanceof RuntimeException) return { state: 'failed', message: e.message };
            throw e;
        }
        const agent = AgentSpec.AGENTS[toStr(rules.agent ?? '') || 'claude'];

        // A fresh run clones the repository first, so it gets a few minutes more.
        const result = await this.sent(
            run,
            node,
            () => this.queue.queue(machine!, user!, toStr(job.type), job, key, minutes * 60 + (isolated ? 660 : 60), { secretEnv, secretJob }),
            isolated
                ? `${agent} is working in a fresh container on ${machine!.name}, for up to ${minutes} min`
                : `${agent} is working in ${toStr(service!.name)} on ${machine!.name}, for up to ${minutes} min`,
        );
        result.timeout = minutes + (isolated ? 15 : 5);
        result.isolation = isolated ? 'container' : 'shared';

        return result;
    }

    private async agentFinished(run: WorkflowRun, node: Node, job: DaemonJob | null, failed: boolean): Promise<StepResult> {
        if (job === null) return { state: 'failed', message: 'The agent’s job is gone.' };
        const outcome = AgentSpec.outcome(job);
        for (const line of outcome.summary.split(/\r\n|\n|\r/).slice(0, 40)) {
            if (line.trim() !== '') this.log(run, node.id, 'info', mbSubstr(line, 0, 300));
        }
        const kept: Rules = { summary: outcome.summary, pr: outcome.pr, model: outcome.model, blocked: outcome.blocked };
        try {
            const shots = await AgentShots.keep(run, job);
            if (shots.length > 0) kept.shots = shots;
        } catch (e) {
            report(e);
        }
        const agent = AgentSpec.AGENTS[toStr(rulesOf(node).agent ?? '') || 'claude'] ?? 'The agent';
        const by = outcome.model !== null ? ` (${agent}, ${outcome.model})` : ` (${agent})`;

        if (failed) {
            return {
                ...kept,
                state: 'failed',
                message:
                    outcome.error ??
                    (job.state === 'succeeded'
                        ? 'The agent stopped with exit code ' + toInt((isArr(job.result) ? job.result.exit_code : null) ?? 1) + '. Its log on the machine’s page says why.'
                        : this.jobError(job)),
            };
        }

        const pullRequest = rulesOf(node).pull_request;
        if (outcome.changes && pullRequest !== undefined && pullRequest !== null && pullRequest !== false && pullRequest !== 0 && pullRequest !== '' && pullRequest !== '0') {
            const { OpenAgentPullRequest } = await import('@/server/jobs/OpenAgentPullRequest');
            await OpenAgentPullRequest.dispatch(run.id, node.id, job.id).afterCommit();
            const started = toInt(stepsOf(run)[node.id]?.startedAt ?? now().getTimestamp());

            return {
                ...kept,
                state: 'running',
                phase: 'pull_request',
                timeout: Math.ceil((now().getTimestamp() - started) / 60) + 10,
                message: `Opening a pull request with the agent’s change${by}`,
            };
        }

        let message: string;
        if (outcome.pr !== null) message = `Opened ${outcome.pr}${by}`;
        else if (outcome.note !== null) message = outcome.note + by;
        else message = `The agent finished${by}`;

        return { ...kept, state: 'succeeded', message };
    }

    /**
     * Settles a step that waited on something outside the run (n8n's answer or its callback),
     * if it's still waiting in that phase, and moves the run on. False when the step had
     * already finished or moved on.
     */
    async finishStep(runId: number, nodeId: string, phase: string, result: StepResult): Promise<boolean> {
        const run = await WorkflowRun.query().find(runId);
        const node = run === null ? null : this.node(run, nodeId);
        if (run === null || node === null) return false;

        const done = await transaction(async (): Promise<boolean> => {
            const locked = await WorkflowRun.query().lockForUpdate().findOrFail(run.id);
            run.setRawAttributes(locked.getAttributes(), true);
            const step = stepsOf(run)[nodeId] ?? null;
            if (run.finished() || step?.state !== 'running' || (step?.phase ?? null) !== phase) return false;
            await this.settle(run, node, { ...result, phase: null });
            await run.save();

            return true;
        });
        if (done) await this.advance(run);

        return done;
    }

    async agentPullRequest(runId: number, nodeId: string, jobId: string): Promise<void> {
        const run = await WorkflowRun.query().find(runId);
        const job = await DaemonJob.query().find(jobId);
        const node = run === null ? null : this.node(run, nodeId);
        if (run === null || job === null || node === null || run.finished() || stepsOf(run)[nodeId]?.phase !== 'pull_request') return;

        const rules = rulesOf(node);
        const outcome = AgentSpec.outcome(job);
        const agent = AgentSpec.AGENTS[toStr(rules.agent ?? '') || 'claude'] ?? 'The agent';
        const by = outcome.model !== null ? ` (${agent}, ${outcome.model})` : ` (${agent})`;
        let result: StepResult;
        try {
            const url = await this.openAgentPullRequest(run, nodeId, rules, job, outcome);
            result =
                url === null
                    ? { state: 'succeeded', phase: null, message: `The agent didn’t change any code, so there’s no pull request${by}` }
                    : { state: 'succeeded', phase: null, pr: url, message: `Opened ${url}${by}` };
        } catch (e) {
            if (!WorkflowEngine.readable(e)) report(e);
            result = { state: 'failed', phase: null, message: WorkflowEngine.failure(e, 'Something went wrong opening the pull request. It’s been logged; run the workflow again.') };
        }

        await transaction(async () => {
            const locked = await WorkflowRun.query().lockForUpdate().findOrFail(run.id);
            run.setRawAttributes(locked.getAttributes(), true);
            const step = stepsOf(run)[nodeId] ?? null;
            if (run.finished() || step?.state !== 'running' || step?.phase !== 'pull_request') return;
            await this.settle(run, node, result);
            await run.save();
        });

        await this.advance(run);
    }

    private async openAgentPullRequest(run: WorkflowRun, nodeId: string, rules: Rules, job: DaemonJob, outcome: ReturnType<typeof AgentSpec.outcome>): Promise<string | null> {
        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');
        const user = await AgentSpec.actor(run);
        if (user === null || !(await workspace.allows(user, WorkspacePermission.ManageMachines))) {
            throw new CodedRuntimeException('Whoever started this can no longer manage machines.');
        }
        const changes = AgentSpec.changes(job);
        if (changes.files.length === 0) return null;
        const repo = await AgentSpec.repository(run, rules);
        if (repo === null) throw new CodedRuntimeException('The repository the trigger gave isn’t owner/name on GitHub.');
        const [owner, name] = repo;
        const github = GitHubApp.make();
        const token = await github.writeTokenFor(workspace, owner, name);
        if (token === null) {
            throw new CodedRuntimeException(`ServerOS’s GitHub App can’t write to ${owner}/${name}. Let it write to the repository, then run this again.`);
        }
        const shots = stepsOf(run)[nodeId]?.shots;

        return github.openPullRequest(
            token,
            owner,
            name,
            changes.base,
            await AgentSpec.branch(run, rules),
            AgentSpec.pullRequestBranch(run, nodeId),
            changes.files,
            await AgentSpec.commitMessage(run, rules, outcome),
            await AgentSpec.title(run, rules),
            await AgentSpec.pullRequestBody(run, rules, outcome, Array.isArray(shots) ? shots : isArr(shots) ? Object.values(shots) : []),
        );
    }

    private async backup(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        if ((rules.machine_id ?? null) === WorkflowSteps.ALL_MACHINES) {
            return this.backupEverything(run, node);
        }

        const [machine, user, error] = await this.machineAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };

        const since = now().subSecond();
        let started: number;
        try {
            started = await this.backups.run(machine!, user!, 'workflow');
        } catch (e) {
            if (e instanceof RuntimeException) return { state: 'failed', message: e.message };
            throw e;
        }
        const jobs = await this.claimBackups(run, node, [machine!.id], since);

        return jobs.length === 0
            ? { state: 'failed', message: 'No backups could be started.' }
            : { state: 'running', jobs, message: `Backing up ${started} ` + (started === 1 ? 'service' : 'services') + ` on ${machine!.name}` };
    }

    private async backupEverything(run: WorkflowRun, node: Node): Promise<StepResult> {
        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');
        const user = await workflow.related<User | null>('runAs');
        if (user === null || user === undefined || !(await workspace.allows(user, WorkspacePermission.ManageMachines))) {
            return { state: 'failed', message: 'Whoever last saved this workflow can no longer manage machines. Save it again as someone who can.' };
        }

        const since = now().subSecond();
        const machines: number[] = [];
        let services = 0;
        for (const machine of await workspace.machines().orderBy('name').get()) {
            const reason = await this.queue.unavailable(machine);
            if (reason !== null) {
                this.log(run, node.id, 'warning', `Skipped ${machine.name}: ${reason}`);
                continue;
            }
            try {
                services += await this.backups.run(machine, user, 'workflow');
                machines.push(machine.id);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                this.log(run, node.id, 'warning', `Skipped ${machine.name}: ${e.message}`);
            }
        }

        const jobs = await this.claimBackups(run, node, machines, since);
        const count = machines.length;

        return jobs.length === 0
            ? { state: 'failed', message: 'No machine could be backed up.' }
            : { state: 'running', jobs, message: `Backing up ${services} ` + (services === 1 ? 'service' : 'services') + ` on ${count} ` + (count === 1 ? 'machine' : 'machines') };
    }

    private async claimBackups(run: WorkflowRun, node: Node, machineIds: number[], since: unknown): Promise<string[]> {
        if (machineIds.length === 0) return [];
        const backups = await Backup.query().whereIn('machine_id', machineIds).where('created_at', '>=', since).whereNotNull('daemon_job_id').get();
        const jobs = backups.map((b) => b.daemon_job_id as string | null).filter((id): id is string => id !== null && id !== '' && id !== '0');
        if (jobs.length > 0) {
            await DaemonJob.query().whereIn('id', jobs).update({ workflow_run_id: run.id, workflow_node: node.id });
        }

        return jobs;
    }

    private async checkMonitor(run: WorkflowRun, rules: Rules, deadline: number): Promise<StepResult> {
        const workflow = await run.related<Workflow>('workflow');
        const monitor = await Monitor.query().where('workspace_id', workflow.workspace_id).find(toInt(rules.monitor_id ?? 0));
        if (monitor === null) return { state: 'failed', message: 'The monitor is gone.' };
        if (monitor.paused) return { state: 'failed', message: `${monitor.name} is paused.` };

        await monitor.load('workspace');
        await this.monitors.run([monitor]);
        await monitor.refresh();
        const passed = monitor.failures === 0 && monitor.last_error === null && (monitor.last_checked_at?.gt(now().subMinute()) ?? false);

        if (passed) {
            return { state: 'succeeded', message: `${monitor.name} is up` + (monitor.last_response_ms ? ` (${monitor.last_response_ms} ms)` : '') };
        }
        if (now().getTimestamp() >= deadline) {
            return { state: 'failed', message: `${monitor.name} still isn’t up: ` + (monitor.last_error ?? 'check failed') };
        }

        return { state: 'waiting', until: now().getTimestamp() + 30, deadline, message: `Checking ${monitor.name} until it’s up` };
    }

    private async http(run: WorkflowRun, rules: Rules): Promise<StepResult> {
        const url = await WorkflowText.render(toStr(rules.url ?? ''), run, true);
        const method = ['GET', 'POST', 'PUT'].includes((rules.method ?? 'POST') as string) ? (rules.method as string) : 'POST';
        const parsed = parseUrl(url);
        const scheme = (parsed?.scheme ?? '').toLowerCase();
        if (parsed === null || !['http', 'https'].includes(scheme)) {
            return { state: 'failed', message: 'Not a valid address.' };
        }
        const host = parsed.host;
        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0) {
            return { state: 'failed', message: 'Private and internal addresses can’t be called from the panel.' };
        }
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
        const port = parsed.port ?? (scheme === 'https' ? 443 : 80);

        const body = toStr(rules.body ?? '').trim();
        const workflow = await run.related<Workflow>('workflow');
        const payload: Record<string, unknown> | string = body === '' ? { workflow: workflow.name, run: run.id, trigger: triggerOf(run).summary } : await WorkflowText.render(body, run);

        const start = process.hrtime.bigint();
        let response: Response;
        try {
            let request = Http.timeout(15)
                .withHeaders({ 'User-Agent': 'ServerOS-Workflows/1.0' })
                .withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] } });
            if (typeof payload === 'string') {
                let valid = true;
                try {
                    JSON.parse(payload);
                } catch {
                    valid = false;
                }
                request = request.withBody(payload, valid ? 'application/json' : 'text/plain');
            }
            if (method === 'GET') response = await request.get(url);
            else if (method === 'PUT') response = typeof payload === 'string' ? await request.put(url) : await request.put(url, payload);
            else response = typeof payload === 'string' ? await request.post(url) : await request.post(url, payload);
        } catch {
            return { state: 'failed', message: `${method} ${host} didn’t answer.` };
        }
        const ms = Math.round(Number(process.hrtime.bigint() - start) / 1e6);

        return response.successful()
            ? { state: 'succeeded', message: `${method} ${host} answered ${response.status()} in ${ms} ms` }
            : { state: 'failed', message: `${method} ${host} answered ${response.status()}` };
    }

    private async alert(run: WorkflowRun, rules: Rules): Promise<StepResult> {
        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');
        const subject = await WorkflowText.render(toStr(rules.subject ?? workflow.name), run);
        const message = await WorkflowText.render(toStr(rules.message ?? ''), run);
        const bad = (rules.tone ?? 'bad') === 'bad';
        const to = WorkflowSteps.ALERT_TO.includes((rules.to ?? 'team') as string) ? ((rules.to ?? 'team') as string) : 'team';
        const emails = to === 'team' ? [] : (WorkflowSteps.emails(rules.emails ?? null) ?? []);

        if (to !== 'emails') {
            await this.alerts.notify(
                workspace,
                'workflow.alert',
                subject,
                [message, `From the workflow “${workflow.name}”.`].filter((l) => l !== '' && l !== '0'),
                workspace.url(`/workflows/${workflow.id}?run=${run.id}`),
                bad,
                'Open the run',
                { workflow: { id: workflow.id, name: workflow.name, run: run.id } },
            );
        }
        if (emails.length > 0) {
            const members = (await workspace.members().pluck<string>('email')).map((e) => String(e).toLowerCase());
            const outside = emails.filter((e) => !members.includes(e));
            const cap = toInt(config('serveros.workflow_outside_emails_per_day'));
            const key = `workflow-outside-emails:${workspace.id}`;
            if (outside.length > 0 && !Edition.selfHosted()) {
                if ((await RateLimiter.attempts(key)) + outside.length > cap) {
                    return { state: 'failed', message: 'Didn’t email ' + emails.join(', ') + `: workflows can email up to ${cap} people outside the workspace a day.` };
                }
                await RateLimiter.increment(key, 86400, outside.length);
            }
            try {
                const owner = await workspace.related<User | null>('owner');
                await Notification.route('mail', emails).notify(new WorkflowMessage(subject, message, workspace.name, owner?.email ?? null, bad, extensions().poweredByUrl(workspace)));
            } catch (e) {
                report(e);

                return { state: 'failed', message: 'Couldn’t email ' + emails.join(', ') + '.' };
            }
        }

        const who = to === 'team' ? 'the team' : to === 'emails' ? emails.join(', ') : 'the team and ' + emails.join(', ');

        return { state: 'succeeded', message: `Sent “${subject}” to ${who}` };
    }

    private async branch(run: WorkflowRun, rules: Rules): Promise<StepResult> {
        const workflow = await run.related<Workflow>('workflow');
        const workspaceId = workflow.workspace_id;
        const scalar = (v: unknown): string => (v === true ? '1' : v === false ? '' : String(v));
        const shown = (v: unknown): string => (v === null || v === undefined ? 'null' : typeof v === 'object' ? phpJsonEncode(v) : scalar(v));
        let answer = false;
        let why = 'Nothing to check';
        switch (rules.condition ?? null) {
            case 'monitor_up': {
                const monitor = await Monitor.query().where('workspace_id', workspaceId).find(toInt(rules.monitor_id ?? 0));
                answer = monitor?.status === 'up';
                why = monitor !== null ? `${monitor.name} is ${monitor.status}` : 'The monitor is gone';
                break;
            }
            case 'service_running': {
                const machine = await this.machine(run, rules);
                if (machine === null) {
                    [answer, why] = [false, 'The machine is gone'];
                    break;
                }
                const [, service] = this.service(run, machine, rules);
                const running = service !== null && service.status === 'running';
                answer = running;
                why = toStr(service?.name ?? 'The service') + (running ? ' is running' : ' isn’t running');
                break;
            }
            case 'disk_below': {
                const machine = await this.machine(run, rules);
                const limit = toInt(rules.percent ?? 85);
                const percent = machine?.disk_percent ?? null;
                answer = machine !== null && percent !== null && percent < limit;
                why = machine !== null ? `${machine.name}’s disk is ` + (percent ?? '?') + '% full' : 'The machine is gone';
                break;
            }
            case 'time_between': {
                const at = now().format('H:i');
                const from = toStr(rules.from ?? '09:00');
                const to = toStr(rules.to ?? '17:00');
                answer = from <= to ? at >= from && at < to : at >= from || at < to;
                why = `It’s ${at} UTC`;
                break;
            }
            case 'n8n_field': {
                const field = toStr(rules.field ?? '');
                const raw = dataGet(WorkflowText.lastN8nResponse(run), field);
                const actual = raw !== null && raw !== undefined && typeof raw !== 'object' ? scalar(raw) : shown(raw ?? null);
                answer = actual === toStr(rules.value ?? '');
                why = `n8n’s ${field} is “` + mbSubstr(actual, 0, 60) + '”';
                break;
            }
            case 'trigger_field': {
                const field = toStr(rules.field ?? '');
                const raw = dataGet(triggerData(run), field);
                const expected = toStr(rules.value ?? '');
                const actual = raw !== null && raw !== undefined && typeof raw !== 'object' ? scalar(raw) : shown(raw ?? null);
                answer = actual === expected;
                why = `${field} is “` + mbSubstr(actual, 0, 60) + '”';
                break;
            }
        }

        return { state: 'succeeded', port: answer ? 'true' : 'false', message: why + ' → ' + (answer ? 'yes' : 'no') };
    }

    private async copyData(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [project, user, error] = await this.projectAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const environment = await project!.environments().whereKey(toInt(rules.environment ?? 0)).first();
        if (environment === null) return { state: 'failed', message: `That environment is no longer in ${project!.name}.` };
        if (environment.source_id === null) {
            return { state: 'failed', message: `${environment.name} wasn’t copied from another environment, so there’s nothing to copy its data from.` };
        }

        await this.data.refresh(environment, user!);
        const databases = (await environment.nodes().whereNotNull('origin_id').whereIn('template', [...ProjectData.COPYABLE]).get()) as ProjectNode[];
        const copying = databases.filter((n) => n.data_state === 'copying' && n.data_job_id !== null);
        const failed = databases.find((n) => n.data_state === 'failed') ?? null;
        if (databases.length === 0) return { state: 'failed', message: 'There’s no database in it to copy into.' };
        if (failed !== null) return { state: 'failed', message: `${failed.name}: ` + (failed.data_error ?? 'its copy didn’t start.') };
        if (copying.length === 0) {
            const first = databases[0];

            return { state: 'failed', message: `${first.name}: ` + (first.data_error ?? 'its copy didn’t start.') };
        }

        const jobs = copying.map((n) => String(n.data_job_id));
        await DaemonJob.query().whereIn('id', jobs).update({ workflow_run_id: run.id, workflow_node: node.id });
        const waiting = databases.filter((n) => n.data_state === 'waiting').length;
        const source = (await environment.related<ProjectEnvironment>('source')).name;

        return {
            state: 'running',
            jobs,
            timeout: WorkflowEngine.COPY_TIMEOUT_MINUTES,
            message:
                'Copying ' + copying.length + ' ' + (copying.length === 1 ? 'database' : 'databases') + ` from ${source} into ${environment.name}` + (waiting > 0 ? ` (${waiting} more waiting, copied when ready)` : ''),
        };
    }

    private async promote(run: WorkflowRun, node: Node, rules: Rules): Promise<StepResult> {
        const [project, user, error] = await this.projectAndUser(run, rules);
        if (error !== null) return { state: 'failed', message: error };
        const from = await project!.environments().whereKey(toInt(rules.from ?? 0)).first();
        const to = await project!.environments().whereKey(toInt(rules.to ?? 0)).first();
        if (from === null || to === null || from.id === to.id) {
            return { state: 'failed', message: `Those environments are no longer in ${project!.name}.` };
        }

        if (!Environments.related(from, to)) {
            return { state: 'failed', message: `${from.name} wasn’t copied from ${to.name}, or the other way round, so their apps don’t pair up.` };
        }

        const { deployed, blocked } = await this.environments.promote(from, to, user!, true);
        if (Object.keys(blocked).length > 0) {
            return { state: 'failed', message: 'Nothing was promoted. ' + Object.entries(blocked).map(([app, why]) => `${app}: ${why}`).join(' ') };
        }
        if (Object.keys(deployed).length === 0) {
            return { state: 'succeeded', message: 'Nothing to promote: every app is already at that code.' };
        }

        const jobs = Object.values(deployed).map((job) => String(job.id));
        await DaemonJob.query().whereIn('id', jobs).update({ workflow_run_id: run.id, workflow_node: node.id });
        await Activity.record(await project!.related<Workspace>('workspace'), 'project.promote', `${from.name} to ${to.name} in ${project!.name}`, null, null, { apps: Object.keys(deployed) });

        return {
            state: 'running',
            jobs,
            timeout: WorkflowEngine.PROMOTE_TIMEOUT_MINUTES,
            message: `Deploying ${from.name}’s code to ` + Object.keys(deployed).join(', ') + ` in ${to.name}`,
        };
    }

    private async projectAndUser(run: WorkflowRun, rules: Rules): Promise<[Project, User, null] | [null, null, string]> {
        const workflow = await run.related<Workflow>('workflow');
        const project = await Project.query().where('workspace_id', workflow.workspace_id).find(toInt(rules.project ?? 0));
        if (project === null) return [null, null, 'The project is gone; choose another.'];
        const user = (await workflow.related<User | null>('runAs')) ?? null;
        if (user === null || !(await (await workflow.related<Workspace>('workspace')).allows(user, WorkspacePermission.ManageMachines))) {
            return [null, null, 'Whoever last saved this workflow can no longer manage machines. Save it again as someone who can.'];
        }

        return [project, user, null];
    }

    private async sent(run: WorkflowRun, node: Node, send: () => Promise<DaemonJob>, doing: string): Promise<StepResult> {
        let job: DaemonJob;
        try {
            job = await send();
        } catch (e) {
            if (e instanceof RuntimeException) return { state: 'failed', message: e.message };
            throw e;
        }
        await job.forceFill({ workflow_run_id: run.id, workflow_node: node.id }).save();

        return { state: 'running', jobs: [job.id], message: doing };
    }

    private async machineAndUser(run: WorkflowRun, rules: Rules): Promise<[Machine | null, User | null, string | null]> {
        const machine = await this.machine(run, rules);
        if (machine === null) return [null, null, 'The machine is gone, or this trigger isn’t about one.'];
        const workflow = await run.related<Workflow>('workflow');
        const user = await AgentSpec.actor(run);
        if (user === null || !(await (await workflow.related<Workspace>('workspace')).allows(user, WorkspacePermission.ManageMachines))) {
            return [
                machine,
                null,
                triggerOf(run).kind === 'agent_task'
                    ? 'Whoever started this agent can no longer manage machines.'
                    : 'Whoever last saved this workflow can no longer manage machines. Save it again as someone who can.',
            ];
        }
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) return [machine, user, reason];

        return [machine, user, null];
    }

    private async machine(run: WorkflowRun, rules: Rules): Promise<Machine | null> {
        const id = (rules.machine_id ?? null) === WorkflowSteps.FROM_TRIGGER ? (triggerData(run).machine_id ?? null) : (rules.machine_id ?? null);
        const workflow = await run.related<Workflow>('workflow');

        return Machine.query().where('workspace_id', workflow.workspace_id).find(toInt(id));
    }

    private service(run: WorkflowRun, machine: Machine, rules: Rules): [string | null, Record<string, unknown> | null, string | null] {
        const key = ((rules.service ?? null) === WorkflowSteps.FROM_TRIGGER ? (triggerData(run).service_key ?? null) : (rules.service ?? null)) as string | null;
        const inventory = machine.inventory as Record<string, unknown> | null;
        const services = isArr(inventory) && isArr(inventory.services) ? Object.values(inventory.services) : [];
        const service = (services.find((s) => isArr(s) && (s.key ?? null) === key) ?? null) as Record<string, unknown> | null;
        if (service === null) return [key, null, `That service isn’t on ${machine.name} any more.`];
        if ((isArr(service.details) ? service.details.managed : null) !== 'true') {
            return [key, service, `${toStr(service.name)} isn’t managed by ServerOS yet; adopt it first.`];
        }

        return [key, service, null];
    }

    /** The machine releases one commit to a folder at a time, and turns away a second that arrives meanwhile. That's a queue, not a failure. */
    private static alreadyReleasing(job: DaemonJob): boolean {
        return isArr(job.error) && job.error.phase === 'prepare' && toStr(job.error.message ?? '').endsWith('is already being released');
    }

    /** What a release does while another one has the folder: step aside for a newer push, give up after releaseBy, or try again shortly. */
    private async held(run: WorkflowRun, releaseBy: number): Promise<StepResult> {
        if (await this.newerPush(run)) {
            return { state: 'succeeded', port: 'skipped', message: 'Skipped. A newer push is being released instead.' };
        }
        if (releaseBy <= now().getTimestamp()) {
            return { state: 'failed', message: 'Another release was still running there after ' + WorkflowEngine.JOB_TIMEOUT_MINUTES + ' minutes. Run this again when it’s finished.' };
        }

        return { state: 'waiting', until: now().getTimestamp() + 15, releaseBy, message: 'Another release is running there. This one starts when it finishes.' };
    }

    /** Whether a later push to the same branch started this workflow after this run. */
    private async newerPush(run: WorkflowRun): Promise<boolean> {
        const push = (r: WorkflowRun): string | null => {
            const trigger = triggerOf(r);
            if (trigger.kind !== 'git.push') return null;
            const data = (isArr(trigger.data) ? trigger.data : {}) as Rules;
            return toStr(data.repo ?? '') + '@' + toStr(data.branch ?? '');
        };
        const mine = push(run);
        if (mine === null) return false;
        const workflow = await run.related<Workflow>('workflow');
        const later = await workflow.runs().where('id', '>', run.id).where('state', '!=', 'cancelled').get();

        return later.some((r) => push(r) === mine);
    }

    private jobError(job: DaemonJob): string {
        const message = isArr(job.error) ? toStr(job.error.message ?? '') : '';
        switch (job.state) {
            case 'timed_out':
                return 'It timed out on the machine.';
            case 'cancelled':
                return 'It was cancelled on the machine.';
            case 'refused':
                return message !== '' && message !== '0' ? message : 'The machine refused it.';
            default:
                return message !== '' && message !== '0' ? message : 'It failed on the machine.';
        }
    }

    private jobSuccess(node: Node, job: DaemonJob | null): string {
        const result = (isArr(job?.result) ? job.result : {}) as Rules;
        if (node.kind === 'command' && job !== null) {
            const out = toStr(result.stdout ?? result.output ?? '').trim();

            return out === '' ? 'Command finished' : 'Command finished: ' + mbSubstr(out.replaceAll('\n', ' ⏎ '), 0, 200);
        }

        switch (node.kind) {
            case 'redeploy':
                return 'Deployed';
            case 'release':
                return job !== null && typeof result.commit === 'string' ? 'Released ' + result.commit.slice(0, 7) : 'Released';
            case 'restart':
                return 'Restarted';
            case 'start':
                return 'Started';
            case 'stop':
                return 'Stopped';
            case 'backup':
                return 'Backed up';
            case 'copy_data':
                return 'Data copied';
            case 'promote':
                return 'Promoted';
            default:
                return 'Done';
        }
    }

    private node(run: WorkflowRun, id: string): Node | null {
        const nodes = isArr(run.graph) && isArr(run.graph.nodes) ? Object.values(run.graph.nodes) : [];
        for (const node of nodes) {
            if (isArr(node) && (node.id ?? null) === id) return node as Node;
        }

        return null;
    }

    private shift(run: WorkflowRun): string | null {
        const frontier = [...(run.frontier ?? [])];
        const id = frontier.shift();
        run.frontier = frontier;

        return id ?? null;
    }

    log(run: WorkflowRun, node: string | null, level: string, message: string): void {
        const logs = [...(Array.isArray(run.logs) ? run.logs : [])];
        logs.push({ t: Math.floor(Date.now()), node, level, message });
        run.logs = logs.slice(-WorkflowEngine.LOG_LIMIT);
    }

    /** What a step that threw says: a plain RuntimeException's own words, or a safe sentence. */
    static failure(e: unknown, otherwise = 'Something went wrong running this step. It’s been logged; check the step’s settings and run it again.'): string {
        if (e instanceof ModelNotFoundException) {
            return 'Something this step uses was deleted, like a machine, app or project. Check the step’s settings and run it again.';
        }
        if (WorkflowEngine.readable(e)) return (e as Error).message;
        if (e instanceof ConnectionException) return 'Couldn’t connect: the address didn’t answer or couldn’t be found. Check it and run the workflow again.';
        if (e instanceof RequestException) return `The address answered with an error (${e.response.status()}). Check it and run the workflow again.`;

        return otherwise;
    }

    /** $e::class === RuntimeException::class (CodedRuntimeException is PHP's plain one with a code). */
    static readable(e: unknown): boolean {
        if (!(e instanceof Error)) return false;
        const ctor: unknown = e.constructor;
        const message: string = e.message;

        return (ctor === RuntimeException || ctor === CodedRuntimeException) && message.trim() !== '';
    }
}
