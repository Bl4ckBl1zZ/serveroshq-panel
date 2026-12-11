/**
 * App\Models\MachinePackageUpdate (app/Models/MachinePackageUpdate.php), table `machine_package_updates`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { UpdateService } from '@/server/support/Machines/UpdateRestarts';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';

export interface MachinePackageUpdateAttributes {
    id: number;
    machine_id: number;
    name: string;
    arch: string | null;
    installed: string | null;
    candidate: string;
    security: boolean;
    /** what installing it may restart, from daemons that report it */
    services: UpdateService[] | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachinePackageUpdate extends MachinePackageUpdateAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachinePackageUpdate extends Model {
    static override table = 'machine_package_updates';
    static override phpClass = 'App\\Models\\MachinePackageUpdate';
    static override guarded = ['id'];
    static override casts = {
        security: 'boolean',
        services: 'array',
    } as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
