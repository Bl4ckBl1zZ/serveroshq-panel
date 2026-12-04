/** App\Mcp\Tools\Machine\DeleteMachineGroup (app/Mcp/Tools/Machine/DeleteMachineGroup.php). */
import { Tags } from '@/server/support/Tags/Tags';
import { MachineGroups } from './MachineGroups';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class DeleteMachineGroup extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\DeleteMachineGroup';

    name(): string {
        return "delete_machine_group";
    }

    title(): string {
        return "Delete a machine group";
    }

    description(): string {
        return "Deprecated: machine groups are tags now, use the tag tools (list_tags, tag_resources). Deletes the tag. Its machines and projects stay, without it; nothing on the machines changes. Ask the person before deleting, then pass confirm set to the group’s name exactly.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"group": {"type": "string", "description": "The group: its id or name (the tag’s).", "maxLength": 120}, "confirm": {"type": "string", "description": "Type the group’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}}, "additionalProperties": false, "required": ["group", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { group: ['required', ServerWork.reference()], confirm: ['nullable', 'string', 'max:200'] });
        const tag = await MachineGroups.find(context, data.group);
        ServerWork.confirm(data, tag.name, 'group');

        const machines = await tag.machines().count();
        await Tags.delete(tag);
        await context.record('tag.delete', tag.name);

        return { deleted: { id: tag.id, name: tag.name }, machinesUngrouped: machines, deprecated: 'Machine groups are tags now. Use delete_tag.' };
    }
}
