/**
 * App\Models\AppScalingEvent (app/Models/AppScalingEvent.php), table `app_scaling_events`.
 *
 * One scaling decision for an app: what was done (or not) and why.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { DaemonJob } from './DaemonJob';
import { User } from './User';

export interface AppScalingEventAttributes {
    id: number;
    machine_id: number;
    service: string;
    /** up, down, manual, hold or refused */
    action: string;
    from_replicas: number;
    to_replicas: number;
    reason: string;
    reason_parts: { '0': string; '1': Record<string, string | number> }[] | null;
    metrics: Record<string, unknown> | null;
    daemon_job_id: string | null;
    user_id: number | null;
    repeats: number;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppScalingEvent extends AppScalingEventAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppScalingEvent extends Model {
    static override table = 'app_scaling_events';
    static override phpClass = 'App\\Models\\AppScalingEvent';
    static override guarded = [];
    static override casts = {
        metrics: 'array',
        reason_parts: 'array',
    } as const;

    static readonly ACTIONS = ['up', 'down', 'manual', 'hold', 'refused'] as const;
    /** Decisions that changed how many copies run. */
    static readonly CHANGES = ['up', 'down', 'manual'] as const;
    /** Rows kept per app. */
    static readonly KEEP = 500;

    job(): BelongsTo<DaemonJob> {
        return this.belongsTo(DaemonJob, 'daemon_job_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
