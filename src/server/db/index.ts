/**
 * The database connection (Laravel's DB facade / default connection).
 *
 *   db().selectFrom('users').selectAll().where('id', '=', 1).executeTakeFirst()
 *   await transaction(async () => { ...; afterCommit(() => send()); })
 *
 * The driver comes from DB_CONNECTION (sqlite | pgsql | mysql | mariadb) with the
 * same DB_* variables as Laravel's .env. Values are normalised so every driver
 * reads and writes what Laravel's PDO did:
 *   - writes: Date/Carbon -> 'Y-m-d H:i:s' (UTC); booleans -> 1/0 on sqlite.
 *   - reads: pg int8 -> number, pg timestamps/json -> raw strings, mysql dates -> strings.
 */
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    Kysely,
    MysqlDialect,
    OperationNodeTransformer,
    PostgresDialect,
    SqliteDialect,
    type KyselyPlugin,
    type PluginTransformQueryArgs,
    type PluginTransformResultArgs,
    type PrimitiveValueListNode,
    type QueryResult,
    type RootOperationNode,
    type Transaction,
    type UnknownRow,
    type ValueNode,
} from 'kysely';
import { env, envString } from '@/server/laravel/env';
import { databasePath } from '@/server/laravel/paths';
import type { DB } from './schema';
import { logLostConnections } from './poolErrors';
import { queryLog } from './queryLog';

export type { DB };
export type Driver = 'sqlite' | 'pgsql' | 'mysql' | 'mariadb';
export type Database = Kysely<DB>;

export interface DbConfig {
    driver: Driver;
    /** sqlite: file path or ':memory:'; others: database name. */
    database: string;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    url?: string | null;
    foreignKeys?: boolean;
    /** mysql/mariadb: MYSQL_ATTR_SSL_CA, the CA file the server's TLS certificate must chain to. */
    sslCa?: string | null;
    /** pgsql: DB_SSLMODE (libpq's sslmode). */
    sslmode?: string | null;
}

/**
 * pg's `ssl` for libpq's sslmode. `require` encrypts without checking the certificate,
 * `verify-ca` checks the chain, `verify-full` also checks the host name. pg can't fall
 * back from TLS to plain TCP, so `prefer`/`allow`/`disable` stay plain, as before.
 */
export function pgSslOptions(sslmode: unknown): { ssl?: { rejectUnauthorized: boolean; checkServerIdentity?: () => undefined } } {
    const mode = sslmode === null || sslmode === undefined ? '' : String(sslmode).toLowerCase();
    if (mode === 'require') return { ssl: { rejectUnauthorized: false } };
    if (mode === 'verify-ca') return { ssl: { rejectUnauthorized: true, checkServerIdentity: () => undefined } };
    if (mode === 'verify-full') return { ssl: { rejectUnauthorized: true } };
    return {};
}

/**
 * mysql2's `ssl` for PDO's MYSQL_ATTR_SSL_CA: TLS, with the server's certificate checked against
 * that CA file (read once when the pool opens). Nothing when it isn't set: plain TCP, as PDO.
 */
export function mysqlSslOptions(ca: unknown): { ssl?: { ca: Buffer } } {
    if (ca === null || ca === undefined || ca === '' || ca === false) return {};
    return { ssl: { ca: fs.readFileSync(String(ca)) } };
}

/** Reads the connection like config/database.php does. */
export function dbConfigFromEnv(): DbConfig {
    const driver = envString('DB_CONNECTION', 'sqlite') as Driver;
    const url = (env('DB_URL') as string | null | undefined) ?? null;
    if (driver === 'sqlite') {
        const database = envString('DB_DATABASE', databasePath('database.sqlite'));
        return { driver, database, url, foreignKeys: env('DB_FOREIGN_KEYS', true) !== false };
    }
    return {
        driver,
        url,
        host: envString('DB_HOST', '127.0.0.1'),
        port: Number(envString('DB_PORT', driver === 'pgsql' ? '5432' : '3306')),
        database: envString('DB_DATABASE', 'laravel'),
        username: envString('DB_USERNAME', driver === 'pgsql' ? 'root' : 'root'),
        password: envString('DB_PASSWORD', ''),
        sslCa: (env('MYSQL_ATTR_SSL_CA') as string | null | undefined) || null,
        ...(driver === 'pgsql' ? { sslmode: envString('DB_SSLMODE', 'prefer') } : {}),
    };
}

