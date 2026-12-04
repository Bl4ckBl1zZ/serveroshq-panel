/**
 * App\Models\LogEntry (app/Models/LogEntry.php), table `log_entries`.
 */
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';

export interface LogEntryAttributes {
    id: number;
    machine_id: number;
    service_key: string;
    service: string;
    logged_at: number;
    level: string;
    stream: string;
    message: string;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface LogEntry extends LogEntryAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class LogEntry extends Model {
    static override table = 'log_entries';
    static override phpClass = 'App\\Models\\LogEntry';
    static override timestamps = false;
    static override guarded = ['id'];
    static override casts = {
        logged_at: 'integer',
    } as const;

    static readonly LEVELS = ['error', 'warn', 'info', 'debug'] as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    toPageProps(): { id: number; machineId: number; service: string; serviceKey: string; at: number; level: string; stream: string; message: string } {
        return {
            id: this.id,
            machineId: this.machine_id,
            service: this.service,
            serviceKey: this.service_key,
            at: this.logged_at,
            level: this.level,
            stream: this.stream,
            message: this.message,
        };
    }
}
