/** App\Mcp\Tools\Workflow\DeleteWorkflow (delete_workflow). */
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Workflows } from './Workflows';

export class DeleteWorkflow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\DeleteWorkflow';

    name(): string {
        return 'delete_workflow';
    }

    title(): string {
        return 'Delete a workflow';
    }

    description(): string {
        return 'Deletes a workflow and its run history, like Delete in its editor; a webhook URL it had stops working. To keep it and its runs, turn it off instead (update_workflow enabled false). Can’t be undone: ask the person first, then pass confirm set to the workflow’s name exactly.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                workflow: Workflows.workflowSchema(),
                confirm: Schema.confirm('the workflow’s name'),
            },
            ['workflow', 'confirm'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            workflow: ['required', Workflows.reference()],
            confirm: ['nullable', 'string', 'max:200'],
        });
        const workflow = await Workflows.find(context, data.workflow);
        Workflows.confirm(data, workflow, 'deletes it with its runs');

        const deleted = { id: workflow.id, name: workflow.name };
        await context.record('workflow.remove', workflow.name);
        await workflow.delete();

        return {
            deleted,
            note: `Deleted “${deleted.name}” and its runs.`,
        };
    }
}
