/**
 * The baseline migration: every table Laravel's migrations created (113, including
 * Laravel's own `migrations` table), compiled for the connection's dialect from
 * baseline.tables.ts.
 *
 * Existing Laravel installs: when the database already has Laravel's `migrations`
 * table with the last Laravel migration in it, the schema is already there, so the
 * baseline does nothing (Kysely still records it as run) and `migrations` is left
 * alone. A Laravel install that is behind is refused: upgrade it with the last PHP
 * release first. On a fresh database the baseline also records every Laravel
 * migration in `migrations` (batch 1), as `php artisan migrate` would have.
 */
import crypto from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { compileSchema } from './blueprint';
import { baselineTables, LARAVEL_MIGRATIONS, LATEST_LARAVEL_MIGRATION } from './baseline.tables';
import { dialectOf } from './dialect';

export type LaravelInstallState = 'none' | 'empty' | 'current' | 'outdated';

/** Whether the database holds a Laravel schema: none, empty (reset), current (latest migration ran) or outdated. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function laravelInstallState(db: Kysely<any>): Promise<LaravelInstallState> {
    const dialect = dialectOf(db);
    // Introspect rather than try/catch: a failed query aborts a pgsql transaction.
    const exists =
        dialect === 'sqlite'
            ? await sql<{ n: number }>`select count(*) as n from sqlite_master where type = 'table' and name = 'migrations'`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ n: number }>`select count(*)::int as n from pg_catalog.pg_tables where schemaname = current_schema() and tablename = 'migrations'`.execute(db)
              : await sql<{ n: number }>`select count(*) as n from information_schema.tables where table_schema = database() and table_name = 'migrations'`.execute(db);
    if (Number(exists.rows[0]?.n ?? 0) === 0) return 'none';
    // An empty `migrations` table (what migrate:reset leaves): every migration runs again.
    const rows = await sql<{ n: number }>`select count(*) as n from ${sql.table('migrations')}`.execute(db);
    if (Number(rows.rows[0]?.n ?? 0) === 0) return 'empty';
    const latest = await sql<{ n: number }>`select count(*) as n from ${sql.table('migrations')} where ${sql.ref('migration')} = ${LATEST_LARAVEL_MIGRATION}`.execute(db);
    return Number(latest.rows[0]?.n ?? 0) > 0 ? 'current' : 'outdated';
}

export const baseline: Migration = {
    async up(db) {
        const state = await laravelInstallState(db);
        if (state === 'current') return;
        if (state === 'outdated') {
            throw new Error(
                `This database has Laravel's migrations table but not its last migration (${LATEST_LARAVEL_MIGRATION}). ` +
                    'Run `php artisan migrate` with the last PHP release first, then run these migrations.',
            );
        }
        if (state === 'empty') await db.schema.dropTable('migrations').execute();
        for (const statement of compileSchema(baselineTables, dialectOf(db))) {
            await sql.raw(statement).execute(db);
        }
        // 2026_12_08_000000_create_install_identity_table inserts the one identity row (no users yet, so
        // 2026_12_09's set_up_at backfill leaves it null). It's the only Laravel migration that writes data a fresh database keeps.
        await db
            .insertInto('install_identity' as never)
            .values({ id: 1, install_id: crypto.randomUUID(), created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') } as never)
            .execute();
        const rows = LARAVEL_MIGRATIONS.map((migration) => ({ migration, batch: 1 }));
        for (let i = 0; i < rows.length; i += 200) {
            await db
                .insertInto('migrations' as never)
                .values(rows.slice(i, i + 200) as never)
                .execute();
        }
    },
};
