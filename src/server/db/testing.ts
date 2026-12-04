/**
 * The test database (Laravel's RefreshDatabase on SQLite :memory:).
 *
 *   const image = await schemaImage();              // migrations run once per worker
 *   const { handle, kysely } = openTestDatabase(image); // a fresh copy per test
 *   setDb(kysely, 'sqlite');
 *   ...
 *   handle.close();
 *
 * `buildSchemaDatabase()` runs the migrations on an in-memory better-sqlite3
 * database and returns its serialised bytes; `openTestDatabase()` deserialises a
 * copy (foreign keys on, like Laravel's sqlite connection) and wraps it in Kysely
 * with the same value normalisation as the app connection.
 */
import BetterSqlite3 from 'better-sqlite3';
import { createSqliteDbFromHandle, type Database } from './index';
import { migrateToLatest } from './migrator';

export interface TestDatabase {
    handle: BetterSqlite3.Database;
    kysely: Database;
}

/** Runs every migration on a new in-memory database and returns `sqlite.serialize()`. */
export async function buildSchemaDatabase(): Promise<Buffer> {
    const handle = new BetterSqlite3(':memory:');
    handle.pragma('foreign_keys = ON');
    const kysely = createSqliteDbFromHandle(handle);
    try {
        await migrateToLatest(kysely);
        return handle.serialize();
    } finally {
        await kysely.destroy();
    }
}

let cached: Promise<Buffer> | null = null;

/** `buildSchemaDatabase()` once per process (each Vitest worker builds its own). */
export function schemaImage(): Promise<Buffer> {
    cached ??= buildSchemaDatabase().catch((e: unknown) => {
        cached = null;
        throw e;
    });
    return cached;
}

/** A private in-memory copy of a schema image; closing it (or the Kysely instance) frees it. */
export function openTestDatabase(image: Buffer): TestDatabase {
    const handle = new BetterSqlite3(image);
    handle.pragma('foreign_keys = ON');
    return { handle, kysely: createSqliteDbFromHandle(handle) };
}
