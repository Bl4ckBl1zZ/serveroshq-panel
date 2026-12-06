/**
 * The migrate commands (Laravel's `php artisan migrate`, `migrate:status`, `migrate:fresh`,
 * `migrate:rollback`).
 *
 *   npm run migrate                                   # = tsx src/server/db/cli.ts migrate
 *   npx tsx src/server/db/cli.ts migrate:status
 *   npx tsx src/server/db/cli.ts migrate:rollback [--step=N] [--force]
 *   npx tsx src/server/db/cli.ts migrate:fresh [--force]
 *
 * `migrate` runs what `artisan migrate` runs: the port's migrations, then the ported Laravel
 * migrations and the installed packages' (src/server/packages.ts, Extensions::addMigrations) in
 * name order. The connection comes from DB_* in the environment or the app root's .env, like
 * config/database.php. migrate:fresh drops every table: it runs
 * without --force only on SQLite (a file or :memory:) when APP_ENV is not production.
 */
import { fileURLToPath } from 'node:url';
import { createDb, dbConfigFromEnv, type DbConfig } from './index';
import { envString, loadEnvFiles } from '@/server/laravel/env';
import { BASELINE_MIGRATION } from './migrations';
import { laravelInstallState, listTables, migrateAll, migrateFresh, migrationStatus } from './migrator';
import { lastBatchSize, MigrationNotPortedError, pendingLaravelMigrations, rollbackLaravelMigrations, type LaravelMigration } from './laravelMigrations';

/** The installed packages' migrations: their server entries register on the Extensions boot. */
async function packageMigrations(): Promise<Record<string, LaravelMigration>> {
    // The panel's own providers that register into the Extensions (src/server/providers).
    await import('@/server/providers');
    await import('@/server/packages');
    const { extensions } = await import('@/server/support/Extensions/Extensions');
    return extensions().migrations();
}

function describe(cfg: DbConfig): string {
    if (cfg.driver === 'sqlite') return `sqlite ${cfg.database}`;
    if (cfg.url) return `${cfg.driver} ${cfg.url.replace(/\/\/[^@/]*@/, '//***@')}`;
    return `${cfg.driver} ${cfg.username}@${cfg.host}:${cfg.port}/${cfg.database}`;
}

export async function run(argv: string[], out: (line: string) => void = console.log): Promise<number> {
    const [command = 'migrate', ...rest] = argv;
    const force = rest.includes('--force');
    loadEnvFiles();
    const cfg = dbConfigFromEnv();
    if (command === 'migrate:fresh' && !force) {
        if (cfg.driver !== 'sqlite' || envString('APP_ENV') === 'production') {
            out(`migrate:fresh drops every table of ${describe(cfg)}. Run it again with --force to go ahead.`);
            return 1;
        }
    }
    if (command === 'migrate:rollback' && !force && envString('APP_ENV') === 'production') {
        out('The application is in production. Run it again with --force to go ahead.');
        return 1;
    }
    if (!['migrate', 'migrate:status', 'migrate:fresh', 'migrate:rollback'].includes(command)) {
        out(`Unknown command "${command}". Use migrate, migrate:status, migrate:rollback [--step=N] [--force] or migrate:fresh [--force].`);
        return 1;
    }
    const packaged = await packageMigrations();
    const db = await createDb(cfg);
    try {
        if (command === 'migrate:status') {
            for (const m of await migrationStatus(db)) {
                out(`${m.ran ? 'Ran    ' : 'Pending'}  ${m.name}${m.executedAt ? `  (${m.executedAt.toISOString()})` : ''}`);
            }
            const pending = (await listTables(db)).includes('migrations') ? await pendingLaravelMigrations(db, packaged) : Object.keys(packaged).sort();
            for (const name of pending) out(`Pending  ${name}`);
            return 0;
        }
        if (command === 'migrate:rollback') {
            const step = Number(/^--step=(\d+)$/.exec(rest.find((a) => a.startsWith('--step=')) ?? '')?.[1] ?? 0);
            try {
                const names = await rollbackLaravelMigrations(db, step > 0 ? step : await lastBatchSize(db), packaged);
                if (!names.length) out('Nothing to rollback.');
                for (const name of names) out(`Rolled back  ${name}`);
                return 0;
            } catch (e) {
                if (!(e instanceof MigrationNotPortedError)) throw e;
                out(e.message);
                return 1;
            }
        }
        if (command === 'migrate:fresh') {
            out(`Dropping all tables of ${describe(cfg)}.`);
            for (const name of await migrateFresh(db, packaged)) out(`Migrated  ${name}`);
            return 0;
        }
        const pending = (await migrationStatus(db)).filter((m) => !m.ran);
        if (pending.some((m) => m.name === BASELINE_MIGRATION) && (await laravelInstallState(db)) === 'current') {
            out('Found an existing Laravel schema: the baseline is marked as run without changing it.');
        }
        const names = await migrateAll(db, packaged);
        if (!names.length) out('Nothing to migrate.');
        for (const name of names) out(`Migrated  ${name}`);
        return 0;
    } catch (e) {
        out(e instanceof Error ? e.message : String(e));
        return 1;
    } finally {
        await db.destroy();
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    run(process.argv.slice(2)).then((code) => process.exit(code));
}
