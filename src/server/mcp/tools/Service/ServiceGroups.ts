/**
 * App\Mcp\Tools\Service\ServiceGroups (app/Mcp/Tools/Service/ServiceGroups.php): a machine's
 * service groups for the group tools: finding one, what it holds, and how it's shown.
 */
import type { Machine } from '@/server/models/Machine';
import type { ServiceGroup } from '@/server/models/ServiceGroup';
import { Storage } from '@/server/storage';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class ServiceGroups {
    static readonly phpClass = 'App\\Mcp\\Tools\\Service\\ServiceGroups';

    static of(machine: Machine): Promise<ServiceGroup[]> {
        return machine.serviceGroups().orderBy('name').get();
    }

    static async find(machine: Machine, reference: unknown): Promise<ServiceGroup> {
        const ref = phpTrim(String(reference ?? ''));
        if (ref === '') throw new ToolError('Say which group: its id or name. list_service_groups shows them.');
        const groups = await ServiceGroups.of(machine);
        if (/^\d+$/.test(ref)) {
            const group = groups.find((g) => g.id === Number(ref));
            if (group !== undefined) return group;
        }
        const matches = groups.filter((g) => g.name.toLowerCase() === ref.toLowerCase());
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several groups on ${machine.name} are called “${ref}”: ${matches.map((g) => `#${g.id}`).join(', ')}. Use the id.`);
        }

        throw new ToolError(`No service group “${ref}” on ${machine.name}.` + (groups.length === 0 ? ' It has none yet.' : ` It has: ${groups.map((g) => g.name).join(', ')}.`));
    }

    static holds(group: ServiceGroup, service: Bag): boolean {
        const members = group.services ?? [];

        return members.includes(service.key as string) || members.includes(ServiceWork.memberKey(service));
    }

    static containing(groups: ServiceGroup[], service: Bag): ServiceGroup | null {
        return groups.find((group) => ServiceGroups.holds(group, service)) ?? null;
    }

    static async members(context: McpContext, machine: Machine, references: unknown[]): Promise<string[]> {
        const keys: string[] = [];
        for (const reference of references) keys.push(ServiceWork.memberKey(await context.service(machine, reference)));

        return [...new Set(keys)];
    }

    static async present(context: McpContext, machine: Machine, group: ServiceGroup): Promise<Bag> {
        const services: Bag[] = [];
        for (const s of await context.services(machine)) services.push(await context.describeService(machine, s));
        const inside = services.filter((s) => ServiceGroups.holds(group, s));
        const found = inside.flatMap((s) => [String(s.key), ServiceWork.memberKey(s)]);

        return {
            id: group.id,
            name: group.name,
            machine: { id: machine.id, name: machine.name },
            icon: group.icon_path === null || group.icon_path === undefined ? null : Storage.disk('public').url(group.icon_path),
            services: inside.map((s) => ({ key: s.key, name: s.display, status: s.status ?? 'unknown' })),
            missing: group.memberServices().filter((key) => !found.includes(key)),
            url: context.url(`/machines/${machine.id}`),
        };
    }

    static rules(creating: boolean): Record<string, unknown[]> {
        return {
            machine: ['required', ServiceWork.reference()],
            name: [creating ? 'required' : 'sometimes', 'string', 'max:60', 'regex:/\\S/'],
            services: ['sometimes', 'array', 'list', 'max:500'],
            'services.*': ['string', 'max:300'],
        };
    }

    static async losing(machine: Machine, group: ServiceGroup | null, members: string[]): Promise<{ id: number; name: string; services: string[] }[]> {
        return (await ServiceGroups.of(machine))
            .filter((other) => other.id !== (group?.id ?? null))
            .map((other) => ({ id: other.id, name: other.name, services: (other.services ?? []).filter((key) => members.includes(key)) }))
            .filter((other) => other.services.length > 0);
    }
}
