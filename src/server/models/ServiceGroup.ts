/**
 * App\Models\ServiceGroup (app/Models/ServiceGroup.php), table `service_groups`.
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

    /** Saves the group; its services leave every other group of the machine. */
    static async put(machine: Machine, group: ServiceGroup, name: string, services: string[]): Promise<ServiceGroup> {
        const unique = [...new Set(services)];
        await transaction(async () => {
            await group.forceFill({ machine_id: machine.id, name, services: unique }).save();
            for (const other of await machine.serviceGroups().whereKeyNot(group.id).get()) {
                const current = other.services ?? [];
                const remaining = current.filter((s) => !unique.includes(s));
                if (remaining.length !== current.length) {
                    await other.forceFill({ services: remaining }).save();
                }
            }
        });
        return group;
    }

    toPageProps(): { id: number; name: string; services: string[]; iconUrl: string | null } {
        return {
            id: this.id,
            name: this.name,
            services: this.services,
            iconUrl: this.icon_path === null ? null : publicStorageUrl(this.icon_path),
        };
    }
}
