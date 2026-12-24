/**
 * App\Models\MachineMoveApp (app/Models/MachineMoveApp.php), table `machine_move_apps`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { MachineMove } from './MachineMove';
import { MachineMoveCopy } from './MachineMoveCopy';

export interface MachineMoveAppAttributes {
    id: number;
    machine_move_id: number;
    name: string;
    source: string;
    state: string;
    deploy_job_id: string | null;
    /** on a cancel, the jobs removing it from the destination */
    removals: { jobs: string[]; tries: number; complete: boolean } | null;
    error: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineMoveApp extends MachineMoveAppAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineMoveApp extends Model {
    static override table = 'machine_move_apps';
    static override phpClass = 'App\\Models\\MachineMoveApp';
    static override fillable = ['name', 'source', 'state'];
    static override casts = { removals: 'array' } as const;

    move(): BelongsTo<MachineMove> {
        return this.belongsTo(MachineMove, 'machine_move_id', 'id');
    }

    copies(): HasMany<MachineMoveCopy> {
        return this.hasMany(MachineMoveCopy, 'machine_move_app_id', 'id').orderBy('id');
    }
}
