/**
 * App\Support\Workflows\AgentUndo (app/Support/Workflows/AgentUndo.php).
 *
 * Undo for what an agent's run did, only where going back is well defined:
 * a stop starts again, a start stops again, a release or redeploy goes back
 * to the version before it, and a step that had a snapshot taken first can
 * put that snapshot back.
 */
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { isArr, toInt } from '@/server/support/Ai/php';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { AgentRuns } from './AgentRuns';
import { ReleaseSpec } from './ReleaseSpec';
import { WorkflowEngine } from './WorkflowEngine';
import { WorkflowSteps } from './WorkflowSteps';
import { WorkflowText } from './WorkflowText';

type Bag = Record<string, unknown>;
export type UndoOption = { node: string; title: string; kind: string; commit?: string };

function nodesOf(run: WorkflowRun): Bag[] {
    const graph = (isArr(run.graph) ? run.graph : {}) as Bag;
    const nodes = graph.nodes;
    return (Array.isArray(nodes) ? nodes : isArr(nodes) ? Object.values(nodes) : []).filter((n): n is Bag => isArr(n));
}

function stepsOf(run: WorkflowRun): Record<string, Bag> {
    return (isArr(run.steps) && !Array.isArray(run.steps) ? run.steps : {}) as Record<string, Bag>;
}

function triggerData(run: WorkflowRun): Bag {
    const trigger = (isArr(run.trigger) ? run.trigger : {}) as Bag;
    return (isArr(trigger.data) ? trigger.data : {}) as Bag;
}

