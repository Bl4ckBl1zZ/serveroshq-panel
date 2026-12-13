/**
 * App\Support\Logs\LogDeletion (app/Support/Logs/LogDeletion.php): deletes the log lines a
 * scope picks (service, level, text, since, or ids), up to a line id, in chunks, keeping
 * `log_counts` in step.
 */
import { sql } from 'kysely';
import { connectionDriver, connectionTransaction } from '@/server/db/connections';
import { LogEntry } from '@/server/models/LogEntry';
import type { Builder } from '@/server/orm/Builder';
import { LogCounts } from './LogCounts';
import { LogStore } from './LogStore';

export interface Scope {
    service: string | null;
    level: string | null;
    q: string | null;
    /** Absent on queued deletes counted before SQLite used an explicit LIKE escape. */
    literal?: true;
    since: number | null;
    ids: number[] | null;
}

/** addcslashes($text, '%_\\'). */
export const escapeLike = (text: string): string => text.replace(/[%_\\]/g, (c) => `\\${c}`);

/** Log filters match literal text. SQLite has no default LIKE escape character. */
export function whereMessageContains(query: Builder<LogEntry>, text: string, literal = true): void {
    const pattern = `%${escapeLike(text)}%`;
    if (literal && connectionDriver(query.getConnectionName()) === 'sqlite') query.whereRaw(sql`message like ${pattern} escape '\\'`);
    else query.whereLike('message', pattern);
}

export class LogDeletion {
    static readonly CHUNK = 2000;

    static readonly SYNC_LIMIT = 20_000;

    static query(machineId: number, scope: Scope, upTo: number, connection: string | null = null): Builder<LogEntry> {
        const query = LogEntry.query().onConnection(connection ?? LogStore.ours()).where('machine_id', machineId).where('id', '<=', upTo);
        if (scope.ids !== null) return query.whereIn('id', scope.ids);

        if (scope.service) query.where('service', scope.service);
        if (scope.level) query.whereIn('level', scope.level === 'error' ? ['error'] : ['error', 'warn']);
        if (scope.since) query.where('logged_at', '>=', scope.since);
        if (scope.q) whereMessageContains(query, scope.q, !!scope.literal);

        return query;
    }

    static async count(machineIds: number[], scope: Scope, upTo: number, connection: string | null = null): Promise<number> {
        let total = 0;
        for (const id of machineIds) total += await LogDeletion.query(id, scope, upTo, connection).count();
        return total;
    }

    static async run(machineIds: number[], scope: Scope, upTo: number, connection: string | null = null): Promise<number> {
        const name = connection ?? LogStore.ours();
        let deleted = 0;

        for (const machineId of machineIds) {
            let after = 0;
            let rows: LogEntry[];
            do {
                rows = await LogDeletion.query(machineId, scope, upTo, name)
                    .where('id', '>', after)
                    .orderBy('id')
                    .limit(LogDeletion.CHUNK)
                    .select('id', 'machine_id', 'service', 'logged_at', 'level')
                    .get();
                if (rows.length === 0) break;
                after = Math.max(...rows.map((row) => row.id));

                const batch = rows;
                await connectionTransaction(name, async () => {
                    deleted += await LogEntry.query().onConnection(name).whereIn('id', batch.map((row) => row.id)).delete();
                    await LogCounts.subtract(
                        batch.map((row) => ({ machine_id: row.machine_id, service: row.service, logged_at: row.logged_at, level: row.level })),
                        name,
                    );
                });
            } while (rows.length === LogDeletion.CHUNK);
        }

        return deleted;
    }
}
