/** App\Mcp\Tools\Service\UpdateServiceGroup (update_service_group). */
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const given = (data: Bag, key: string): boolean => data[key] !== undefined && data[key] !== null;
const sorted = (list: string[]): string => JSON.stringify([...list].sort());

export class UpdateServiceGroup extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\UpdateServiceGroup';
    protected readonly toolName = 'update_service_group';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            ...ServiceGroups.rules(false),
            group: ['required', ServiceWork.reference()],
            add: ['sometimes', 'array', 'list', 'max:500'],
            'add.*': ['string', 'max:300'],
            remove: ['sometimes', 'array', 'list', 'max:500'],
            'remove.*': ['string', 'max:300'],
        } as never);
        if (!given(data, 'name') && !given(data, 'services') && !given(data, 'add') && !given(data, 'remove') && !given(data, 'parent')) {
            throw new ToolError('Nothing to change: pass name, services, add, remove or parent.');
        }

        const machine = await context.machine(data.machine);
        const group = await ServiceGroups.find(machine, data.group);
        const parent = await ServiceGroups.parentFor(machine, group, data.parent);
        const parentBefore = ServiceGroup.parentOf(await ServiceGroups.of(machine), group.id);
        let members = given(data, 'services') ? await ServiceGroups.members(context, machine, data.services as unknown[]) : group.memberServices();
        if (given(data, 'add')) members = [...members, ...(await ServiceGroups.members(context, machine, data.add as unknown[]))];
        for (const reference of (given(data, 'remove') ? (data.remove as unknown[]) : [])) {
            const drop = await this.keysOf(context, machine, members, String(reference));
            members = members.filter((key) => !drop.includes(key));
        }
        members = [...new Set(members)];
        const moved = await ServiceGroups.losing(machine, group, members);
        const before = { name: group.name, services: group.memberServices() };

        await ServiceGroup.put(machine, group, given(data, 'name') ? phpTrim(String(data.name)) : group.name, members, parent);
        const renamed = before.name !== group.name;
        const regrouped = sorted(before.services) !== sorted(members);
        const nested = parent !== undefined && (parent?.id ?? null) !== parentBefore;
        if (renamed || regrouped || nested) {
            const meta: Bag = {};
            if (renamed) meta.from = before.name;
            if (regrouped) meta.services = members.length;
            if (nested) meta.inside = parent?.name ?? '';
            await context.record('service_group.update', group.name, machine, meta);
        } else {
            AuditContext.nothingChanged();
        }

        return {
            group: await ServiceGroups.present(context, machine, (await group.fresh()) ?? group),
            before,
            movedFrom: moved,
        };
    }

    private async keysOf(context: McpContext, machine: Machine, members: string[], reference: string): Promise<string[]> {
        if (members.includes(phpTrim(reference))) return [phpTrim(reference)];
        const service = await context.service(machine, reference);

        return [String(service.key), ServiceWork.memberKey(service)];
    }
}
