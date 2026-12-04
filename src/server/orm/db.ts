/**
 * The connection as the ORM uses it: untyped, because models name their table
 * at runtime (`static table = 'users'`) while `db()` is typed per table by the
 * generated schema. Everything outside the ORM should keep using the typed `db()`.
 */
import type { Kysely } from 'kysely';
import { db } from '@/server/db';
import { connectionDb } from '@/server/db/connections';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDb = Kysely<any>;

/** The default connection, or a named one (`Builder.onConnection`, Laravel's `Model::on`). */
export function rawDb(connection?: string | null): AnyDb {
    if (connection) return connectionDb(connection);
    return db() as unknown as AnyDb;
}
