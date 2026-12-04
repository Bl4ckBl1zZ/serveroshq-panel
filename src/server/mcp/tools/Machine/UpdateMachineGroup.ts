/** App\Mcp\Tools\Machine\UpdateMachineGroup (app/Mcp/Tools/Machine/UpdateMachineGroup.php). */
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Tags } from '@/server/support/Tags/Tags';
import { ToolError } from '../../ToolError';
import { MachineGroups } from './MachineGroups';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const isSet = (data: Record<string, unknown>, key: string): boolean => data[key] !== undefined && data[key] !== null;

export class UpdateMachineGroup extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\UpdateMachineGroup';

    name(): string {
        return "update_machine_group";
    }

    title(): string {
        return "Change a machine group";
    }

    description(): string {
        return "Deprecated: machine groups are tags now, use the tag tools (list_tags, tag_resources). Renames a tag and/or changes which machines have it. machines replaces the whole membership (an empty list empties it); add and remove change it a few at a time (applied after machines, if both are given). policy gives that policy a rule for the tag (or \"default\" takes the rules off). Leave out what shouldn’t change. A machine can have many tags, so nothing moves out of another group.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"group": {"type": "string", "description": "The group: its id or name (the tag’s).", "maxLength": 120}, "name": {"type": "string", "description": "A new name for it (up to 60 characters).", "maxLength": 60}, "machines": {"type": "array", "items": {"type": "string", "description": "A machine: its id or name.", "maxLength": 120}, "description": "Exactly the machines it should have.", "maxItems": 500}, "add": {"type": "array", "items": {"type": "string", "description": "A machine: its id or name.", "maxLength": 120}, "description": "Machines to put in it.", "maxItems": 500}, "remove": {"type": "array", "items": {"type": "string", "description": "A machine: its id or name.", "maxLength": 120}, "description": "Machines to take out of it.", "maxItems": 500}, "policy": {"type": "string", "description": "The machine policy its machines follow (unless one picked its own): an id or name from list_machine_policies, or \"default\" to follow the workspace’s default.", "maxLength": 60}}, "additionalProperties": false, "required": ["group"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(ServerWork.trimmed(args, 'name'), {
            group: ['required', ServerWork.reference()],
            name: ['sometimes', 'required', 'string', 'max:60'],
            machines: ['sometimes', 'array', 'list', 'max:500'],
            'machines.*': [ServerWork.reference()],
            add: ['sometimes', 'array', 'list', 'max:500'],
            'add.*': [ServerWork.reference()],
            remove: ['sometimes', 'array', 'list', 'max:500'],
            'remove.*': [ServerWork.reference()],
            policy: ['sometimes', 'nullable'],
        });
        if (!isSet(data, 'name') && !isSet(data, 'machines') && !isSet(data, 'add') && !isSet(data, 'remove') && !Object.hasOwn(data, 'policy')) {
            throw new ToolError('Give a new name, machines, add, remove or policy: there’s nothing to change.');
        }

        const tag = await MachineGroups.find(context, data.group);
        const current = (await tag.machines().pluck<number>('machines.id')).map(Number);
        const listed = isSet(data, 'machines') ? (await MachineGroups.machines(context, data.machines as unknown[])).map((m) => m.id) : current;
        const added = (await MachineGroups.machines(context, (data.add as unknown[] | undefined) ?? [])).map((m) => m.id);
        const removed = (await MachineGroups.machines(context, (data.remove as unknown[] | undefined) ?? [])).map((m) => m.id);
        const ids = [...new Set([...listed, ...added])].filter((id) => !removed.includes(id));

        const before = tag.name;
        const renamed = isSet(data, 'name') && (await Tags.update(tag, { name: data.name })).length > 0;
        const policyBefore = (await MachineGroups.policyOf(tag))?.id ?? null;
        const policy = Object.hasOwn(data, 'policy') ? await MachineGroups.policy(context, data.policy) : false;
        await MachineGroups.save(context, tag, ids, policy);

        const sorted = (list: number[]) => JSON.stringify([...list].map(Number).sort((a, b) => a - b));
        const regrouped = sorted(current) !== sorted(ids);
        const repolicied = policy !== false && policy !== policyBefore;
        if (renamed) {
            await context.record('tag.update', tag.name, null, { from: before });
        }
        if (regrouped) {
            const changed = [...current.filter((id) => !ids.includes(id)), ...ids.filter((id) => !current.includes(id))];
            await context.record('tags.assign', null, null, { type: 'machine', count: changed.length });
        }
        if (!renamed && !regrouped && !repolicied) {
            AuditContext.nothingChanged();
        }

        return {
            group: await MachineGroups.present(await tag.refresh(), context),
            moved: [],
            removed: current.filter((id) => !ids.includes(id)).length,
            deprecated: 'Machine groups are tags now. Use update_tag, tag_resources and untag_resources.',
        };
    }
}
