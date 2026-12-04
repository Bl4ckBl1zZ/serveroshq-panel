/** App\Mcp\Tools\Workflow\ListWorkflows (list_workflows). */
import { now } from '@/server/laravel/clock';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { phpTruthy } from '@/server/support/Ai/php';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { WorkflowView } from './WorkflowView';
import { WorkflowWords } from './WorkflowWords';
import { Workflows } from './Workflows';

export class ListWorkflows extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\ListWorkflows';

    name(): string {
        return 'list_workflows';
    }

    title(): string {
        return 'List workflows';
    }

    description(): string {
        return (
            'Lists the workspace’s workflows (automations: a trigger and steps), by name, like the Workflows page: id, name, description, whether it’s on (enabled), its trigger (the event, and in words like “Every day at 03:00 UTC” or “A monitor goes down: Shop”), how many steps, its last run (id, state, time), runs and failed runs in the last 7 days, and when it runs next (scheduled ones that are on). ' +
            '`planAllows` says whether the plan includes workflows (Pro or Scale). Use get_workflow for one workflow’s steps and problems, list_workflow_runs for its runs, and list_workflow_templates to start a new one.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            enabled: Schema.boolean('Only workflows that are on (true) or off (false). Leave out for all.'),
            trigger: Schema.string('Only workflows started by this event (like “schedule”, “webhook”, “monitor.down”).', null, 40),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            enabled: ['sometimes', 'boolean'],
            trigger: ['sometimes', 'string', 'max:40'],
        });

        const workspace = context.workspace;
        const workflows = (await workspace.workflows().orderBy('name').get()) as Workflow[];
        const runs = new Map<number, WorkflowRun[]>();
        if (workflows.length > 0) {
            const found = (await WorkflowRun.query()
                .whereIn('workflow_id', workflows.map((w) => w.id))
                .where('started_at', '>=', now().subDays(7))
                .select('id', 'workflow_id', 'state', 'started_at')
                .get()) as WorkflowRun[];
            for (const run of found) runs.set(run.workflow_id, [...(runs.get(run.workflow_id) ?? []), run]);
        }
        const words = await WorkflowWords.for(workspace);

        // PHP's where() on a collection compares loosely: enabled true matches 1, "1" and true.
        const shown = workflows
            .filter((w) => data.enabled === undefined || data.enabled === null || phpTruthy(w.enabled) === phpTruthy(data.enabled))
            .filter((w) => data.trigger === undefined || data.trigger === null || w.trigger === data.trigger);

        return {
            workflows: shown.map((w) => WorkflowView.row(w, runs.get(w.id) ?? [], words, context)),
            count: shown.length,
            total: workflows.length,
            limit: Workflows.LIMIT,
            planAllows: workspace.hasAutomations(),
            url: context.url('/workflows'),
        };
    }
}
