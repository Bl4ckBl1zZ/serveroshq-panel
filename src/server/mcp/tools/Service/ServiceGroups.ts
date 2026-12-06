/**
 * App\Mcp\Tools\Service\ServiceGroups (app/Mcp/Tools/Service/ServiceGroups.php): the workspace's
 * service groups for the group tools: finding one, what it holds, and how it's shown. A group
 * holds services from any machine, external services and other groups; with a machine, the
 * tools show and change only the part on that machine.
 */
import { ExternalService } from '@/server/models/ExternalService';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { Storage } from '@/server/storage';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ExternalServiceRefs } from '../ExternalService/ExternalServiceRefs';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

/** A machine's services as the tools describe them, fetched once per call. */
export type Scans = Map<number, { machine: Machine; services: Bag[] }>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class ServiceGroups {
    static readonly phpClass = 'App\\Mcp\\Tools\\Service\\ServiceGroups';

    static of(context: McpContext): Promise<ServiceGroup[]> {
        return ServiceGroup.of(context.workspace);
    }

    static async find(context: McpContext, reference: unknown): Promise<ServiceGroup> {
        const ref = phpTrim(String(reference ?? ''));
        if (ref === '') throw new ToolError('Say which group: its id or name. list_service_groups shows them.');
        const groups = await ServiceGroups.of(context);
        if (/^\d+$/.test(ref)) {
            const group = groups.find((g) => g.id === Number(ref));
            if (group !== undefined) return group;
        }
        const matches = groups.filter((g) => g.name.toLowerCase() === ref.toLowerCase());
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several groups are called “${ref}”: ${matches.map((g) => `#${g.id}`).join(', ')}. Use the id.`);
        }

        throw new ToolError(`No service group “${ref}”.` + (groups.length === 0 ? ' The workspace has none yet.' : ` There are: ${groups.map((g) => g.name).join(', ')}.`));
    }

    /** Whether the group holds the service on `machine`, by key or as an app. */
    static holds(group: ServiceGroup, machine: Machine, service: Bag): boolean {
        const keys = group.servicesOn(machine.id);

        return keys.includes(service.key as string) || keys.includes(ServiceWork.memberKey(service));
    }

    static containing(groups: ServiceGroup[], machine: Machine, service: Bag): ServiceGroup | null {
        return groups.find((group) => ServiceGroups.holds(group, machine, service)) ?? null;
    }

    /** Services on `machine`, by key, name, label or app, as a group lists them. */
    static async members(context: McpContext, machine: Machine, references: unknown[]): Promise<string[]> {
        const members: string[] = [];
        for (const reference of references) members.push(ServiceGroup.serviceRef(machine.id, ServiceWork.memberKey(await context.service(machine, reference))));

        return [...new Set(members)];
    }

    /** External services, by id or name, as a group lists them. */
    static async externals(context: McpContext, references: unknown[]): Promise<string[]> {
        const members: string[] = [];
        for (const reference of references) members.push(ServiceGroup.externalRef((await ExternalServiceRefs.find(context, reference)).id));

        return [...new Set(members)];
    }

    /**
     * The group `reference` names, for a group to sit inside: undefined when not given (it stays
     * where it is), null for an empty string (the top). Never the group itself or one inside it.
     */
    static async parentFor(context: McpContext, group: ServiceGroup | null, reference: unknown): Promise<ServiceGroup | null | undefined> {
        if (reference === undefined || reference === null) return undefined;
        if (phpTrim(String(reference)) === '') return null;
        const parent = await ServiceGroups.find(context, reference);
        if (group !== null && !ServiceGroup.canNest(await ServiceGroups.of(context), group.id, parent.id)) {
            throw new ToolError(`“${group.name}” can’t go inside “${parent.name}”: a group can’t sit inside itself or a group inside it.`);
        }

        return parent;
    }

    /** The described services of the machines the groups hold services on (or just `machine`). */
    static async scan(context: McpContext, groups: ServiceGroup[], machine: Machine | null = null): Promise<Scans> {
        const ids = machine !== null ? [machine.id] : [...new Set(groups.flatMap((g) => (g.services ?? []).map(ServiceGroup.machineOf).filter((id): id is number => id !== null)))];
        const machines = machine !== null ? [machine] : ids.length === 0 ? [] : await context.workspace.machines().whereIn('id', ids).get();
        const scans: Scans = new Map();
        for (const m of machines) {
            const services: Bag[] = [];
            for (const s of await context.services(m)) services.push(await context.describeService(m, s));
            scans.set(m.id, { machine: m, services });
        }

        return scans;
    }

    /**
     * How the tools show a group. With `machine`, only the part on that machine: its services
     * there, the shown groups inside it, and `missing` as keys. Without, everything it holds,
     * and `missing` as members (machine:<id>:<key>, external:<id>).
     */
    static async present(context: McpContext, group: ServiceGroup, machine: Machine | null = null, groups?: ServiceGroup[], scans?: Scans): Promise<Bag> {
        const all = groups ?? (await ServiceGroups.of(context));
        const scanned = scans ?? (await ServiceGroups.scan(context, [group], machine));
        const shown = machine === null ? all : ServiceGroup.onMachine(all, machine.id);
        const parentId = ServiceGroup.parentOf(all, group.id);
        const parent = all.find((g) => g.id === parentId) ?? null;
        const children = group.childIds().map((id) => shown.find((g) => g.id === id)).filter((g): g is ServiceGroup => g !== undefined);

        const services: Bag[] = [];
        const found = new Set<string>();
        for (const { machine: m, services: list } of scanned.values()) {
            if (machine !== null && m.id !== machine.id) continue;
            for (const s of list.filter((s) => ServiceGroups.holds(group, m, s))) {
                found.add(ServiceGroup.serviceRef(m.id, String(s.key)));
                found.add(ServiceGroup.serviceRef(m.id, ServiceWork.memberKey(s)));
                services.push({ key: s.key, name: s.display, status: s.status ?? 'unknown', machine: { id: m.id, name: m.name } });
            }
        }

        const icon = group.icon_path === null || group.icon_path === undefined ? null : Storage.disk('public').url(group.icon_path);
        const base = {
            id: group.id,
            name: group.name,
            icon,
            parent: parent === null ? null : { id: parent.id, name: parent.name },
            groups: children.map((g) => ({ id: g.id, name: g.name })),
            services,
        };
        if (machine !== null) {
            return {
                ...base,
                machine: { id: machine.id, name: machine.name },
                missing: group.servicesOn(machine.id).filter((key) => !found.has(ServiceGroup.serviceRef(machine.id, key))),
                url: context.url(`/machines/${machine.id}`),
            };
        }

        const externals = group.externalIds().length === 0 ? [] : await ExternalService.query().where('workspace_id', context.workspace.id).whereIn('id', group.externalIds()).orderBy('name').get();
        const externalRefs = new Set(externals.map((e) => ServiceGroup.externalRef(e.id)));

        return {
            ...base,
            externalServices: externals.map((e) => ({ id: e.id, name: e.name, kind: e.kind })),
            missing: group.memberServices().filter((member) => !found.has(member) && !externalRefs.has(member)),
            url: context.url('/services'),
        };
    }

    static rules(creating: boolean): Record<string, unknown[]> {
        return {
            machine: ['sometimes', ServiceWork.reference()],
            name: [creating ? 'required' : 'sometimes', 'string', 'max:60', 'regex:/\\S/'],
            parent: ['sometimes', 'nullable', 'string', 'max:120'],
            services: ['sometimes', 'array', 'list', 'max:500'],
            'services.*': ['string', 'max:300'],
            external_services: ['sometimes', 'array', 'list', 'max:500'],
            'external_services.*': [ServiceWork.reference()],
        };
    }

    /** The machine `data.machine` names; services, add and remove need one. */
    static async machineFor(context: McpContext, data: Bag, needed: boolean): Promise<Machine | null> {
        if (data.machine !== undefined && data.machine !== null) return context.machine(data.machine);
        if (needed) throw new ToolError('Services are named on one machine: pass machine too. External services go in external_services.');

        return null;
    }

    /** The other groups that hold some of `members` now (they move to this one). */
    static async losing(context: McpContext, group: ServiceGroup | null, members: string[]): Promise<{ id: number; name: string; services: string[] }[]> {
        return (await ServiceGroups.of(context))
            .filter((other) => other.id !== (group?.id ?? null))
            .map((other) => ({ id: other.id, name: other.name, services: (other.services ?? []).filter((member) => members.includes(member)) }))
            .filter((other) => other.services.length > 0);
    }
}
