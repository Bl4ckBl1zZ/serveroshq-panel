/**
 * Service groups inside service groups. A group lists the ids of the groups
 * directly inside it (`groups`); these helpers turn that into parents and paths.
 */
import { externalRef, serviceRef } from '@/ui/components/services/groupDialogItems';

export type NestableGroup = { id: number; name?: string; groups?: number[] };

/** Each group's parent, by child id. Links to unknown groups, or that would loop, are left out. */
export function groupParents(groups: NestableGroup[]): Map<number, number> {
    const ids = new Set(groups.map((group) => group.id));
    const parents = new Map<number, number>();
    for (const group of groups) {
        for (const child of group.groups ?? []) {
            if (ids.has(child) && child !== group.id && !parents.has(child)) parents.set(child, group.id);
        }
    }
    for (const id of [...parents.keys()]) {
        const seen = new Set([id]);
        for (let at = parents.get(id); at !== undefined; at = parents.get(at)) {
            if (seen.has(at)) {
                parents.delete(id);
                break;
            }
            seen.add(at);
        }
    }

    return parents;
}

/** The group and its ancestors, nearest first. */
export function ancestry(parents: Map<number, number>, id: number): number[] {
    const chain = [id];
    for (let at = parents.get(id); at !== undefined && !chain.includes(at); at = parents.get(at)) chain.push(at);

    return chain;
}

/** Every group below `id`, at any depth. */
export function descendants(parents: Map<number, number>, id: number): Set<number> {
    const below = new Set<number>();
    for (const child of parents.keys()) {
        if (child !== id && ancestry(parents, child).includes(id)) below.add(child);
    }

    return below;
}

/** "Main server / posthog": the group's name after its ancestors'. */
export function groupPath(groups: NestableGroup[], parents: Map<number, number>, id: number): string {
    const names = new Map(groups.map((group) => [group.id, group.name ?? '']));

    return ancestry(parents, id)
        .reverse()
        .map((at) => names.get(at) ?? '')
        .join(' / ');
}

type TreeGroup = { id: number; services: string[]; groups?: number[] };
type TreeService = { key: string; app?: string | null; machine: { id: number } };

/**
 * The workspace's groups as a tree, with the services and external services each one holds
 * directly. A group lists a service as machine:<id>:<key> (an app as machine:<id>:app:<name>)
 * and an external service as external:<id>; a member listed twice belongs to the first group.
 */
export function groupTree<G extends TreeGroup, S extends TreeService, E extends { id: number }>(groups: G[], services: S[], externals: E[]) {
    const byId = new Map(groups.map((group) => [group.id, group]));
    const parents = groupParents(groups);
    const children = new Map<number, number[]>();
    for (const group of groups) {
        const parent = parents.get(group.id);
        if (parent !== undefined) children.set(parent, [...(children.get(parent) ?? []), group.id]);
    }

    const memberOwner = new Map<string, number>();
    for (const group of groups) {
        for (const member of group.services) {
            if (!memberOwner.has(member)) memberOwner.set(member, group.id);
        }
    }

    const owner = new Map<S, number>();
    const direct = new Map<number, S[]>();
    for (const service of services) {
        const id = memberOwner.get(serviceRef(service.machine.id, service.key)) ?? (service.app ? memberOwner.get(serviceRef(service.machine.id, `app:${service.app}`)) : undefined);
        if (id === undefined) continue;
        owner.set(service, id);
        direct.set(id, [...(direct.get(id) ?? []), service]);
    }

    const heldExternals = new Set<E>();
    const directExternals = new Map<number, E[]>();
    for (const external of externals) {
        const id = memberOwner.get(externalRef(external.id));
        if (id === undefined) continue;
        heldExternals.add(external);
        directExternals.set(id, [...(directExternals.get(id) ?? []), external]);
    }

    return {
        byId,
        children,
        /** The groups at the top, in the order given. */
        top: groups.filter((group) => !parents.has(group.id)).map((group) => group.id),
        /** The group each service sits in directly. */
        owner,
        services: direct,
        externals: directExternals,
        heldExternals,
    };
}
