/**
 * Runs the schema migrations (Laravel's Migrator: `php artisan migrate`,
 * `migrate:status`, `migrate:fresh`).
 *
 *   await migrateAll(db, packaged);       // `migrate`: the port's, the ported Laravel and the packages' migrations
 *   await migrateToLatest(db);            // the port's own migrations alone
 *   await migrationStatus(db);            // [{ name, ran, executedAt }]
 *   await migrateFresh(db);               // drop every table, then migrate
 *
 * Kysely records runs in `kysely_migration` / `kysely_migration_lock`. Laravel's own
 * `migrations` table is a normal table of the schema: the baseline creates it on a
 * fresh database and leaves it alone on an existing Laravel install (see
 * migrations/2027_01_01_000001_baseline.ts).
 */
import { sql, type Kysely } from 'kysely';
import { Migrator, type MigrationResult } from 'kysely/migration';
import { BASELINE_MIGRATION, migrations } from './migrations';
import { nextBatch, pendingLaravelMigrations, runLaravelMigration, type LaravelMigration } from './laravelMigrations';
import { dialectOf } from './migrations/dialect';

export { laravelInstallState } from './migrations/2027_01_01_000001_baseline';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export function createMigrator(db: AnyDb): Migrator {
    return new Migrator({
        db,
        provider: { getMigrations: async () => migrations },
    });
}

export class MigrationError extends Error {
    constructor(
        message: string,
        readonly results: MigrationResult[],
        override readonly cause?: unknown,
    ) {
        super(message);
    }
}

function throwOnError(error: unknown, results: MigrationResult[]): void {
    if (!error) return;
    const failed = results.find((r) => r.status === 'Error');
    const reason = error instanceof Error ? error.message : String(error);
    throw new MigrationError(failed ? `Migration ${failed.migrationName} failed: ${reason}` : `Migrating failed: ${reason}`, results, error);
}

/**
 * `migrate`: the port's migrations (the baseline first, which makes Laravel's `migrations` table),
 * then everything pending in name order: the port's later migrations, the ported Laravel ones
 * and a package's (Extensions::addMigrations). The last two are recorded in `migrations` as one
 * new batch, so `migrate:rollback` takes them back. Returns the names that ran.
 */
export async function migrateAll(db: AnyDb, packaged: Record<string, LaravelMigration> = {}): Promise<string[]> {
    return withMigrationLock(db, () => runPending(db, packaged));
}

/** pg_advisory_lock key for `migrate` ('srvosmig' as bytes). */
const PG_MIGRATE_LOCK = 0x7372766f736d6967n;
const MYSQL_MIGRATE_LOCK_TIMEOUT = 600;

/**
 * Runs `fn` while holding a database-wide lock, so two `migrate` runs at once (two containers
 * starting together) don't both run the same Laravel or package migration. Kysely's own lock
 * only covers the port's migrations. The lock is a session lock held on one pooled connection;
 * `fn` uses the others. SQLite needs none: a second writer waits on the file lock.
 */
export async function withMigrationLock<T>(db: AnyDb, fn: () => Promise<T>): Promise<T> {
    const dialect = dialectOf(db);
    if (dialect === 'sqlite') return fn();
    return db.connection().execute(async (conn) => {
        if (dialect === 'pgsql') {
            await sql`select pg_advisory_lock(${sql.lit(PG_MIGRATE_LOCK.toString())}::bigint)`.execute(conn);
            try {
                return await fn();
            } finally {
                await sql`select pg_advisory_unlock(${sql.lit(PG_MIGRATE_LOCK.toString())}::bigint)`.execute(conn);
            }
        }
        const name = sql`concat('serveros_migrate:', database())`;
        const got = await sql<{ got: number | null }>`select get_lock(${name}, ${sql.lit(MYSQL_MIGRATE_LOCK_TIMEOUT)}) as got`.execute(conn);
        if (Number(got.rows[0]?.got) !== 1) throw new Error('Another migrate run holds the migration lock.');
        try {
            return await fn();
        } finally {
            await sql`select release_lock(${name})`.execute(conn);
        }
    });
}

