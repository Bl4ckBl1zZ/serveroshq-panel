/**
 * App\Models\ServiceGroup (app/Models/ServiceGroup.php), table `service_groups`.
 *
 * A group can sit inside another group of the same machine. The parent lists the
 * child in its `services` as `group:<id>`, next to its service keys, so a group has
 * at most one parent the same way a service is in at most one group.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { transaction } from '@/server/db';
import { Model } from '@/server/orm/Model';
import { publicStorageUrl } from './seams';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';

export interface ServiceGroupAttributes {
    id: number;
    machine_id: number;
    name: string;
    services: string[];
    created_at: Carbon | null;
    updated_at: Carbon | null;
    icon_path: string | null;
}

const GROUP_PREFIX = 'group:';

function same(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ServiceGroup extends ServiceGroupAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ServiceGroup extends Model {
    static override table = 'service_groups';
    static override phpClass = 'App\\Models\\ServiceGroup';
    static override fillable = ['name', 'services'];
    static override casts = {
        services: 'array',
    } as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    /** How a parent lists a child group in its `services`. */
    static ref(id: number): string {
        return `${GROUP_PREFIX}${id}`;
    }

    static isRef(member: string): boolean {
        return member.startsWith(GROUP_PREFIX);
    }

    /** The service keys the group holds, without its child groups. */
    memberServices(): string[] {
        return (this.services ?? []).filter((member) => !ServiceGroup.isRef(member));
    }

    /** The ids of the groups directly inside this one. */
    childIds(): number[] {
        return (this.services ?? []).filter(ServiceGroup.isRef).map((member) => Number(member.slice(GROUP_PREFIX.length)));
    }

    /** The id of the group this one sits in, or null at the top. */
    static parentOf(groups: ServiceGroup[], id: number): number | null {
        return groups.find((group) => group.childIds().includes(id))?.id ?? null;
    }

    /** Whether `id` may go inside `parent`: not itself, and not one of its own descendants. */
    static canNest(groups: ServiceGroup[], id: number, parent: number): boolean {
        const seen = new Set<number>();
        for (let at: number | null = parent; at !== null && !seen.has(at); at = ServiceGroup.parentOf(groups, at)) {
            if (at === id) return false;
            seen.add(at);
        }
        return true;
    }

    /**
     * Saves the group; its services leave every other group of the machine. Child
     * groups stay where they are. `parent` moves the group: a group to sit inside,
     * null for the top, undefined to leave it where it is.
     */
    static async put(machine: Machine, group: ServiceGroup, name: string, services: string[], parent?: ServiceGroup | null): Promise<ServiceGroup> {
        const unique = [...new Set(services)].filter((member) => !ServiceGroup.isRef(member));
        await transaction(async () => {
            const children = (group.services ?? []).filter(ServiceGroup.isRef);
            await group.forceFill({ machine_id: machine.id, name, services: [...unique, ...children] }).save();
            const ref = ServiceGroup.ref(group.id);
            for (const other of await machine.serviceGroups().whereKeyNot(group.id).get()) {
                const current = other.services ?? [];
                let next = current.filter((s) => !unique.includes(s));
                if (parent !== undefined) {
                    next = next.filter((s) => s !== ref);
                    if (parent !== null && parent.id === other.id) next.push(ref);
                }
                if (!same(next, current)) {
                    await other.forceFill({ services: next }).save();
                }
            }
        });
        return group;
    }

    /** Deletes the group. What it held, services and groups, moves up into its parent, if it has one. */
    static async remove(machine: Machine, group: ServiceGroup): Promise<void> {
        const ref = ServiceGroup.ref(group.id);
        await transaction(async () => {
            for (const other of await machine.serviceGroups().whereKeyNot(group.id).get()) {
                const current = other.services ?? [];
                if (!current.includes(ref)) continue;
                const next = [...new Set(current.flatMap((s) => (s === ref ? (group.services ?? []) : [s])))];
                await other.forceFill({ services: next }).save();
            }
            await group.delete();
        });
    }

    toPageProps(): { id: number; name: string; services: string[]; groups: number[]; iconUrl: string | null } {
        return {
            id: this.id,
            name: this.name,
            services: this.memberServices(),
            groups: this.childIds(),
            iconUrl: this.icon_path === null ? null : publicStorageUrl(this.icon_path),
        };
    }
}
