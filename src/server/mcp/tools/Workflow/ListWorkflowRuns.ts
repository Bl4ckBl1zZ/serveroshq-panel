/** App\Mcp\Tools\Workflow\ListWorkflowRuns (list_workflow_runs). */
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

const STATES = ['approval', 'running', 'succeeded', 'failed', 'cancelled'];

export class ListWorkflowRuns extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\ListWorkflowRuns';

    name(): string {
        return 'list_workflow_runs';
    }

    title(): string {
        return 'List workflow runs';
    }

    description(): string {
        return (
            'Lists runs newest first: of one workflow (its Runs view), or of every workflow in the workspace when workflow is left out. Each has its id (for get_workflow_run), the workflow, state (approval: an agent’s run waiting for a person to approve it; running, succeeded, failed or cancelled), what started it (kind: manual, schedule, webhook or the event; and a summary), who ran it by hand, start and finish times, seconds, and for failed runs the step message that failed it. ' +
            'Filter by state; page with before (a run id: only older runs). Runs are kept ' +
            WorkflowRun.KEEP_DAYS +
            ' days.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            workflow: Schema.string('The workflow (id or name). Leave out for every workflow’s runs.', null, 120),
            state: Schema.string('Only runs in this state.', STATES),
            before: Schema.integer('Only runs older than this run id (for the next page).', 1),
            limit: Schema.integer('How many (1–50, default 20).', 1, 50),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            workflow: ['sometimes', Workflows.reference()],
            state: ['sometimes', 'string', 'in:' + STATES.join(',')],
            before: ['sometimes', 'integer', 'min:1'],
            limit: ['sometimes', 'integer', 'min:1', 'max:50'],
        });
        const limit = Math.trunc(Number(data.limit ?? 20));
        const workflow = data.workflow !== undefined && data.workflow !== null ? await Workflows.find(context, data.workflow) : null;
        const names = new Map<number, string>();
        for (const w of await Workflows.query(context).select('id', 'name').get()) names.set(w.id, w.name);

        const query = WorkflowRun.query().with('user');
        if (workflow) query.where('workflow_id', workflow.id);
        else query.whereIn('workflow_id', [...names.keys()]);
        if (data.state !== undefined && data.state !== null) query.where('state', data.state);
        if (data.before !== undefined && data.before !== null) query.where('id', '<', data.before);
        const found = (await query.latest('id').limit(limit + 1).get()) as WorkflowRun[];
        const more = found.length > limit;
        const runs = found.slice(0, limit);

        return {
            workflow: workflow ? { id: workflow.id, name: workflow.name } : null,
            runs: await Promise.all(
                runs.map(async (r) => ({
                    ...(await WorkflowView.run(r, context, false)),
                    workflow: names.get(r.workflow_id) ?? null,
                })),
            ),
            more,
            nextBefore: more ? (runs[runs.length - 1]?.id ?? null) : null,
        };
    }
}