/** 'Y-m-d H:i:s' in UTC: how Laravel stores datetimes. */
export function toDbDateTime(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

class ValueNormaliser extends OperationNodeTransformer {
    constructor(private readonly driverName: Driver) {
        super();
    }

    normalise(value: unknown): unknown {
        if (value instanceof Date) return toDbDateTime(value);
        if (typeof value === 'boolean' && this.driverName !== 'pgsql') return value ? 1 : 0;
        return value;
    }

    protected override transformValue(node: ValueNode): ValueNode {
        return { ...node, value: this.normalise(node.value) };
    }

    protected override transformPrimitiveValueList(node: PrimitiveValueListNode): PrimitiveValueListNode {
        return { ...node, values: node.values.map((v) => this.normalise(v)) };
    }
}

/** Kysely plugin applying the write normalisation above. */
export class LaravelValuesPlugin implements KyselyPlugin {
    private readonly transformer: ValueNormaliser;
    constructor(driverName: Driver) {
        this.transformer = new ValueNormaliser(driverName);
    }
    transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
        return this.transformer.transformNode(args.node);
    }
    async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
        return args.result;
    }
}

let pgTypesConfigured = false;

async function configurePgTypes(): Promise<void> {
    if (pgTypesConfigured) return;
    pgTypesConfigured = true;
    const pg = (await import('pg')).default;
    const asNumber = (v: string) => (v === null ? null : Number(v));
    pg.types.setTypeParser(20, asNumber); // int8 (bigint / bigserial)
    pg.types.setTypeParser(1700, (v: string) => v); // numeric stays a string, like PDO
    pg.types.setTypeParser(701, asNumber); // float8
    pg.types.setTypeParser(700, asNumber); // float4
    const raw = (v: string) => v;
    pg.types.setTypeParser(1114, (v: string) => v.replace(/\.\d+$/, '')); // timestamp
    pg.types.setTypeParser(1184, raw); // timestamptz
    pg.types.setTypeParser(1082, raw); // date
    pg.types.setTypeParser(114, raw); // json
    pg.types.setTypeParser(3802, raw); // jsonb
}

/** Opens a Kysely instance for a config. Use `setDb()` to make it the default. */
export async function createDb(cfg: DbConfig): Promise<Database> {
    const plugins = [new LaravelValuesPlugin(cfg.driver)];
    if (cfg.driver === 'sqlite') {
        const BetterSqlite3 = (await import('better-sqlite3')).default;
        const sqlite = new BetterSqlite3(cfg.database);
        sqlite.pragma(`foreign_keys = ${cfg.foreignKeys === false ? 'OFF' : 'ON'}`);
        if (cfg.database !== ':memory:') {
            sqlite.pragma('journal_mode = WAL');
            sqlite.pragma('busy_timeout = 5000');
            sqlite.pragma('synchronous = NORMAL');
        }
        return new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }), plugins, log: queryLog });
    }
    if (cfg.driver === 'pgsql') {
        await configurePgTypes();
        const { Pool } = (await import('pg')).default;
        const pool = cfg.url
            ? new Pool({ connectionString: cfg.url, max: 10 })
            : new Pool({ host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.username, password: cfg.password, max: 10, ...pgSslOptions(cfg.sslmode) });
        return new Kysely<DB>({ dialect: new PostgresDialect({ pool: logLostConnections(pool) }), plugins, log: queryLog });
    }
    const mysql = await import('mysql2');
    // PHP's mysqlnd fetches the server's RSA key for caching_sha2_password (MySQL 8 default) over
    // plain TCP; mysql2 refuses unless asked, so a stock MySQL 8.4 would reject the first login.
    const common = { dateStrings: true, jsonStrings: true, supportBigNumbers: true, bigNumberStrings: false, timezone: 'Z', connectionLimit: 10, charset: 'utf8mb4', allowPublicKeyRetrieval: true, ...mysqlSslOptions(cfg.sslCa) } as const;
    const pool = cfg.url
        ? mysql.createPool({ uri: cfg.url, ...common })
        : mysql.createPool({ host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.username, password: cfg.password, ...common });
    return new Kysely<DB>({ dialect: new MysqlDialect({ pool }), plugins, log: queryLog });
}

