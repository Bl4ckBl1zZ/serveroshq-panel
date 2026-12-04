/**
 * App\Models\MonitorCheck (app/Models/MonitorCheck.php), table `monitor_checks`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';

export interface MonitorCheckAttributes {
    id: number;
    monitor_id: number;
    checked_at: Carbon;
    ok: boolean;
    response_ms: number | null;
    status_code: number | null;
    error: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MonitorCheck extends MonitorCheckAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MonitorCheck extends Model {
    static override table = 'monitor_checks';
    static override phpClass = 'App\\Models\\MonitorCheck';
    static override timestamps = false;
    static override guarded = ['id'];
    static override casts = {
        checked_at: 'datetime',
        ok: 'boolean',
    } as const;

    static readonly KEEP_DAYS = 7;
}
