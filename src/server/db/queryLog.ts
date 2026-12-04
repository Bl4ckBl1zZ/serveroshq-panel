/**
 * QueryExecuted for every Kysely instance (the `log` option of each connection): listeners get
 * the SQL and how long it took. Pulse's SlowQueries recorder listens.
 */
import type { LogEvent } from 'kysely';

export interface QueryExecuted {
    sql: string;
    bindings: readonly unknown[];
    /** Milliseconds. */
    time: number;
}

export const queryListeners: ((query: QueryExecuted) => void)[] = [];

/** Kysely's `log` option. */
export function queryLog(event: LogEvent): void {
    if (event.level !== 'query' || queryListeners.length === 0) return;
    const query = { sql: event.query.sql, bindings: event.query.parameters, time: event.queryDurationMillis };
    for (const listener of queryListeners) {
        try {
            listener(query);
        } catch {
            // A listener never breaks a query.
        }
    }
}
