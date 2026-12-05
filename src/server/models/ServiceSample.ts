/**
 * App\Models\ServiceSample (app/Models/ServiceSample.php), table `service_samples`.
 */
import { sql } from 'kysely';
import { Cache } from '@/server/laravel/cache';
import { time } from '@/server/laravel/clock';
import { Model } from '@/server/orm/Model';
import type { Machine } from './Machine';

export interface ServiceSampleAttributes {
    id: number;
    machine_id: number;
    service: string;
    ts: number;
    cpu: number | null;
    mem_used: number | null;
    net_rx: number | null;
    net_tx: number | null;
    pids: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ServiceSample extends ServiceSampleAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ServiceSample extends Model {
    static override table = 'service_samples';
    static override phpClass = 'App\\Models\\ServiceSample';
    static override timestamps = false;
    static override guarded = [];

    static readonly KEEP_SECONDS = 86400;
    static readonly EVERY_SECONDS = 15;
    static readonly FULL_SECONDS = 3600;
    static readonly THINNED_UNTIL = 'service-samples:thinned-until';

    /** Whether a reading for the machine is due: at most one per EVERY_SECONDS (a cache lock). */
    static async due(machine: Machine): Promise<boolean> {
        return Cache.add(`service-samples:${machine.id}`, true, ServiceSample.EVERY_SECONDS);
    }

    /**
     * Deletes readings older than a day, and thins those older than an hour to one
     * per service per minute, an hour at a time, remembering how far it got.
     */
    static async prune(): Promise<number> {
        const now = time();
        let deleted = await ServiceSample.query().where('ts', '<', now - ServiceSample.KEEP_SECONDS).delete();
        const until = Math.trunc((now - ServiceSample.FULL_SECONDS) / 60) * 60;
        const thinned = Math.trunc(Number((await Cache.get(ServiceSample.THINNED_UNTIL)) ?? 0)) || 0;
        const from = Math.max(Math.trunc((now - ServiceSample.KEEP_SECONDS) / 60) * 60, thinned);
        for (let start = from; start < until; start += 3600) {
            const end = Math.min(start + 3600, until);
            deleted += await ServiceSample.query()
                .whereRaw(
                    sql`id in (select id from (select id, row_number() over (partition by machine_id, service, ts - (ts % 60) order by ts, id) as nth from service_samples where ts >= ${start} and ts < ${end}) as readings where nth > ${1})`,
                )
                .delete();
            await Cache.forever(ServiceSample.THINNED_UNTIL, end);
        }
        return deleted;
    }
}
