/**
 * Laravel migrations ported with their up() and down(), by name, for `migrate:rollback` and
 * `migrate` over Laravel's own `migrations` table (console/framework.ts). A package's migrations
 * (Extensions::addMigrations) are passed in as `packaged` and live in the same table, so one that
 * ran under Laravel is not run again.
 *
 * The baseline (../migrations/2027_01_01_000001_baseline.ts) creates the schema after every Laravel
 * migration and records each in `migrations`, so on a normal install these never run. Rolled
 * back, a migration's row is gone and `migrate` runs its up() again. A migration missing
 * here can't be rolled back: `migrate:rollback` refuses it.
 *
 *   await rollbackLaravelMigrations(db, 1);   // [names rolled back]
 *   await runPendingLaravelMigrations(db);    // [names migrated]
 */
import { sql, type Kysely } from 'kysely';
import { dialectOf } from '../migrations/dialect';
import { createTags } from './2027_01_01_000000_create_tags';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export interface LaravelMigration {
    up(db: AnyDb): Promise<void>;
    down(db: AnyDb): Promise<void>;
}

export const laravelMigrations: Record<string, LaravelMigration> = {
    '2027_01_01_000000_create_tags': createTags,
};

export class MigrationNotPortedError extends Error {}

/**
 * The ported migrations and a package's (Extensions::addMigrations), by name. A package can't
 * reuse a name the panel has.
 */
export function withPackageMigrations(packaged: Record<string, LaravelMigration> = {}): Record<string, LaravelMigration> {
    const clash = Object.keys(packaged).find((name) => name in laravelMigrations);
    if (clash) throw new Error(`A package's migration ${clash} has the name of one of the panel's.`);
    return { ...laravelMigrations, ...packaged };
}

/** Laravel wraps a migration in a transaction where DDL is transactional (PostgreSQL). */
async function inSchemaTransaction(db: AnyDb, fn: (db: AnyDb) => Promise<void>): Promise<void> {
    if (dialectOf(db) === 'pgsql' && !db.isTransaction) {
        await db.transaction().execute((trx) => fn(trx));
        return;
    }
    await fn(db);
}

async function ran(db: AnyDb): Promise<{ migration: string; batch: number }[]> {
    const rows = await db.selectFrom('migrations').select(['migration', 'batch']).orderBy('batch', 'desc').orderBy('migration', 'desc').execute();
    return rows.map((r) => ({ migration: String(r.migration), batch: Number(r.batch) }));
}

/**
 * Migrator::rollback with --step: the last `steps` migrations by batch then name, newest first.
 * Throws MigrationNotPortedError (before changing anything) when one has no ported down().
 */
export async function rollbackLaravelMigrations(db: AnyDb, steps: number, packaged: Record<string, LaravelMigration> = {}): Promise<string[]> {
    const all = withPackageMigrations(packaged);
    const last = (await ran(db)).slice(0, Math.max(0, steps));
    const missing = last.find((m) => !(m.migration in all));
    if (missing) throw new MigrationNotPortedError(`The migration ${missing.migration} is not ported, so it can't be rolled back.`);
    for (const { migration } of last) {
        await inSchemaTransaction(db, async (conn) => {
            await all[migration].down(conn);
            await conn.deleteFrom('migrations').where('migration', '=', migration).execute();
        });
    }
    return last.map((m) => m.migration);
}

/** The rollback steps that make up the last batch (migrate:rollback without --step). */
export async function lastBatchSize(db: AnyDb): Promise<number> {
    const rows = await ran(db);
    return rows.filter((r) => r.batch === rows[0]?.batch).length;
}

/** The ported and package migrations missing from `migrations`, in name order. */
export async function pendingLaravelMigrations(db: AnyDb, packaged: Record<string, LaravelMigration> = {}): Promise<string[]> {
    const done = new Set((await ran(db)).map((m) => m.migration));
    return Object.keys(withPackageMigrations(packaged))
        .filter((name) => !done.has(name))
        .sort();
}

/** The next batch number of `migrations`. */
export async function nextBatch(db: AnyDb): Promise<number> {
    const max = await sql<{ batch: number | null }>`select max(${sql.ref('batch')}) as batch from ${sql.table('migrations')}`.execute(db);
    return Number(max.rows[0]?.batch ?? 0) + 1;
}

/** Run one ported or package migration and record it in `migrations` under `batch`. */
export async function runLaravelMigration(db: AnyDb, migration: string, batch: number, packaged: Record<string, LaravelMigration> = {}): Promise<void> {
    const all = withPackageMigrations(packaged);
    await inSchemaTransaction(db, async (conn) => {
        await all[migration].up(conn);
        await conn.insertInto('migrations').values({ migration, batch }).execute();
    });
}

/** Migrator::run for the ported and package migrations missing from `migrations`, in name order, as one new batch. */
export async function runPendingLaravelMigrations(db: AnyDb, packaged: Record<string, LaravelMigration> = {}): Promise<string[]> {
    const pending = await pendingLaravelMigrations(db, packaged);
    if (pending.length === 0) return [];
    const batch = await nextBatch(db);
    for (const migration of pending) await runLaravelMigration(db, migration, batch, packaged);
    return pending;
}
