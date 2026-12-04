/** App\Mcp\Tools\Workflow\GetWorkflowReference (get_workflow_reference). */
import { WorkflowInputs } from '@/server/support/Workflows/WorkflowInputs';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { WorkflowReference } from './WorkflowReference';

export class GetWorkflowReference extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\GetWorkflowReference';

    name(): string {
        return 'get_workflow_reference';
    }

    title(): string {
        return 'How workflows are built';
    }

    description(): string {
        return (
            'Read this before writing a graph for update_workflow. Returns the graph format (nodes, edges, ports, how a run follows them), every trigger event with its filter rules and the data it carries, every step kind with its ports and rules (type, required, allowed values, defaults, and where “@trigger” or “@all” may be used), the If step’s conditions, the {{placeholders}} alerts, requests and commands can use, the limits, and a small complete example graph. ' +
            '`choices` (unless include_choices is false) lists what this workspace’s steps can point at, as the editor’s menus do: machines (id, name, services with key, name, managed and container, and the apps deployed there by name) monitors (id, name), and projects (id, name, environments with id, name and source: the environment each was copied from).'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            include_choices: Schema.boolean('Include this workspace’s machines, services, deployed apps and monitors (default true).'),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { include_choices: ['sometimes', 'boolean'] });

        return {
            ...WorkflowReference.all(),
            choices: (data.include_choices ?? true) ? await WorkflowInputs.options(context.workspace) : null,
        };
    }
}
