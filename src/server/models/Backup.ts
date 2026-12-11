/**
 * App\Models\Backup (app/Models/Backup.php), table `backups`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { BackupDestination } from './BackupDestination';
import { Machine } from './Machine';

export interface BackupAttributes {
    id: number;
    machine_id: number;
    backup_destination_id: number | null;
    daemon_job_id: string | null;
    service: string;
    service_name: string;
    trigger: string;
    /** how many the daemon was told to keep when it took this, or null when it wasn't told */
    keep: number | null;
    state: string;
    /** a failed run that may have left a snapshot on the machine */
    failed_after_snapshot: boolean;
    bytes: number | null;
    location: string | null;
    error: string | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    snapshot: string | null;
    restore_job_id: string | null;
    restore_state: string | null;
    restore_error: string | null;
    restored_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Backup extends BackupAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Backup extends Model {
    static override table = 'backups';
    static override phpClass = 'App\\Models\\Backup';
    static override fillable = ['backup_destination_id', 'daemon_job_id', 'service', 'service_name', 'trigger', 'keep', 'state'];
    static override casts = {
        finished_at: 'datetime',
        restored_at: 'datetime',
        keep: 'integer',
        failed_after_snapshot: 'boolean',
    } as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    destination(): BelongsTo<BackupDestination> {
        return this.belongsTo(BackupDestination, 'backup_destination_id', 'id');
    }

    async toPageProps(): Promise<Record<string, unknown>> {
        const machine = await this.related<Machine | null>('machine');
        const destination = await this.related<BackupDestination | null>('destination');
        return {
            id: this.id,
            machine: { id: this.machine_id, name: machine?.name },
            destination: destination?.name ?? null,
            service: this.service,
            serviceName: this.service_name,
            trigger: this.trigger,
            state: this.state,
            bytes: this.bytes,
            location: this.location,
            error: this.error,
            restore:
                this.restore_state === null
                    ? null
                    : {
                          state: this.restore_state,
                          error: this.restore_error,
                          at: this.restored_at?.toIso8601String() ?? null,
                      },
            createdAt: this.created_at?.toIso8601String() ?? null,
            finishedAt: this.finished_at?.toIso8601String() ?? null,
        };
    }
}
