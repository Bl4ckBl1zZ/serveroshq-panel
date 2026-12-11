/**
 * App\Models\PackageRolloutMachine (app/Models/PackageRolloutMachine.php), table `package_rollout_machines`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { HeldBack } from '@/server/support/Machines/UpdateRestarts';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { PackageRollout } from './PackageRollout';

export interface PackageRolloutMachineAttributes {
    id: number;
    package_rollout_id: number;
    machine_id: number;
    position: number;
    job_id: string | null;
    reboot_job_id: string | null;
    state: string;
    outcome: string | null;
    installed: { name: string; version: string | null }[] | null;
    /** left out, as they may restart a protected service */
    held_back: HeldBack[] | null;
    /** services what it installed may have restarted */
    restarts: string[] | null;
    started_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface PackageRolloutMachine extends PackageRolloutMachineAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class PackageRolloutMachine extends Model {
    static override table = 'package_rollout_machines';
    static override phpClass = 'App\\Models\\PackageRolloutMachine';
    static override guarded = ['id'];
    static override casts = {
        installed: 'array',
        held_back: 'array',
        restarts: 'array',
        started_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly FINISHED = ['done', 'failed', 'skipped'] as const;

    rollout(): BelongsTo<PackageRollout> {
        return this.belongsTo(PackageRollout, 'package_rollout_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
