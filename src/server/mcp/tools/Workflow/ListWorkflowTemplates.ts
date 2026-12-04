/** App\Mcp\Tools\Workflow\ListWorkflowTemplates (list_workflow_templates). */
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { Workflows } from './Workflows';

export class ListWorkflowTemplates extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\ListWorkflowTemplates';

    name(): string {
        return 'list_workflow_templates';
    }

    title(): string {
        return 'List workflow templates';
    }

    description(): string {
        return (
            'Lists the templates a new workflow can start from, as the dashboard’s “New workflow” picker shows them: key (for create_workflow), name, what it does, and who it’s for (new to servers, developers, agencies, teams at scale, or everyone for “blank”). ' +
            'Templates are filled in with the workspace’s first machine, managed service, deployed app and monitor where they fit, and anything they can’t fill is listed as a problem to fix with update_workflow. `planAllows` says whether the plan includes workflows; `count` and `limit` how many the workspace has and may have.'
        );
    }

    async handle(context: McpContext, _args: Record<string, unknown>): Promise<Record<string, unknown>> {
        return {
            templates: WorkflowTemplates.list(),
            audiences: { ...WorkflowTemplates.AUDIENCES, everyone: 'Everyone' },
            planAllows: context.workspace.hasAutomations(),
            count: await context.workspace.workflows().count(),
            limit: Workflows.LIMIT,
        };
    }
}
