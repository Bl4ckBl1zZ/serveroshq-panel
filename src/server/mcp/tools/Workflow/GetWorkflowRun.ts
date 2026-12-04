/** App\Mcp\Tools\Workflow\GetWorkflowRun (get_workflow_run). */
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

export class GetWorkflowRun extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\GetWorkflowRun';

    name(): string {
        return 'get_workflow_run';
    }

    title(): string {
        return 'Get a workflow run';
    }

    description(): string {
        return (
            'Returns one run of a workflow, as its Runs view shows it: state (running, succeeded, failed or cancelled), what started it (kind, summary and the data the trigger carried), who ran it by hand, when it started and finished, why it failed (failedBecause), ' +
            'each step it reached in order with its state (pending, running, waiting, succeeded, failed, cancelled), its message, which port it left by, the machine jobs it is waiting on (ids for get_job), and until when a wait lasts; the steps it never reached (notReached); and the log, newest last (logs lines, default 100). ' +
            'A run waiting on a machine, a wait or a monitor check moves on by itself: call again to follow it.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                run: Workflows.runSchema(),
                workflow: Schema.string('Optional: the workflow it should belong to (id or name), as a check.', null, 120),
                logs: Schema.integer('How many log lines to return, newest last (0–' + WorkflowEngine.LOG_LIMIT + ', default 100).', 0, WorkflowEngine.LOG_LIMIT),
            },
            ['run'],
        );
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            run: ['required', 'integer', 'min:1'],
            workflow: ['sometimes', Workflows.reference()],
            logs: ['sometimes', 'integer', 'min:0', 'max:' + WorkflowEngine.LOG_LIMIT],
        });

        const workflow = data.workflow !== undefined && data.workflow !== null ? await Workflows.find(context, data.workflow) : null;
        const run = await Workflows.run(context, data.run, workflow);
        await run.load('user', 'workflow');
        const owner = await run.related<Workflow>('workflow');

        return {
            ...(await WorkflowView.run(run, context, true, Math.trunc(Number(data.logs ?? 100)))),
            workflow: { id: owner.id, name: owner.name },
        };
    }
}
