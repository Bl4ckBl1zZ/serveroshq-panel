/**
 * App\Support\Install\DatabaseSetup (app/Support/Install/DatabaseSetup.php): tries a database,
 * switches the panel to it, and says what's left to set up in it.
 *
 * The panel's connection is `db()`, opened once at boot from the environment. `use()` switches it
 * for the whole process (`setDb`), as PHP's next requests would after reading the new .env, and
 * remembers its name: a `database.default` naming any other connection is opened from its config
 * to check it, as Laravel would.
 *
 * Migrations: the port's schema is one Kysely baseline that lays down what Laravel's migrations
 * made and records them in `migrations`. What's left to set up is counted in Laravel's migrations
 * the baseline still has to record, plus any Kysely migration after it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sql, type Kysely } from 'kysely';
import { createDb, setDb, type Driver } from '@/server/db';
import { createMigrator, laravelInstallState } from '@/server/db/migrator';
import { LARAVEL_MIGRATIONS } from '@/server/db/migrations/baseline.tables';
import { BASELINE_MIGRATION } from '@/server/db/migrations';
import { config, setConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { env } from '@/server/laravel/env';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;
type Bag = Record<string, unknown>;

export type SetupDriver = 'pgsql' | 'mysql' | 'mariadb' | 'sqlite';

export interface DatabaseSettings {
    driver: string;
    host?: string | null;
    port?: string | number | null;
    database: string;
    username?: string | null;
    password?: string | null;
}

export interface DatabaseStatus {
    connected: boolean;
    error: string | null;
    driver: string | null;
    pending: number;
    ready: boolean;
}

const CONNECTION = 'serveros_install';
const LIVE_KEY = 'install.database.live';

const LABELS: Record<string, string> = { pgsql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', sqlite: 'SQLite' };

/** The Node driver each database needs (PHP: its PDO extension). */
const MODULES: Record<string, string> = { pgsql: 'pg', mysql: 'mysql2', mariadb: 'mysql2', sqlite: 'better-sqlite3' };

const isFile = (p: string): boolean => {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
};

