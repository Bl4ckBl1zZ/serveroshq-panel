/**
 * app/Console/Commands/TickWorkflows.php: `workflows:tick`. Starts scheduled workflows that are
 * due and moves running ones on; with --prune, also deletes runs older than 30 days.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSchedule } from '@/server/support/Workflows/WorkflowSchedule';

export const signature = 'workflows:tick {--prune : Also delete runs older than 30 days}';

export const description = 'Start scheduled workflows and move running ones on';

export async function handle(cmd: CommandContext): Promise<number> {
    const engine = WorkflowEngine.make();
    let started = 0;
    const due = await Workflow.query().with('workspace').where('enabled', true).where('trigger', 'schedule').where('next_run_at', '<=', now()).limit(200).get();
    for (const workflow of due) {
        await workflow.forceFill({ next_run_at: WorkflowSchedule.next(workflow.triggerRules()) }).save();
        if ((await engine.start(workflow, 'schedule', 'On schedule')) !== null) {
            started++;
        }
    }

    const moved = await engine.tick();
    await AgentRuns.make().expire();
    cmd.info(`Started ${started}, moved ${moved}.`);

    if (cmd.option('prune')) {
        const deleted = await WorkflowRun.query().where('started_at', '<', now().subDays(WorkflowRun.KEEP_DAYS)).delete();
        cmd.info(`Deleted ${deleted} old runs.`);
    }

    return Command.SUCCESS;
}