export class AgentUndo {
    static readonly phpClass = 'App\\Support\\Workflows\\AgentUndo';
    static readonly KEY = 'App\\Support\\Workflows\\AgentUndo';
    static readonly KINDS = ['start', 'stop', 'rollback', 'redeploy', 'restore'];

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly backups: BackupRunner = BackupRunner.make(),
        private readonly versions: AppVersions = AppVersions.make(),
    ) {}

    /** app(AgentUndo::class). */
    static make(): AgentUndo {
        return app.make<AgentUndo>(AgentUndo.KEY, () => new AgentUndo());
    }

    /** What can be undone, step by step. Async where PHP isn't: a redeploy looks up its job. */
    static async options(run: WorkflowRun): Promise<UndoOption[]> {
        if (!isArr(run.agent) || run.state === AgentRuns.STATE) {
            return [];
        }

        const out: UndoOption[] = [];
        const steps = stepsOf(run);
        for (const node of nodesOf(run)) {
            const id = String(node.id);
            const step = steps[id] ?? null;
            if (!isArr(step) || Array.isArray(step)) {
                continue;
            }
            const title = typeof node.title === 'string' && node.title !== '' ? node.title : WorkflowText.kindLabel(String(node.kind));
            const undone = Array.isArray(step.undone) ? step.undone : [];
            for (const option of await AgentUndo.forStep(node, step)) {
                if (!undone.includes(option.kind)) {
                    out.push({ node: id, title, ...option });
                }
            }
        }

        return out;
    }

    private static async forStep(node: Bag, step: Bag): Promise<{ kind: string; commit?: string }[]> {
        const options: { kind: string; commit?: string }[] = [];
        const did = step.state === 'succeeded';
        if (did && (node.kind === 'stop' || node.kind === 'start')) {
            options.push({ kind: node.kind === 'stop' ? 'start' : 'stop' });
        }
        if (did && node.kind === 'release' && typeof step.rollbackTo === 'string' && !step.rolledBack) {
            options.push({ kind: 'rollback', commit: step.rollbackTo.slice(0, 7) });
        }
        if (did && node.kind === 'redeploy') {
            const before = await AgentUndo.redeployedFrom(step);
            if (before !== null) options.push({ kind: 'redeploy', commit: before.slice(0, 7) });
        }
        // A snapshot is the data as it was before the step, whatever the step did after.
        if (Number.isInteger(step.snapshot) && (step.state === 'succeeded' || step.state === 'failed')) {
            options.push({ kind: 'restore' });
        }

        return options;
    }

    private static async redeployedFrom(step: Bag): Promise<string | null> {
        const before = typeof step.app === 'string' ? (step.before ?? null) : null;
        const jobs = Array.isArray(step.jobs) ? step.jobs : [];
        const job = await DaemonJob.query().find(String(jobs[0] ?? ''));
        const command = (isArr(job?.command) ? job.command : {}) as Bag;
        const after = isArr(command.job) ? (command.job.commit ?? null) : null;

        return typeof before === 'string' && typeof after === 'string' && before !== after ? before : null;
    }

    async undo(run: WorkflowRun, nodeId: string, kind: string, user: User): Promise<DaemonJob> {
        const option = (await AgentUndo.options(run)).find((o) => o.node === nodeId && o.kind === kind);
        const node = nodesOf(run).find((n) => n.id === nodeId);
        if (option === undefined || node === undefined) {
            throw new RuntimeException('That can’t be undone, or it was undone already.');
        }
        const step = stepsOf(run)[nodeId];
        const rules = (isArr(node.rules) ? node.rules : {}) as Bag;
        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');

        let job: DaemonJob;
        switch (kind) {
            case 'start':
            case 'stop':
                job = await this.serviceAction(run, workflow, rules, kind, user);
                break;
            case 'rollback':
                job = await this.release(run, workflow, workspace, rules, String(step.rollbackTo), user);
                break;
            case 'redeploy':
                job = await this.versions.rollback(await this.machine(run, workflow, rules), user, String(step.app), String(step.before), false);
                break;
            case 'restore':
                job = await this.restore(workspace, toInt(step.snapshot), user);
                break;
            default:
                throw new RuntimeException('That can’t be undone.');
        }

        const steps = { ...stepsOf(run) };
        const undone = Array.isArray(steps[nodeId].undone) ? (steps[nodeId].undone as string[]) : [];
        steps[nodeId] = { ...steps[nodeId], undone: [...undone, kind] };
        if (kind === 'rollback') {
            steps[nodeId].rolledBack = true;
        }
        run.steps = steps as WorkflowRun['steps'];
        await run.save();
        const machine = await job.related<Machine | null>('machine');
        await Activity.record(workspace, 'workflow.undo', workflow.name, machine, user, { run: run.id, step: option.title, undo: kind, ...AgentRuns.meta(AgentRuns.of(run)) });

        return job;
    }

    private async serviceAction(run: WorkflowRun, workflow: Workflow, rules: Bag, action: string, user: User): Promise<DaemonJob> {
        const machine = await this.machine(run, workflow, rules);
        const key = this.service(run, rules);

        return this.queue.queue(machine, user, 'service_action', { type: 'service_action', service: key, action }, key);
    }

    private async release(run: WorkflowRun, workflow: Workflow, workspace: Workspace, rules: Bag, commit: string, user: User): Promise<DaemonJob> {
        const machine = await this.machine(run, workflow, rules);
        const reason = await this.queue.unavailable(machine, 'release');
        if (reason !== null) {
            throw new RuntimeException(reason);
        }

        return this.queue.queue(machine, user, 'release', await ReleaseSpec.job(workspace, rules, commit), this.service(run, rules), WorkflowEngine.JOB_TIMEOUT_MINUTES * 60 - 60);
    }

    private async restore(workspace: Workspace, backupId: number, user: User): Promise<DaemonJob> {
        const machineIds = (await workspace.machines().pluck('id')).map((id) => toInt(id));
        const backup = machineIds.length === 0 ? null : await Backup.query().whereIn('machine_id', machineIds).find(backupId);
        if (backup === null) {
            throw new RuntimeException('That snapshot is gone.');
        }

        return this.backups.restore(backup, user);
    }

    private async machine(run: WorkflowRun, workflow: Workflow, rules: Bag): Promise<Machine> {
        const id = (rules.machine_id ?? null) === WorkflowSteps.FROM_TRIGGER ? (triggerData(run).machine_id ?? null) : (rules.machine_id ?? null);
        const machine = await Machine.query().where('workspace_id', workflow.workspace_id).find(toInt(id));
        if (machine === null) {
            throw new RuntimeException('That machine is gone.');
        }

        return machine;
    }

    private service(run: WorkflowRun, rules: Bag): string {
        const key = (rules.service ?? null) === WorkflowSteps.FROM_TRIGGER ? (triggerData(run).service_key ?? null) : (rules.service ?? null);
        if (typeof key !== 'string' || key === '') {
            throw new RuntimeException('That service is gone.');
        }

        return key;
    }
}
