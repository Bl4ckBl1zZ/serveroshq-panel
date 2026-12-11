/**
 * App\Support\Fixes\FixRunner (app/Support/Fixes/FixRunner.php): runs an approved fix's
 * steps on the machine one at a time, as whoever approved it, and stops at a failure.
 * The gateway tells it when a step's daemon job finished (jobFinished).
 */
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { transaction } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { CodedRuntimeException, isArr, mbSubstr, toInt, toStr } from '@/server/support/Ai/php';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { filled } from '@/server/support/Integrations/php';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { FixActions, type FixStep } from './FixActions';

type Result = Record<string, unknown>;

export class FixRunner {
    static readonly phpClass = 'App\\Support\\Fixes\\FixRunner';

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly engine: WorkflowEngine = WorkflowEngine.make(),
    ) {}

    static make(): FixRunner {
        return app.make(FixRunner.phpClass, () => new FixRunner());
    }

    async approve(fix: AgentFix, user: User): Promise<void> {
        if (fix.state !== 'needs_approval') {
            throw new CodedRuntimeException('This fix isn’t waiting for approval any more.');
        }
        const machine = (await fix.related<Machine>('machine')) as Machine;
        if (machine.workspace_id !== fix.workspace_id) {
            throw new CodedRuntimeException('This machine moved to another workspace.');
        }
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) throw new CodedRuntimeException(reason);
        const won = await AgentFix.query()
            .whereKey(fix.id)
            .where('state', 'needs_approval')
            .update({ state: 'running', decided_by: user.id, decided_at: now(), results: JSON.stringify([]) });
        if (won === 0) {
            throw new CodedRuntimeException('This fix isn’t waiting for approval any more.');
        }
        await fix.refresh();
        await Activity.record(fix.workspace_id, 'fix.approve', fix.title ?? 'A fix', (await fix.related<Machine>('machine')) as Machine, user, { fix: fix.id, steps: (fix.actions ?? []).length, agent: 'fixes', agent_name: 'Fixes agent' });
        try {
            await this.next(fix.id, user);
        } catch (e) {
            // Running with no step on the way could never be approved, declined or finished.
            await AgentFix.query().whereKey(fix.id).where('state', 'running').update({ state: 'failed', finished_at: now() });
            await fix.refresh();
            throw e;
        }
        await fix.refresh();
    }

    async decline(fix: AgentFix, user: User): Promise<void> {
        const won = await AgentFix.query()
            .whereKey(fix.id)
            .where('state', 'needs_approval')
            .update({ state: 'declined', decided_by: user.id, decided_at: now(), finished_at: now() });
        if (won === 0) {
            throw new CodedRuntimeException('This fix isn’t waiting for approval any more.');
        }
        await fix.refresh();
        await Activity.record(fix.workspace_id, 'fix.decline', fix.title ?? 'A fix', (await fix.related<Machine>('machine')) as Machine, user, { fix: fix.id, agent: 'fixes', agent_name: 'Fixes agent' });
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        const done = await transaction(async (): Promise<AgentFix | null> => {
            const fix = await AgentFix.query().lockForUpdate().find(job.agent_fix_id);
            if (fix === null || fix.state !== 'running') return null;
            const results: Result[] = [...(fix.results ?? [])];
            const i = results.findIndex((r) => isArr(r) && r.job === job.id);
            if (i === -1 || results[i].state !== 'running') return null;
            const resultBag = (isArr(job.result) ? job.result : {}) as Record<string, unknown>;
            const exit = resultBag.exit_code ?? null;
            const ok = job.state === 'succeeded' && (exit === null || toInt(exit) === 0);
            const error = isArr(job.error) ? (job.error as Record<string, unknown>) : null;
            results[i] = {
                ...results[i],
                state: ok ? 'succeeded' : 'failed',
                message: ok
                    ? 'Done'
                    : exit !== null && job.state === 'succeeded'
                      ? 'The command stopped with exit code ' + toInt(exit) + '.'
                      : error !== null && filled(error.message)
                        ? mbSubstr(toStr(error.message), 0, 300)
                        : 'It failed on the machine.',
                log: (Array.isArray(job.log) ? (job.log as unknown[]) : [])
                    .filter((l): l is string => typeof l === 'string')
                    .slice(-10)
                    .map((l) => mbSubstr(l, 0, 300)),
            };
            fix.results = results;
            const machine = (await fix.related<Machine>('machine')) as Machine;
            if (!ok) {
                await fix.forceFill({ state: 'failed', finished_at: now() }).save();
                await Activity.system(fix.workspace_id, 'fix.failed', fix.title ?? 'A fix', machine, { fix: fix.id, agent: 'fixes', agent_name: 'Fixes agent' });

                return null;
            }
            await fix.save();

            return fix;
        });
        // The next step goes out once this one is committed, so the gateway can see it.
        if (done !== null) {
            await this.next(done.id, await done.related<User | null>('decider'));
        }
    }

    /** Moves a fix on once the workflow one of its steps ran has finished. */
    async workflowFinished(run: WorkflowRun): Promise<void> {
        const agent = (isArr(run.agent) ? run.agent : {}) as Record<string, unknown>;
        const fixId = toInt(agent.fix ?? 0);
        if (fixId === 0 || !run.finished()) {
            return;
        }

        const done = await transaction(async (): Promise<AgentFix | null> => {
            const fix = await AgentFix.query().lockForUpdate().find(fixId);
            if (fix === null || fix.state !== 'running') return null;
            const results: Result[] = [...(fix.results ?? [])];
            const i = results.findIndex((r) => isArr(r) && r.run === run.id);
            if (i === -1 || results[i].state !== 'running') return null;

            const ok = run.state === 'succeeded';
            const failed = Object.values(isArr(run.steps) ? run.steps : {}).find((s) => isArr(s) && s.unhandled === true) as Record<string, unknown> | undefined;
            results[i] = {
                ...results[i],
                state: ok ? 'succeeded' : 'failed',
                message: ok ? 'Done' : run.state === 'cancelled' ? 'Its run was cancelled.' : 'The workflow failed: ' + mbSubstr(toStr(failed?.message ?? 'its run says why.'), 0, 300),
            };
            fix.results = results;

            if (!ok) {
                await fix.forceFill({ state: 'failed', finished_at: now() }).save();
                await Activity.system(fix.workspace_id, 'fix.failed', fix.title ?? 'A fix', (await fix.related<Machine>('machine')) as Machine, { fix: fix.id, agent: 'fixes', agent_name: 'Fixes agent' });

                return null;
            }
            await fix.save();

            return fix;
        });
        if (done !== null) {
            await this.next(done.id, await done.related<User | null>('decider'));
        }
    }

    /**
     * Starts the workflow a step names. The person who approved the fix
     * approved this step too, so an "ask" workflow doesn't ask again.
     */
    private async runWorkflow(fix: AgentFix, user: User, step: FixStep, results: Result[], machine: Machine): Promise<WorkflowRun | null> {
        const workflow = await Workflow.query().where('workspace_id', fix.workspace_id).find(toInt(step.workflow ?? 0));
        const data = Object.fromEntries(
            Object.entries({ machine_id: fix.machine_id, machine: machine.name, service_key: fix.service_key, service: fix.service_name, fix: fix.id }).filter(([, v]) => v !== null && v !== undefined),
        );
        const run =
            workflow === null
                ? null
                : await this.engine.start(workflow, 'manual', 'Asked by the Fixes agent', data, user, true, false, {
                      kind: 'fixes',
                      name: 'Fixes agent',
                      fix: fix.id,
                      reason: AgentRuns.reason(step.why !== '' ? step.why : fix.title),
                      approval: { state: 'approved', by: user.id, byName: user.name, at: (fix.decided_at ?? now()).toIso8601String() },
                  });
        if (run === null) {
            results.push({ state: 'failed', message: workflow === null ? 'That workflow is gone.' : 'It has run ' + Workflow.RUNS_PER_HOUR + ' times in the last hour, or the plan doesn’t include workflows.' });
            await fix.forceFill({ results, state: 'failed', finished_at: now() }).save();

            return null;
        }

        results.push({ state: 'running', run: run.id, workflow: run.workflow_id });
        await fix.forceFill({ results }).save();

        return run;
    }

    /**
     * Queues the fix's next step. The job is linked to the fix and recorded in its results
     * before it's sent, so a step that finishes at once still finds its fix.
     */
    private async next(fixId: number, user: User | null): Promise<void> {
        let sent: DaemonJob | null = null;
        let started: WorkflowRun | null = null;
        await DaemonJobQueue.afterCommit(() =>
            transaction(async () => {
                const fix = await AgentFix.query().lockForUpdate().find(fixId);
                if (fix === null || fix.state !== 'running') return;
                const results: Result[] = [...(fix.results ?? [])];
                if (results.some((r) => isArr(r) && r.state === 'running')) return;
                const i = results.length;
                const steps = fix.actions ?? [];
                const machine = (await fix.related<Machine>('machine')) as Machine;
                if (i >= steps.length) {
                    await fix.forceFill({ state: 'fixed', finished_at: now() }).save();
                    await Activity.system(fix.workspace_id, 'fix.done', fix.title ?? 'A fix', machine, { fix: fix.id, agent: 'fixes', agent_name: 'Fixes agent' });

                    return;
                }
                const step = (await FixActions.clean([steps[i]], machine))[0] ?? null;
                const workspace = (await fix.related<Workspace>('workspace')) as Workspace;
                const allowed = user !== null && (await workspace.allows(user, WorkspacePermission.ManageMachines)) && user.hasEnabledTwoFactorAuthentication();
                if (!allowed || step === null || machine.workspace_id !== fix.workspace_id) {
                    results.push({
                        state: 'failed',
                        message: !allowed
                            ? 'Whoever approved it can’t act on the machine any more.'
                            : step === null && isArr(steps[i]) && (steps[i] as Record<string, unknown>).type === 'workflow'
                              ? 'Agents may no longer run that workflow, or it has problems to fix first.'
                              : step === null
                                ? 'That service isn’t on the machine, or isn’t managed by ServerOS, any more.'
                              : 'The machine moved to another workspace.',
                    });
                    await fix.forceFill({ results, state: 'failed', finished_at: now() }).save();

                    return;
                }
                if (step.type === 'workflow') {
                    started = await this.runWorkflow(fix, user!, step, results, machine);

                    return;
                }

                const [kind, job] = FixActions.job(step as unknown as Record<string, unknown>);
                let record: DaemonJob;
                try {
                    // Recorded now, sent once this transaction commits.
                    record = await this.queue.queue(machine, user, kind, job, step.service);
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    results.push({ state: 'failed', message: e.message });
                    await fix.forceFill({ results, state: 'failed', finished_at: now() }).save();

                    return;
                }
                await record.forceFill({ agent_fix_id: fix.id }).save();
                results.push({ state: 'running', job: record.id });
                await fix.forceFill({ results }).save();
                sent = record;
            }),
        );
        // One the gateway refused is marked refused as it's sent: that step failed.
        const record = sent as DaemonJob | null;
        if (record !== null && record.state === 'refused') {
            await this.jobFinished(record);
        }
        // A workflow that finished as it started moves the fix on now its step is recorded.
        const run = started as WorkflowRun | null;
        if (run !== null && run.finished()) {
            await this.workflowFinished(run);
        }
    }
}
