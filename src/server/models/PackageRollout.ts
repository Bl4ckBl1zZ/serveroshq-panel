/**
 * App\Models\PackageRollout (app/Models/PackageRollout.php), table `package_rollouts`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { PackageRolloutMachine } from './PackageRolloutMachine';
import { User } from './User';
import { Workspace } from './Workspace';

export interface PackageRolloutAttributes {
    id: number;
    workspace_id: number;
    created_by: number | null;
    name: string;
    packages: { name: string; version: string | null }[];
    mode: string;
    allow_downgrade: boolean;
    batch_size: number | null;
    stop_on_failure: boolean;
    reboot: string;
    scheduled_for: Carbon | null;
    state: string;
    started_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface PackageRollout extends PackageRolloutAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class PackageRollout extends Model {
    static override table = 'package_rollouts';
    static override phpClass = 'App\\Models\\PackageRollout';
    static override guarded = ['id'];
    static override casts = {
        packages: 'array',
        allow_downgrade: 'boolean',
        stop_on_failure: 'boolean',
        scheduled_for: 'datetime',
        started_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly MODES = ['latest', 'exact'] as const;
    static readonly REBOOTS = ['never', 'if_required'] as const;
    static readonly OPEN = ['pending', 'running', 'paused'] as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    creator(): BelongsTo<User> {
        return this.belongsTo(User, 'created_by', 'id');
    }

    targets(): HasMany<PackageRolloutMachine> {
        return this.hasMany(PackageRolloutMachine, 'package_rollout_id', 'id').orderBy('position');
    }

    /** No packages named: every waiting update. */
    everything(): boolean {
        return Array.isArray(this.packages) && this.packages.length === 0;
    }
}
