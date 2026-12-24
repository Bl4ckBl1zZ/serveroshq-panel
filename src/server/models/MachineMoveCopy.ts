/**
 * App\Models\MachineMoveCopy (app/Models/MachineMoveCopy.php), table `machine_move_copies`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { MachineMoveApp } from './MachineMoveApp';

export interface MachineMoveCopyAttributes {
    id: number;
    machine_move_app_id: number;
    service: string;
    container: string;
    method: string;
    state: string;
    round: number;
    backup_job_id: string | null;
    restore_job_id: string | null;
    snapshot: string | null;
    received: string | null;
    bytes: number | null;
    error: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineMoveCopy extends MachineMoveCopyAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineMoveCopy extends Model {
    static override table = 'machine_move_copies';
    static override phpClass = 'App\\Models\\MachineMoveCopy';
    static override fillable = ['service', 'container', 'method', 'state'];

    /** Dumped while the database runs, so it can keep running for the final copy. */
    static readonly DUMPS = ['pg_dumpall', 'mysqldump'] as const;

    /** Backup methods a move can copy; an app with data kept any other way can't move. */
    static readonly METHODS = ['pg_dumpall', 'mysqldump', 'tar'] as const;

    /** Whether its method dumps a running database (DUMPS). */
    static dumps(method: unknown): boolean {
        return (MachineMoveCopy.DUMPS as readonly unknown[]).includes(method);
    }

    app(): BelongsTo<MachineMoveApp> {
        return this.belongsTo(MachineMoveApp, 'machine_move_app_id', 'id');
    }
}
