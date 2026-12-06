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
const isExternal = (member: string): boolean => ServiceGroup.parse(member)?.type === 'external';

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
            add_external_services: ['sometimes', 'array', 'list', 'max:500'],
            'add_external_services.*': [ServiceWork.reference()],
            remove_external_services: ['sometimes', 'array', 'list', 'max:500'],
            'remove_external_services.*': [ServiceWork.reference()],
        } as never);
        const fields = ['name', 'services', 'add', 'remove', 'parent', 'external_services', 'add_external_services', 'remove_external_services'];
        if (!fields.some((field) => given(data, field))) {
            throw new ToolError('Nothing to change: pass name, services, add, remove, external_services, add_external_services, remove_external_services or parent.');
        }

        const machine = await ServiceGroups.machineFor(context, data, given(data, 'services') || given(data, 'add') || given(data, 'remove'));
        const group = await ServiceGroups.find(context, data.group);
        const parent = await ServiceGroups.parentFor(context, group, data.parent);
        const parentBefore = ServiceGroup.parentOf(await ServiceGroups.of(context), group.id);
        let members = group.memberServices();
        if (machine !== null) {
            const onMachine = (member: string): boolean => ServiceGroup.machineOf(member) === machine.id;
            if (given(data, 'services')) members = [...members.filter((m) => !onMachine(m)), ...(await ServiceGroups.members(context, machine, data.services as unknown[]))];
            if (given(data, 'add')) members = [...members, ...(await ServiceGroups.members(context, machine, data.add as unknown[]))];
            for (const reference of (given(data, 'remove') ? (data.remove as unknown[]) : [])) {
                const drop = await this.membersOf(context, machine, members, String(reference));
                members = members.filter((member) => !drop.includes(member));
            }
        }
        if (given(data, 'external_services')) members = [...members.filter((m) => !isExternal(m)), ...(await ServiceGroups.externals(context, data.external_services as unknown[]))];
        if (given(data, 'add_external_services')) members = [...members, ...(await ServiceGroups.externals(context, data.add_external_services as unknown[]))];
        if (given(data, 'remove_external_services')) {
            const drop = await ServiceGroups.externals(context, data.remove_external_services as unknown[]);
            members = members.filter((member) => !drop.includes(member));
        }
        members = [...new Set(members)];
        const moved = await ServiceGroups.losing(context, group, members);
        const before = { name: group.name, services: group.memberServices() };

        await ServiceGroup.put(context.workspace, group, given(data, 'name') ? phpTrim(String(data.name)) : group.name, members, parent);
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
            group: await ServiceGroups.present(context, (await group.fresh()) ?? group),
            before,
            movedFrom: moved,
        };
    }

    /** What `reference` names among the members on `machine`: a key listed under missing, or a service there. */
    private async membersOf(context: McpContext, machine: Machine, members: string[], reference: string): Promise<string[]> {
        const ref = phpTrim(reference);
        if (members.includes(ref) && ServiceGroup.machineOf(ref) === machine.id) return [ref];
        if (members.includes(ServiceGroup.serviceRef(machine.id, ref))) return [ServiceGroup.serviceRef(machine.id, ref)];
        const service = await context.service(machine, reference);

        return [ServiceGroup.serviceRef(machine.id, String(service.key)), ServiceGroup.serviceRef(machine.id, ServiceWork.memberKey(service))];
    }
}
