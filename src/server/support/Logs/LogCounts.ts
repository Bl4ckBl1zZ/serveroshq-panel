/**
 * App\Support\Logs\LogCounts (app/Support/Logs/LogCounts.php): log lines counted per
 * machine, minute, service and level (`log_counts`), for the Logs chart and quotas.
 *
 *   await LogCounts.add(rows, connection);
 *   await LogCounts.histogram([machine.id], 60);   // { bucketMinutes: 1, buckets: [...] }
 */
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import { connectionDb, connectionDriver } from '@/server/db/connections';
import { LogStore } from './LogStore';

export interface CountedRow {
    machine_id: number;
    service: string;
    logged_at: number;
    level: string;
}

export interface Histogram {
    bucketMinutes: number;
    buckets: { at: number; lines: number; warn: number; error: number }[];
}

const isMysql = (connection: string): boolean => ['mysql', 'mariadb'].includes(connectionDriver(connection));

export class LogCounts {
    static readonly MINUTE = 60_000;

    private static readonly BUCKETS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];

    private static readonly MAX_BARS = 90;

    private static group(rows: CountedRow[]): Map<string, [number, number, string, string, number]> {
        const counts = new Map<string, [number, number, string, string, number]>();
        for (const row of rows) {
            const minute = row.logged_at - (row.logged_at % LogCounts.MINUTE);
            const key = `${row.machine_id}|${minute}|${row.service}|${row.level}`;
            const entry = counts.get(key) ?? [row.machine_id, minute, row.service, row.level, 0];
            entry[4]++;
            counts.set(key, entry);
        }
        return counts;
    }

    static async add(rows: CountedRow[], connection: string | null = null): Promise<void> {
        const name = connection ?? LogStore.ours();
        const db = connectionDb(name);
        const all = [...LogCounts.group(rows).values()];
        for (let i = 0; i < all.length; i += 200) {
            const chunk = all.slice(i, i + 200);
            const values = sql.join(chunk.map((c) => sql`(${c[0]}, ${c[1]}, ${c[2]}, ${c[3]}, ${c[4]})`));
            const conflict = isMysql(name)
                ? sql` on duplicate key update n = log_counts.n + values(n)`
                : sql` on conflict (machine_id, minute, service, level) do update set n = log_counts.n + excluded.n`;
            await sql`insert into log_counts (machine_id, minute, service, level, n) values ${values}${conflict}`.execute(db);
        }
    }

    static async subtract(rows: CountedRow[], connection: string | null = null): Promise<void> {
        const db = connectionDb(connection ?? LogStore.ours());
        for (const [machineId, minute, service, level, n] of LogCounts.group(rows).values()) {
            const row = () =>
                db.deleteFrom('log_counts').where('machine_id', '=', machineId).where('minute', '=', minute).where('service', '=', service).where('level', '=', level);
            await row().where('n', '<=', n).execute();
            await db
                .updateTable('log_counts')
                .set({ n: sql`n - ${n}` })
                .where('machine_id', '=', machineId)
                .where('minute', '=', minute)
                .where('service', '=', service)
                .where('level', '=', level)
                .where('n', '>', n)
                .execute();
        }
    }

    static async recount(fromMs: number, untilMs: number, connection: string | null = null): Promise<void> {
        const name = connection ?? LogStore.ours();
        const minute = sql.raw(String(LogCounts.MINUTE));
        const conflict = isMysql(name) ? sql`on duplicate key update n = values(n)` : sql`on conflict (machine_id, minute, service, level) do update set n = excluded.n`;
        await sql`insert into log_counts (machine_id, minute, service, level, n)
            select machine_id, logged_at - (logged_at % ${minute}), service, level, count(*)
            from log_entries
            where logged_at >= ${fromMs} and logged_at < ${untilMs}
            group by machine_id, logged_at - (logged_at % ${minute}), service, level
            ${conflict}`.execute(connectionDb(name));
    }

    static async histogram(machineIds: number[], minutes: number, service: string | null = null, level: string | null = null, connection: string | null = null): Promise<Histogram> {
        let bucketMinutes = LogCounts.BUCKETS[LogCounts.BUCKETS.length - 1];
        for (const size of LogCounts.BUCKETS) {
            if (minutes / size <= LogCounts.MAX_BARS) {
                bucketMinutes = size;
                break;
            }
        }
        const size = bucketMinutes * LogCounts.MINUTE;

        const nowMs = now().valueOf();
        const last = nowMs - (nowMs % size);
        const first = last - Math.trunc(Math.ceil(minutes / bucketMinutes - 1)) * size;

        const counts = new Map<number, { lines: number; warn: number; error: number }>();
        if (machineIds.length > 0) {
            const raw = sql.raw(String(size));
            let query = connectionDb(connection ?? LogStore.ours())
                .selectFrom('log_counts')
                .where('machine_id', 'in', machineIds)
                .where('minute', '>=', first);
            if (service !== null) query = query.where('service', '=', service);
            if (level !== null) query = query.where('level', 'in', level === 'error' ? ['error'] : ['error', 'warn']);
            const rows = (await query
                .select([sql`minute - (minute % ${raw})`.as('bucket'), 'level', sql`sum(n)`.as('n')])
                .groupBy([sql`minute - (minute % ${raw})`, 'level'])
                .execute()) as { bucket: unknown; level: string; n: unknown }[];

            for (const row of rows) {
                const bucket = Math.trunc(Number(row.bucket));
                const entry = counts.get(bucket) ?? { lines: 0, warn: 0, error: 0 };
                entry.lines += Math.trunc(Number(row.n));
                if (row.level === 'error' || row.level === 'warn') entry[row.level] += Math.trunc(Number(row.n));
                counts.set(bucket, entry);
            }
        }

        const buckets: Histogram['buckets'] = [];
        for (let at = first; at <= last; at += size) {
            buckets.push({ at, ...(counts.get(at) ?? { lines: 0, warn: 0, error: 0 }) });
        }

        return { bucketMinutes, buckets };
    }

    static async prune(machineIds: number[], beforeMs: number, connection: string | null = null): Promise<number> {
        if (machineIds.length === 0) return 0;
        const result = await connectionDb(connection ?? LogStore.ours())
            .deleteFrom('log_counts')
            .where('machine_id', 'in', machineIds)
            .where('minute', '<', beforeMs - (beforeMs % LogCounts.MINUTE))
            .executeTakeFirst();
        return Number(result.numDeletedRows ?? 0);
    }
}
