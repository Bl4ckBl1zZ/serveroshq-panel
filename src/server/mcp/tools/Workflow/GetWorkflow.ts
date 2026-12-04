/** App\Mcp\Tools\Workflow\GetWorkflow (get_workflow). */
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

export class GetWorkflow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\GetWorkflow';

    name(): string {
        return 'get_workflow';
    }

    title(): string {
        return 'Get a workflow';
    }

    description(): string {
        return (
            'Returns one workflow as its editor shows it: name, description, whether it’s on, its trigger (event, label, in words), who its machine steps run as (runAs: whoever saved it last), next and last run, ' +
            '`graph` (nodes with id, kind, title, description, rules and position; edges with source, port and target: the exact shape update_workflow takes back), ' +
            '`steps` in the order a run reaches them, each in plain words (“Restart shop on web-1”) with where each port leads next and its problem if any (steps nothing leads to are marked connected: false), ' +
            '`problems` (what must be fixed before it can be turned on or run: the same warnings the editor marks), `hints` (things that would make a run fail but don’t block it, like a service that isn’t managed), `canTurnOn`, and its 10 latest runs. ' +
            'For a webhook trigger it says whether the URL exists, but never the URL itself: it’s a secret the person copies from the dashboard. get_workflow_reference explains kinds, ports and rules.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ workflow: Workflows.workflowSchema() }, ['workflow']);
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { workflow: ['required', Workflows.reference()] });

        return WorkflowView.full(await Workflows.find(context, data.workflow), context);
    }
}
