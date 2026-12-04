/** App\Mcp\Tools\Machine\CreateMachineGroup (app/Mcp/Tools/Machine/CreateMachineGroup.php). */
import { Tags } from '@/server/support/Tags/Tags';
import { MachineGroups } from './MachineGroups';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class CreateMachineGroup extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\CreateMachineGroup';

    name(): string {
        return "create_machine_group";
    }

    title(): string {
        return "Create a machine group";
    }

    description(): string {
        return "Deprecated: machine groups are tags now, use the tag tools (list_tags, tag_resources). Creates a tag with this name and puts it on the machines given (ids or names; may be empty). Give policy (a machine policy’s id or name) to give that policy a rule for the tag, so its machines follow it unless one picked its own. Returns the group with its id, which is the tag’s id.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"name": {"type": "string", "description": "The group’s name.", "maxLength": 60}, "machines": {"type": "array", "items": {"type": "string", "description": "A machine: its id or name.", "maxLength": 120}, "description": "The machines to put in it.", "maxItems": 500}, "policy": {"type": "string", "description": "The machine policy its machines follow: an id or name from list_machine_policies. Leave it out for the workspace’s default.", "maxLength": 60}}, "additionalProperties": false, "required": ["name"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(ServerWork.trimmed(args, 'name'), {
            name: ['required', 'string', 'max:60'],
            machines: ['sometimes', 'array', 'list', 'max:500'],
            'machines.*': [ServerWork.reference()],
            policy: ['sometimes', 'nullable'],
        });

        const machines = await MachineGroups.machines(context, (data.machines as unknown[] | undefined) ?? []);
        const tag = await Tags.create(context.workspace, String(data.name));
        const policy = await MachineGroups.policy(context, data.policy ?? null);
        await MachineGroups.save(context, tag, machines.map((m) => m.id), policy);
        await context.record('tag.create', tag.name);

        return { group: await MachineGroups.present(tag, context), moved: [], deprecated: 'Machine groups are tags now. Use create_tag and tag_resources.' };
    }
}
