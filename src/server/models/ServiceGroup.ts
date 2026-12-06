/**
 * App\Models\ServiceGroup (app/Models/ServiceGroup.php), table `service_groups`.
 *
 * A group is a folder in the workspace's services list. It isn't tied to a machine: it holds
 * services from any of the workspace's machines, external services (Railway's among them) and
 * other groups. Each member is a string in `services`:
 *
 *   machine:<machine id>:<key>   a service on a machine, by key (an app as `app:<name>`)
 *   external:<id>                an external service
 *   group:<id>                   a group inside this one
 *
 * A member is in one group at most, so a group has at most one parent. A machine's page and
 * status page show the part of each group that is on that machine (servicesOn()).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { transaction } from '@/server/db';
import { Model } from '@/server/orm/Model';
import { publicStorageUrl } from './seams';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface ServiceGroupAttributes {
    id: number;
    workspace_id: number;
    name: string;
    services: string[];
    created_at: Carbon | null;
    updated_at: Carbon | null;
    icon_path: string | null;
}

export type GroupMember = { type: 'service'; machineId: number; key: string } | { type: 'external'; id: number } | { type: 'group'; id: number };

/** A group as a machine's page shows it: only what is on that machine. */
export type MachineGroupProps = { id: number; name: string; services: string[]; groups: number[]; iconUrl: string | null };

