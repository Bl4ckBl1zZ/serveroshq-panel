/**
 * The failed job provider (`database-uuids` driver on `failed_jobs`):
 * what queue:failed, queue:retry, queue:forget and queue:flush read and write.
 *
 *   await FailedJobs.log('database', 'default', rawPayload, error);
 *   const rows = await FailedJobs.all();
 *   await FailedJobs.forget(uuid);
 */
import crypto from 'node:crypto';
import { baseDb as typedBaseDb } from '@/server/db';
import type { AnyDb } from '@/server/orm/db';

const baseDb = (): AnyDb => typedBaseDb() as unknown as AnyDb;
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';

export interface FailedJobRow {
    id: number;
    uuid: string;
    connection: string;
    queue: string;
    payload: string;
    exception: string;
    failed_at: string;
}

function table(): string {
    return String(config('queue.failed.table', 'failed_jobs'));
}

/** (string) $exception: "Error: message\n<stack>". */
export function exceptionString(error: unknown): string {
    if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
    return String(error);
}

export const FailedJobs = {
    async log(connection: string, queue: string, payload: string, error: unknown): Promise<string> {
        let uuid: string;
        try {
            uuid = (JSON.parse(payload) as { uuid?: string }).uuid ?? crypto.randomUUID();
        } catch {
            uuid = crypto.randomUUID();
        }
        await baseDb()
            .insertInto(table())
            .values({ uuid, connection, queue, payload, exception: exceptionString(error), failed_at: now() })
            .execute();
        return uuid;
    },

    async all(): Promise<FailedJobRow[]> {
        return (await baseDb().selectFrom(table()).selectAll().orderBy('id', 'desc').execute()) as FailedJobRow[];
    },

    async find(uuid: string): Promise<FailedJobRow | null> {
        return ((await baseDb().selectFrom(table()).selectAll().where('uuid', '=', uuid).executeTakeFirst()) as FailedJobRow | undefined) ?? null;
    },

    async forget(uuid: string): Promise<boolean> {
        const r = await baseDb().deleteFrom(table()).where('uuid', '=', uuid).executeTakeFirst();
        return Number(r.numDeletedRows) > 0;
    },

    /** queue:flush [--hours=N]. */
    async flush(hours: number | null = null): Promise<void> {
        let q = baseDb().deleteFrom(table());
        if (hours !== null) q = q.where('failed_at', '<=', now().subHours(hours));
        await q.execute();
    },
};
