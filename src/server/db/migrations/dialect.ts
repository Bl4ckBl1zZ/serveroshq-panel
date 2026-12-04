/**
 * Which SQL dialect a Kysely instance talks (the migrations' `Schema::getConnection()->getDriverName()`).
 *
 *   if (dialectOf(db) === 'mysql') { ... }
 */
import { MysqlAdapter, PostgresAdapter, SqliteAdapter, type Kysely } from 'kysely';
import type { Dialect } from './blueprint';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function dialectOf(db: Kysely<any>): Dialect {
    const adapter = db.getExecutor().adapter;
    if (adapter instanceof SqliteAdapter) return 'sqlite';
    if (adapter instanceof PostgresAdapter) return 'pgsql';
    if (adapter instanceof MysqlAdapter) return 'mysql';
    throw new Error(`Unsupported database adapter: ${adapter.constructor.name}`);
}