async function runPending(db: AnyDb, packaged: Record<string, LaravelMigration>): Promise<string[]> {
    const migrator = createMigrator(db);
    const ran: string[] = [];
    const upTo = async (name: string) => {
        // PostgreSQL builds large indexes concurrently outside a transaction, under the install migration lock.
        const concurrent = name === '2027_01_11_000001_add_lookup_indexes' && dialectOf(db) === 'pgsql' && !db.isTransaction;
        const { error, results = [] } = await migrator.migrateTo(name, { disableTransactions: concurrent });
        throwOnError(error, results);
        ran.push(...results.filter((r) => r.direction === 'Up' && r.status === 'Success').map((r) => r.migrationName));
    };
    if ((await migrationStatus(db)).some((m) => m.name === BASELINE_MIGRATION && !m.ran)) await upTo(BASELINE_MIGRATION);
    const own = (await migrationStatus(db)).filter((m) => !m.ran).map((m) => m.name);
    const laravel = await pendingLaravelMigrations(db, packaged);
    const clash = laravel.find((name) => name in migrations);
    if (clash) throw new Error(`The migration ${clash} is both one of the port's and in Laravel's migrations.`);
    let batch: number | null = null;
    for (const name of [...own, ...laravel].sort()) {
        if (name in migrations) {
            await upTo(name);
            continue;
        }
        batch ??= await nextBatch(db);
        await runLaravelMigration(db, name, batch, packaged);
        ran.push(name);
    }
    return ran;
}

/** Runs every pending migration; throws (with the per-migration results) if one fails. */
export async function migrateToLatest(db: AnyDb): Promise<MigrationResult[]> {
    const { error, results = [] } = await createMigrator(db).migrateToLatest();
    if (error) {
        const failed = results.find((r) => r.status === 'Error');
        const reason = error instanceof Error ? error.message : String(error);
        throw new MigrationError(failed ? `Migration ${failed.migrationName} failed: ${reason}` : `Migrating failed: ${reason}`, results, error);
    }
    return results;
}

export interface MigrationStatus {
    name: string;
    ran: boolean;
    executedAt: Date | null;
}

export async function migrationStatus(db: AnyDb): Promise<MigrationStatus[]> {
    const list = await createMigrator(db).getMigrations();
    return list.map((m) => ({ name: m.name, ran: m.executedAt !== undefined, executedAt: m.executedAt ?? null }));
}

/** The tables of the connection's current database / schema. */
export async function listTables(db: AnyDb): Promise<string[]> {
    const dialect = dialectOf(db);
    const rows =
        dialect === 'sqlite'
            ? await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ name: string }>`select tablename as name from pg_catalog.pg_tables where schemaname = current_schema() order by tablename`.execute(db)
              : await sql<{ name: string }>`select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' order by table_name`.execute(db);
    return rows.rows.map((r) => r.name);
}

/** Drops every table (Laravel's Schema::dropAllTables). */
export async function dropAllTables(db: AnyDb): Promise<void> {
    const dialect = dialectOf(db);
    const tables = await listTables(db);
    if (!tables.length) return;
    if (dialect === 'pgsql') {
        await sql`drop table ${sql.join(tables.map((t) => sql.table(t)))} cascade`.execute(db);
        return;
    }
    // Foreign key checks are per connection: keep the pragma / variable and the drops on one.
    await db.connection().execute(async (conn) => {
        if (dialect === 'sqlite') {
            const before = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(conn);
            await sql`pragma foreign_keys = off`.execute(conn);
            try {
                for (const t of tables) await sql`drop table ${sql.table(t)}`.execute(conn);
            } finally {
                if (before.rows[0]?.foreign_keys) await sql`pragma foreign_keys = on`.execute(conn);
            }
            return;
        }
        const before = await sql<{ checks: number | string }>`select @@foreign_key_checks as checks`.execute(conn);
        await sql`set foreign_key_checks = 0`.execute(conn);
        try {
            await sql`drop table ${sql.join(tables.map((t) => sql.table(t)))}`.execute(conn);
        } finally {
            if (Number(before.rows[0]?.checks) === 1) await sql`set foreign_key_checks = 1`.execute(conn);
        }
    });
}

/** Drops every table and runs all migrations again (a package's too). Destructive: callers guard it. */
export async function migrateFresh(db: AnyDb, packaged: Record<string, LaravelMigration> = {}): Promise<string[]> {
    await dropAllTables(db);
    return migrateAll(db, packaged);
}