const GROUP_PREFIX = 'group:';
const EXTERNAL_PREFIX = 'external:';
const MACHINE_PREFIX = 'machine:';
const MACHINE_MEMBER = /^machine:(\d+):(.+)$/s;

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

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    /** How a parent lists a child group in its `services`. */
    static ref(id: number): string {
        return `${GROUP_PREFIX}${id}`;
    }

    static isRef(member: string): boolean {
        return member.startsWith(GROUP_PREFIX);
    }

    /** How a group lists a service on a machine: its key, or `app:<name>` for an app. */
    static serviceRef(machineId: number, key: string): string {
        return `${MACHINE_PREFIX}${machineId}:${key}`;
    }

    /** How a group lists an external service. */
    static externalRef(id: number): string {
        return `${EXTERNAL_PREFIX}${id}`;
    }

    static parse(member: string): GroupMember | null {
        const service = MACHINE_MEMBER.exec(member);
        if (service) return { type: 'service', machineId: Number(service[1]), key: service[2] };
        if (/^external:\d+$/.test(member)) return { type: 'external', id: Number(member.slice(EXTERNAL_PREFIX.length)) };
        if (/^group:\d+$/.test(member)) return { type: 'group', id: Number(member.slice(GROUP_PREFIX.length)) };

        return null;
    }

    /** The machine a member is on, or null for an external service or a group. */
    static machineOf(member: string): number | null {
        const parsed = ServiceGroup.parse(member);

        return parsed?.type === 'service' ? parsed.machineId : null;
    }

    /** What the group holds, services and external services, without its child groups. */
    memberServices(): string[] {
        return (this.services ?? []).filter((member) => !ServiceGroup.isRef(member));
    }

    /** The keys of the services it holds on one machine. */
    servicesOn(machineId: number): string[] {
        return (this.services ?? []).flatMap((member) => {
            const parsed = ServiceGroup.parse(member);

            return parsed?.type === 'service' && parsed.machineId === machineId ? [parsed.key] : [];
        });
    }

    /** The ids of the external services it holds. */
    externalIds(): number[] {
        return (this.services ?? []).flatMap((member) => {
            const parsed = ServiceGroup.parse(member);

            return parsed?.type === 'external' ? [parsed.id] : [];
        });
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

    /** The workspace's groups, by name. */
    static of(workspace: Workspace | number): Promise<ServiceGroup[]> {
        return ServiceGroup.query()
            .where('workspace_id', typeof workspace === 'number' ? workspace : workspace.id)
            .orderBy('name')
            .get();
    }

    /**
     * The groups a machine's page shows: those holding one of its services, the groups around
     * them, and empty ones (just made, to fill). Each lists only what is on that machine.
     */
    static onMachine(groups: ServiceGroup[], machineId: number): ServiceGroup[] {
        const shown = new Set<number>();
        for (const group of groups) {
            const empty = (group.services ?? []).length === 0;
            if (!empty && group.servicesOn(machineId).length === 0) continue;
            shown.add(group.id);
            if (empty) continue;
            const seen = new Set<number>([group.id]);
            for (let at = ServiceGroup.parentOf(groups, group.id); at !== null && !seen.has(at); at = ServiceGroup.parentOf(groups, at)) {
                shown.add(at);
                seen.add(at);
            }
        }

        return groups.filter((group) => shown.has(group.id));
    }

    /**
     * Saves the group; its members leave every other group of the workspace. Child groups stay
     * where they are. `members` are services and external services as the group lists them
     * (serviceRef(), externalRef()). With `machine`, they replace only what the group holds on
     * that machine, and the rest stays. `parent` moves the group: a group to sit inside, null
     * for the top, undefined to leave it where it is.
     */
    static async put(
        workspace: Workspace | number,
        group: ServiceGroup,
        name: string,
        members: string[],
        parent?: ServiceGroup | null,
        machine?: number | null,
    ): Promise<ServiceGroup> {
        const workspaceId = typeof workspace === 'number' ? workspace : workspace.id;
        const scoped = machine ?? null;
        const unique = [...new Set(members)].filter((member) => !ServiceGroup.isRef(member) && (scoped === null || ServiceGroup.machineOf(member) === scoped));
        await transaction(async () => {
            const current = group.services ?? [];
            const kept = current.filter((member) => !ServiceGroup.isRef(member) && scoped !== null && ServiceGroup.machineOf(member) !== scoped && !unique.includes(member));
            const children = current.filter(ServiceGroup.isRef);
            await group.forceFill({ workspace_id: workspaceId, name, services: [...kept, ...unique, ...children] }).save();
            const ref = ServiceGroup.ref(group.id);
            for (const other of await ServiceGroup.query().where('workspace_id', workspaceId).whereKeyNot(group.id).get()) {
                const before = other.services ?? [];
                let next = before.filter((s) => !unique.includes(s));
                if (parent !== undefined) {
                    next = next.filter((s) => s !== ref);
                    if (parent !== null && parent.id === other.id) next.push(ref);
                }
                if (!same(next, before)) {
                    await other.forceFill({ services: next }).save();
                }
            }
        });
        return group;
    }

    /** Deletes the group. What it held, services and groups, moves up into its parent, if it has one. */
    static async remove(group: ServiceGroup): Promise<void> {
        const ref = ServiceGroup.ref(group.id);
        await transaction(async () => {
            for (const other of await ServiceGroup.query().where('workspace_id', group.workspace_id).whereKeyNot(group.id).get()) {
                const current = other.services ?? [];
                if (!current.includes(ref)) continue;
                const next = [...new Set(current.flatMap((s) => (s === ref ? (group.services ?? []) : [s])))];
                await other.forceFill({ services: next }).save();
            }
            await group.delete();
        });
    }

    /** Takes the members `drop` picks out of every group of the workspace (a machine or an external service that is gone). */
    static async forget(workspaceId: number, drop: (member: string) => boolean): Promise<void> {
        for (const group of await ServiceGroup.query().where('workspace_id', workspaceId).get()) {
            const current = group.services ?? [];
            const next = current.filter((member) => !drop(member));
            if (!same(next, current)) await group.forceFill({ services: next }).save();
        }
    }

    /** Where a group's icon is kept on the public disk. */
    static iconDirectory(workspaceId: number): string {
        return `service-group-icons/${workspaceId}`;
    }

    iconUrl(): string | null {
        return this.icon_path === null || this.icon_path === undefined ? null : publicStorageUrl(this.icon_path);
    }

    toPageProps(): { id: number; name: string; services: string[]; groups: number[]; iconUrl: string | null } {
        return {
            id: this.id,
            name: this.name,
            services: this.memberServices(),
            groups: this.childIds(),
            iconUrl: this.iconUrl(),
        };
    }

    /** As a machine's page shows it (`shown` is onMachine()): its services there, by key, and the shown groups inside it. */
    toMachineProps(machineId: number, shown: ServiceGroup[]): MachineGroupProps {
        const ids = new Set(shown.map((group) => group.id));

        return {
            id: this.id,
            name: this.name,
            services: this.servicesOn(machineId),
            groups: this.childIds().filter((id) => ids.has(id)),
            iconUrl: this.iconUrl(),
        };
    }
}