/** Wraps an existing better-sqlite3 handle (the test harness uses this). */
export function createSqliteDbFromHandle(handle: unknown): Database {
    return new Kysely<DB>({
        dialect: new SqliteDialect({ database: handle as ConstructorParameters<typeof SqliteDialect>[0]['database'] }),
        plugins: [new LaravelValuesPlugin('sqlite')],
        log: queryLog,
    });
}

interface DbState {
    db: Database | null;
    driver: Driver;
    opening: Promise<Database> | null;
}
const globalKey = Symbol.for('serveros.db');
const g = globalThis as unknown as Record<symbol, DbState>;
const state: DbState = (g[globalKey] ??= { db: null, driver: 'sqlite', opening: null });

interface TxScope {
    trx: Transaction<DB>;
    afterCommit: (() => unknown)[];
}
// On globalThis, like `state`: every route bundle's copy of this module must see the open transaction.
const txStorage = ((g as unknown as Record<symbol, unknown>)[Symbol.for('serveros.db.tx')] ??= new AsyncLocalStorage<TxScope>()) as AsyncLocalStorage<TxScope>;

/** Install a connection as the default (boot code and the test harness call this). */
export function setDb(database: Database | null, driverName: Driver = 'sqlite'): void {
    state.db = database;
    state.driver = driverName;
}

/** Opens the env-configured connection once. Call at boot (route handler, worker, CLI). */
export async function connect(): Promise<Database> {
    if (state.db) return state.db;
    state.opening ??= (async () => {
        const cfg = dbConfigFromEnv();
        const database = await createDb(cfg);
        setDb(database, cfg.driver);
        return database;
    })();
    return state.opening;
}

/** The current connection: the open transaction if inside `transaction()`, else the default. */
export function db(): Kysely<DB> {
    const tx = txStorage.getStore();
    if (tx) return tx.trx;
    if (!state.db) throw new Error('No database connection. Call connect() at boot or setDb() in tests.');
    return state.db;
}

/** The default connection, ignoring any open transaction. */
export function baseDb(): Database {
    if (!state.db) throw new Error('No database connection. Call connect() at boot or setDb() in tests.');
    return state.db;
}

export function driver(): Driver {
    return state.driver;
}

/**
 * DB::transaction. Nested calls join the outer transaction (no savepoints).
 * `afterCommit` callbacks run once the outermost transaction commits.
 */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (txStorage.getStore()) return fn();
    const callbacks: (() => unknown)[] = [];
    const result = await baseDb()
        .transaction()
        .execute((trx) => txStorage.run({ trx, afterCommit: callbacks }, fn));
    for (const cb of callbacks) await cb();
    return result;
}

/** Run now, or after the current transaction commits (Laravel `afterCommit` / `DB::afterCommit`). */
export async function afterCommit(fn: () => unknown): Promise<void> {
    const tx = txStorage.getStore();
    if (tx) {
        tx.afterCommit.push(fn);
        return;
    }
    await fn();
}

export function inTransaction(): boolean {
    return txStorage.getStore() !== undefined;
}
