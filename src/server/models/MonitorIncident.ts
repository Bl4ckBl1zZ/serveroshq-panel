/**
 * App\Models\MonitorIncident (app/Models/MonitorIncident.php), table `monitor_incidents`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import type { BelongsTo } from '@/server/orm/relations';
import { Monitor } from './Monitor';

export interface MonitorIncidentAttributes {
    id: number;
    monitor_id: number;
    started_at: Carbon;
    resolved_at: Carbon | null;
    cause: string;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MonitorIncident extends MonitorIncidentAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MonitorIncident extends Model {
    static override table = 'monitor_incidents';
    static override phpClass = 'App\\Models\\MonitorIncident';
    static override timestamps = false;
    static override guarded = ['id'];
    static override casts = {
        started_at: 'datetime',
        resolved_at: 'datetime',
    } as const;

    monitor(): BelongsTo<Monitor> {
        return this.belongsTo(Monitor, 'monitor_id', 'id');
    }

    toPageProps(): { id: number; startedAt: string; resolvedAt: string | null; cause: string; seconds: number } {
        return {
            id: this.id,
            startedAt: this.started_at.toIso8601String(),
            resolvedAt: this.resolved_at?.toIso8601String() ?? null,
            cause: this.cause,
            seconds: Math.trunc(this.started_at.diffInSeconds(this.resolved_at ?? now())),
        };
    }
}
