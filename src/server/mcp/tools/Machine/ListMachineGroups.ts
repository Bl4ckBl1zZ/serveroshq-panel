/** App\Mcp\Tools\Machine\ListMachineGroups (app/Mcp/Tools/Machine/ListMachineGroups.php). */
import { MachineGroups } from './MachineGroups';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

export class ListMachineGroups extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListMachineGroups';

    name(): string {
        return "list_machine_groups";
    }

    title(): string {
        return "List machine groups";
    }

    description(): string {
        return "Deprecated: machine groups are tags now, use the tag tools (list_tags, tag_resources). Lists the workspace’s tags that are on machines, as groups: each with its id, name, the policy its machines follow and its machines (id, name, environment, status), and how many machines have no tag.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, _args: Record<string, unknown>): Promise<ToolResult> {
        const tags = await context.workspace.tags().whereHas('machines').get();
        const groups: Record<string, unknown>[] = [];
        for (const tag of tags) groups.push(await MachineGroups.present(tag, context));

        return {
            groups,
            ungroupedMachines: await context.workspace.machines().whereDoesntHave('tags').count(),
            url: context.url('/settings/tags'),
            deprecated: 'Machine groups are tags now. Use list_tags.',
        };
    }
}