const writable = (p: string): boolean => {
    try {
        fs.accessSync(p, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
};

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class DatabaseSetup {
    static readonly LABELS = LABELS;

    static readonly MODULES = MODULES;

    static readonly KEYS = ['DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD'];

    /** Which databases the panel has a driver for. */
    static async availableDrivers(): Promise<Record<'pgsql' | 'mysql' | 'sqlite', boolean>> {
        return {
            pgsql: await DatabaseSetup.loads('pgsql'),
            mysql: await DatabaseSetup.loads('mysql'),
            sqlite: await DatabaseSetup.loads('sqlite'),
        };
    }

    /** Literal imports, so the bundler keeps them. */
    private static async loads(driver: string): Promise<boolean> {
        try {
            if (driver === 'pgsql') await import('pg');
            else if (driver === 'mysql' || driver === 'mariadb') await import('mysql2');
            else if (driver === 'sqlite') await import('better-sqlite3');
            else return false;
            return true;
        } catch {
            return false;
        }
    }

    /** The name of the connection `db()` serves. */
    private static liveName(): string {
        return app.make<string>(LIVE_KEY, () => String(env('DB_CONNECTION', 'sqlite') ?? 'sqlite'));
    }

    async status(): Promise<DatabaseStatus> {
        const name = String(config('database.default') ?? '');
        const cfg = (config<Bag | null>(`database.connections.${name}`, null) ?? {}) as Bag;
        const driver = typeof cfg.driver === 'string' ? cfg.driver : null;

        let database: AnyDb;
        let opened = false;
        try {
            if (name === DatabaseSetup.liveName()) {
                const { db } = await import('@/server/db');
                database = db() as unknown as AnyDb;
            } else {
                database = await DatabaseSetup.open(cfg);
                opened = true;
            }
            await sql`select 1`.execute(database);
        } catch (e) {
            return { connected: false, error: DatabaseSetup.plainError(e, cfg), driver, pending: 0, ready: false };
        }

        try {
            const pending = (await this.pendingOn(database)).length;

            return { connected: true, error: null, driver, pending, ready: pending === 0 };
        } finally {
            if (opened) await database.destroy().catch(() => undefined);
        }
    }

    /** What's left to set up in the panel's database. */
    async pending(): Promise<string[]> {
        const { db } = await import('@/server/db');

        return this.pendingOn(db() as unknown as AnyDb);
    }

    private async pendingOn(database: AnyDb): Promise<string[]> {
        const migrations = await createMigrator(database).getMigrations();
        const names: string[] = [];
        for (const migration of migrations) {
            if (migration.executedAt !== undefined) continue;
            names.push(...(migration.name === BASELINE_MIGRATION ? await DatabaseSetup.baselineSteps(database) : [migration.name]));
        }

        return names;
    }

    /** Laravel's migrations the baseline still lays down, or the baseline itself on a database Laravel set up. */
    private static async baselineSteps(database: AnyDb): Promise<string[]> {
        const state = await laravelInstallState(database);
        if (state === 'none' || state === 'empty') return [...LARAVEL_MIGRATIONS];
        if (state === 'current') return [BASELINE_MIGRATION];
        const ran = new Set((await sql<{ migration: string }>`select ${sql.ref('migration')} from ${sql.table('migrations')}`.execute(database)).rows.map((row) => row.migration));

        return LARAVEL_MIGRATIONS.filter((name) => !ran.has(name));
    }

    /**
     * Runs what's left, one Kysely migration at a time, calling `step` for each of the names
     * `pending()` counted as it's done.
     */
    async migrate(step: () => void | Promise<void>): Promise<void> {
        const { db } = await import('@/server/db');
        const database = db() as unknown as AnyDb;
        const migrator = createMigrator(database);
        for (;;) {
            const next = (await migrator.getMigrations()).find((migration) => migration.executedAt === undefined);
            if (next === undefined) return;
            const steps = next.name === BASELINE_MIGRATION ? await DatabaseSetup.baselineSteps(database) : [next.name];
            const { error, results = [] } = await migrator.migrateUp();
            if (error) throw error instanceof Error ? error : new Error(String(error));
            if (results.length === 0) return;
            for (let i = 0; i < steps.length; i++) await step();
        }
    }

    async test(settings: DatabaseSettings): Promise<{ error: string | null; driver: string }> {
        let driver = settings.driver;
        if (!(await DatabaseSetup.loads(driver))) {
            return { error: `The panel can’t talk to ${LABELS[driver] ?? driver} yet: its ${MODULES[driver] ?? driver} package is missing. Install the panel’s packages again, then restart it.`, driver };
        }

        if (driver === 'sqlite') {
            const error = DatabaseSetup.prepareSqlite(settings.database);
            if (error !== null) return { error, driver };
        }

        const cfg = this.connectionConfig(settings);
        let database: AnyDb | null = null;
        try {
            database = await DatabaseSetup.open(cfg);
            await sql`select 1`.execute(database);
            if (driver === 'mysql') {
                const row = (await sql<{ version: string }>`select version() as version`.execute(database)).rows[0];
                if (String(row?.version ?? '').toLowerCase().includes('mariadb')) driver = 'mariadb';
            }

            return { error: null, driver };
        } catch (e) {
            return { error: DatabaseSetup.plainError(e, cfg), driver };
        } finally {
            await database?.destroy().catch(() => undefined);
        }
    }

    /** Switches the panel to these settings, for this process. */
    async use(settings: DatabaseSettings): Promise<void> {
        const cfg = this.connectionConfig(settings);
        setConfig({ [`database.connections.${CONNECTION}`]: cfg, 'database.default': CONNECTION });
        const previous = DatabaseSetup.opened;
        DatabaseSetup.opened = await DatabaseSetup.open(cfg);
        setDb(DatabaseSetup.opened as never, String(cfg.driver) as Driver);
        app.instance(LIVE_KEY, CONNECTION);
        // Close the connection an earlier switch opened, so its pool doesn't stay open. The one the
        // panel booted with isn't ours to close.
        await previous?.destroy().catch(() => undefined);
    }

    /** The connection the last use() opened. */
    private static opened: AnyDb | null = null;

    static envValues(settings: DatabaseSettings): Record<string, string> {
        if (settings.driver === 'sqlite') {
            return { DB_CONNECTION: 'sqlite', DB_DATABASE: settings.database, DB_HOST: '', DB_PORT: '', DB_USERNAME: '', DB_PASSWORD: '' };
        }

        return {
            DB_CONNECTION: settings.driver,
            DB_HOST: String(settings.host ?? ''),
            DB_PORT: String(settings.port ?? ''),
            DB_DATABASE: settings.database,
            DB_USERNAME: String(settings.username ?? ''),
            DB_PASSWORD: String(settings.password ?? ''),
        };
    }

    private connectionConfig(settings: DatabaseSettings): Bag {
        const driver = settings.driver;
        const base = { ...((config<Bag | null>(`database.connections.${driver}`, null) ?? {}) as Bag) };
        delete base.url;

        if (driver === 'sqlite') return { ...base, driver: 'sqlite', database: settings.database };

        return {
            ...base,
            driver,
            host: settings.host ?? '127.0.0.1',
            port: settings.port ?? (driver === 'pgsql' ? '5432' : '3306'),
            database: settings.database,
            username: settings.username ?? '',
            password: settings.password ?? '',
        };
    }

    /** Opens a connection from its config, as Laravel's connectors would: a missing SQLite file is an error. */
    private static async open(cfg: Bag): Promise<AnyDb> {
        const driver = String(cfg.driver ?? '') as Driver;
        if (!['sqlite', 'pgsql', 'mysql', 'mariadb'].includes(driver)) throw new Error(`Unsupported driver [${driver}].`);
        const database = String(cfg.database ?? '');
        if (driver === 'sqlite' && database !== ':memory:' && !isFile(database)) {
            throw new Error(`Database file at path [${database}] does not exist. Ensure this is an absolute path to the database.`);
        }
        const url = typeof cfg.url === 'string' && cfg.url !== '' ? cfg.url : null;

        return (await createDb({
            driver,
            database,
            url,
            host: cfg.host === undefined || cfg.host === null ? undefined : String(cfg.host),
            port: cfg.port === undefined || cfg.port === null || cfg.port === '' ? undefined : Number(cfg.port),
            username: cfg.username === undefined || cfg.username === null ? undefined : String(cfg.username),
            password: cfg.password === undefined || cfg.password === null ? undefined : String(cfg.password),
            foreignKeys: cfg.foreign_key_constraints === undefined ? true : Boolean(cfg.foreign_key_constraints),
        })) as unknown as AnyDb;
    }

    private static prepareSqlite(file: string): string | null {
        if (!file.startsWith('/')) return 'Give the full path to the database file, starting with /.';
        if (isFile(file)) return writable(file) ? null : `The panel can’t write to ${file}. Give the web server’s user that file and its folder.`;
        const dir = path.dirname(file);
        let isDir = false;
        try {
            isDir = fs.statSync(dir).isDirectory();
        } catch {
            isDir = false;
        }
        if (!isDir) return `There’s no folder ${dir}. Make it first, or pick another path.`;
        try {
            if (!writable(dir)) throw new Error('not writable');
            fs.closeSync(fs.openSync(file, 'a'));
        } catch {
            return `The panel can’t make a file in ${dir}. Give the web server’s user that folder.`;
        }

        return null;
    }

    static plainError(e: unknown, cfg: Bag): string {
        const text = message(e);
        const lower = text.toLowerCase();
        const driver = String(cfg.driver ?? '');
        const where = String(cfg.host ?? '127.0.0.1') + ':' + String(cfg.port ?? '');
        const database = String(cfg.database ?? '');

        if (lower.includes('cannot find module') || lower.includes('could not find driver')) {
            return `The panel can’t talk to ${LABELS[driver] ?? driver} yet: its ${MODULES[driver] ?? driver} package is missing. Install the panel’s packages again, then restart it.`;
        }
        if (driver === 'sqlite' && (lower.includes('does not exist') || lower.includes('unable to open') || lower.includes('cannot open'))) {
            return `Couldn’t open the database file ${database}.`;
        }
        if (lower.includes('password authentication failed') || lower.includes('access denied') || lower.includes('28p01') || lower.includes('er_access_denied')) {
            return 'The database turned down that username and password.';
        }
        if (lower.includes('does not exist') || lower.includes('unknown database') || lower.includes('er_bad_db_error')) {
            return `There’s no database called ${database} there. Make it first (an empty one is fine), then try again.`;
        }
        if (
            ['refused', 'timed out', 'timeout', 'could not translate host', 'name or service not known', 'getaddrinfo', 'no route to host', 'connection to server', 'econnrefused', 'enotfound', 'ehostunreach', 'etimedout'].some((needle) =>
                lower.includes(needle),
            )
        ) {
            return `Couldn’t reach a database at ${where}. Check the host and port, that it’s running, and that it accepts connections from this server.`;
        }

        return 'Couldn’t connect: ' + DatabaseSetup.scrub(text.split('\n')[0] || text, cfg);
    }

    private static scrub(text: string, cfg: Bag): string {
        const password = String(cfg.password ?? '');

        return (password !== '' ? text.replaceAll(password, '••••') : text).replace(/\s*\(Connection: [\s\S]*$/, '').trim();
    }
}
