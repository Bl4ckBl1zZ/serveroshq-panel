/**
 * Service groups inside service groups. A group lists the ids of the groups
 * directly inside it (`groups`); these helpers turn that into parents and paths.
 */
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
