/**
 * App\Support\Logs\LogCounts (app/Support/Logs/LogCounts.php): log lines counted per
 * machine, minute, service and level (`log_counts`), for the Logs chart and quotas.
 *
 *   await LogCounts.add(rows, connection);
 *   await LogCounts.histogram([machine.id], 60);   // { bucketMinutes: 1, buckets: [...] }
 */
import { sql } from 'kysely';
import { Cache } from '@/server/laravel/cache';
import { hasTable } from '@/server/db/migrations/alter';
import { now } from '@/server/laravel/clock';
import { connectionDb, connectionDriver, connectionTransaction } from '@/server/db/connections';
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
    static readonly HOUR = 3_600_000;
    private static readonly REDO_HOURS = 3;
    private static readonly ROLLED_UNTIL = 'log-counts:rolled-until';
    private static readonly checked = new WeakSet<object>();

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
        const redoFrom = LogCounts.currentHour() - LogCounts.REDO_HOURS * LogCounts.HOUR;
        await LogCounts.resum(rows.filter((row) => row.logged_at < redoFrom), connection);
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
        await LogCounts.resum(rows, connection);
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
        if (await LogCounts.keepsHours(name)) {
            const until = Math.min(untilMs, LogCounts.currentHour());
            for (let hour = fromMs - fromMs % LogCounts.HOUR; hour < until; hour += LogCounts.HOUR) await LogCounts.sumHour(hour);
        }
    }

    static async keepsHours(connection: string | null = null): Promise<boolean> {
        if (connection !== null && connection !== LogStore.ours()) return false;
        const db = connectionDb(LogStore.ours());
        if (LogCounts.checked.has(db)) return true;
        if (!(await hasTable(db, 'log_count_hours'))) return false;
        LogCounts.checked.add(db);
        return true;
    }

    private static currentHour(): number {
        const ms = now().getTimestampMs();
        return ms - ms % LogCounts.HOUR;
    }

    static async hoursUntil(): Promise<number | null> {
        if (!(await LogCounts.keepsHours())) return null;
        const { rows } = await sql<{ latest: number | null }>`select max(hour) as latest from log_count_hours`.execute(connectionDb(LogStore.ours()));
        return rows[0].latest === null ? null : Number(rows[0].latest) + LogCounts.HOUR;
    }

    static async rollUpHours(): Promise<number> {
        if (!(await LogCounts.keepsHours())) return 0;
        const until = LogCounts.currentHour();
        const done = Math.max(await LogCounts.hoursUntil() ?? 0, Number(await Cache.get(LogCounts.ROLLED_UNTIL, 0)));
        let from = done - LogCounts.REDO_HOURS * LogCounts.HOUR;
        if (!done) {
            const { rows } = await sql<{ oldest: number | null }>`select min(minute) as oldest from log_counts`.execute(connectionDb(LogStore.ours()));
            const oldest = Number(rows[0].oldest ?? until);
            from = oldest - oldest % LogCounts.HOUR;
        }
        let summed = 0;
        for (let hour = from; hour < until; hour += LogCounts.HOUR) {
            await LogCounts.sumHour(hour);
            summed++;
        }
        await Cache.forever(LogCounts.ROLLED_UNTIL, until);
        return summed;
    }

    private static async sumHour(hour: number, machineId?: number): Promise<void> {
        const name = LogStore.ours();
        await connectionTransaction(name, async () => {
            const db = connectionDb(name);
            const machine = machineId === undefined ? sql`` : sql`and machine_id = ${machineId}`;
            await sql`delete from log_count_hours where hour = ${hour} ${machine}`.execute(db);
            const conflict = isMysql(name) ? sql`on duplicate key update n = values(n)` : sql`on conflict (machine_id, hour, service, level) do update set n = excluded.n`;
            await sql`insert into log_count_hours (machine_id, hour, service, level, n)
                select machine_id, ${hour}, service, level, sum(n) from log_counts
                where minute >= ${hour} and minute < ${hour + LogCounts.HOUR} ${machine}
                group by machine_id, service, level ${conflict}`.execute(db);
        });
    }

    private static async resum(rows: CountedRow[], connection: string | null): Promise<void> {
        if (!rows.length || !(await LogCounts.keepsHours(connection))) return;
        const until = await LogCounts.hoursUntil();
        if (until === null) return;
        const seen = new Set<string>();
        for (const row of rows) {
            const hour = row.logged_at - row.logged_at % LogCounts.HOUR;
            const key = row.machine_id + '|' + hour;
            if (hour >= until || seen.has(key)) continue;
            seen.add(key);
            await LogCounts.sumHour(hour, row.machine_id);
        }
    }

    static async forgetHours(machineId: number, services: string[] | null = null, connection: string | null = null): Promise<void> {
        if (!(await LogCounts.keepsHours(connection))) return;
        let query = connectionDb(LogStore.ours()).deleteFrom('log_count_hours').where('machine_id', '=', machineId);
        if (services !== null) query = query.where('service', 'in', services);
        await query.execute();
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
            const tally = async (column: 'minute' | 'hour', from: number, until?: number) => {
                let query = connectionDb(connection ?? LogStore.ours())
                    .selectFrom(column === 'minute' ? 'log_counts' : 'log_count_hours')
                    .where('machine_id', 'in', machineIds).where(column, '>=', from);
                if (until !== undefined) query = query.where(column, '<', until);
                if (service !== null) query = query.where('service', '=', service);
                if (level !== null) query = query.where('level', 'in', level === 'error' ? ['error'] : ['error', 'warn']);
                const bucket = sql`${sql.ref(column)} - (${sql.ref(column)} % ${raw})`;
                const rows = await query.select([bucket.as('bucket'), 'level', sql`sum(n)`.as('n')]).groupBy([bucket, 'level']).execute();
                for (const row of rows) {
                    const at = Number(row.bucket);
                    const entry = counts.get(at) ?? { lines: 0, warn: 0, error: 0 };
                    entry.lines += Number(row.n);
                    if (row.level === 'error' || row.level === 'warn') entry[row.level as 'error' | 'warn'] += Number(row.n);
                    counts.set(at, entry);
                }
            };
            const hoursUntil = size % LogCounts.HOUR === 0 && await LogCounts.keepsHours(connection) ? await LogCounts.hoursUntil() : null;
            if (hoursUntil !== null && hoursUntil > first) await tally('hour', first, hoursUntil);
            await tally('minute', Math.max(hoursUntil ?? first, first));
        }

        const buckets: Histogram['buckets'] = [];
        for (let at = first; at <= last; at += size) {
            buckets.push({ at, ...(counts.get(at) ?? { lines: 0, warn: 0, error: 0 }) });
        }

        return { bucketMinutes, buckets };
    }

    static async prune(machineIds: number[], beforeMs: number, connection: string | null = null): Promise<number> {
        if (machineIds.length === 0) return 0;
        if (await LogCounts.keepsHours(connection)) {
            await connectionDb(LogStore.ours()).deleteFrom('log_count_hours').where('machine_id', 'in', machineIds).where('hour', '<', beforeMs - beforeMs % LogCounts.HOUR).execute();
        }
        const result = await connectionDb(connection ?? LogStore.ours())
            .deleteFrom('log_counts')
            .where('machine_id', 'in', machineIds)
            .where('minute', '<', beforeMs - (beforeMs % LogCounts.MINUTE))
            .executeTakeFirst();
        return Number(result.numDeletedRows ?? 0);
    }
}
