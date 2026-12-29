/**
 * Named connections: Laravel's `DB::connection($name)` for connections registered at
 * runtime under `config('database.connections.<name>')` (the per-workspace log stores,
 * `logs_ws_{id}`). The default connection (`config('database.default')`) is `db()`.
 *
 *   setConfig({ 'database.connections.logs_ws_5': { driver: 'sqlite', database: '/tmp/x' } });
 *   connectionDb('logs_ws_5').selectFrom('log_entries')...
 *   await connectionTransaction('logs_ws_5', async () => { ... });
 *   await purgeConnection('logs_ws_5');                            // DB::purge
 *
 * Opened handles live in the container ('db.connections'), so a test's reset drops them.
 * The Kysely instance is made synchronously; its pool opens on the first query.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { LookupAddress } from 'node:dns';
import { existsSync } from 'node:fs';
import { isIP, Socket, type LookupFunction, type TcpSocketConnectOpts } from 'node:net';
import { Kysely, MysqlDialect, PostgresDialect, SqliteDialect, type Transaction } from 'kysely';
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { MYSQL_ATTR_SSL_CA } from '@/server/config/database';
import { db, driver as defaultDriver, LaravelValuesPlugin, mysqlSslOptions, transaction, type Driver } from './index';
import { logLostConnections } from './poolErrors';
import { queryLog } from './queryLog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyKysely = Kysely<any>;

interface Opened {
    kysely: AnyKysely;
    driver: Driver;
}

const KEY = 'db.connections';
const opened = (): Map<string, Opened> => app.make(KEY, () => new Map<string, Opened>());

// One per process (globalThis): every route bundle's copy of this module sees the open transactions.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const txStorage = ((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.db.connections.tx')] ??= new AsyncLocalStorage<Map<string, Transaction<any>>>()) as AsyncLocalStorage<Map<string, Transaction<any>>>;

/** config('database.default'). */
export function defaultConnectionName(): string {
    return String(config('database.default') ?? defaultDriver());
}

function isDefault(name: string | null | undefined): boolean {
    return name === null || name === undefined || name === defaultConnectionName();
}

/** The connection's driver ('sqlite', 'pgsql', ...). */
export function connectionDriver(name?: string | null): Driver {
    if (isDefault(name)) return defaultDriver();
    const cfg = config<Record<string, unknown> | undefined>(`database.connections.${name}`);
    if (!cfg) throw new Error(`Database connection [${name}] not configured.`);
    return String(cfg.driver) as Driver;
}

/** DB::connection($name): the open transaction on it if inside `connectionTransaction`, else the connection. */
export function connectionDb(name?: string | null): AnyKysely {
    if (isDefault(name)) return db() as unknown as AnyKysely;
    const trx = txStorage.getStore()?.get(name!);
    if (trx) return trx;
    return open(name!).kysely;
}

function open(name: string): Opened {
    const existing = opened().get(name);
    if (existing) return existing;
    const cfg = config<Record<string, unknown> | undefined>(`database.connections.${name}`);
    if (!cfg) throw new Error(`Database connection [${name}] not configured.`);
    const driverName = String(cfg.driver) as Driver;
    const made: Opened = { kysely: makeKysely(driverName, cfg), driver: driverName };
    opened().set(name, made);
    return made;
}

/** A `public_only` connection's host resolved to a private or reserved address. */
export class PrivateAddressError extends Error {
    override name = 'PrivateAddressError';
}

const asNumber = (v: string) => (v === null ? null : Number(v));
const raw = (v: string) => v;

/** The same row values as the default pgsql connection (configurePgTypes in ./index), per pool. */
const PG_PARSERS: Record<number, (v: string) => unknown> = {
    20: asNumber, // int8 (bigint / bigserial)
    1700: raw, // numeric stays a string, like PDO
    701: asNumber, // float8
    700: asNumber, // float4
    1114: (v: string) => v.replace(/\.\d+$/, ''), // timestamp
    1184: raw, // timestamptz
    1082: raw, // date
    114: raw, // json
    3802: raw, // jsonb
};

interface PublicResolver {
    resolve(host: string): Promise<string[]>;
    allowed(ip: string): boolean;
}

/**
 * A socket for pg that looks the host up through the HostResolver on every connect, so a name
 * that was public when it was saved can't later be pointed at an internal address (DNS rebinding).
 */
function publicSocket(resolver: () => PublicResolver): Socket {
    const socket = new Socket();
    const connect = socket.connect.bind(socket) as (options: TcpSocketConnectOpts) => Socket;
    const refuse = (host: string) => {
        process.nextTick(() => socket.destroy(new PrivateAddressError(`${host} doesn't resolve to a public address`)));
        return socket;
    };
    (socket as unknown as { connect: (port: unknown, host?: unknown) => Socket }).connect = (port, host) => {
        if (typeof port !== 'number' || typeof host !== 'string') return refuse(String(host ?? port));
        if (isIP(host) !== 0) return resolver().allowed(host) ? connect({ port, host }) : refuse(host);
        const lookup: LookupFunction = (hostname, options, callback) => {
            resolver()
                .resolve(hostname)
                .then((addresses) => {
                    const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family;
                    const usable = addresses.filter((ip) => !family || isIP(ip) === family);
                    if (usable.length === 0) return callback(new PrivateAddressError(`${hostname} doesn't resolve to a public address`), '', 0);
                    if (options.all) return (callback as unknown as (e: null, list: LookupAddress[]) => void)(null, usable.map((address) => ({ address, family: isIP(address) })));
                    callback(null, usable[0], isIP(usable[0]));
                }, (e: Error) => callback(e, '', 0));
        };
        return connect({ port, host, lookup });
    };
    return socket;
}

function makeKysely(driverName: Driver, cfg: Record<string, unknown>): AnyKysely {
    const plugins = [new LaravelValuesPlugin(driverName)];
    if (driverName === 'sqlite') {
        return new Kysely({
            dialect: new SqliteDialect({
                database: async () => {
                    const BetterSqlite3 = (await import('better-sqlite3')).default;
                    const path = String(cfg.database);
                    // Laravel's SQLiteConnector: a file that isn't there is an error, never created.
                    if (path !== ':memory:' && !existsSync(path)) {
                        throw new Error(`Database file at path [${path}] does not exist. Ensure this is an absolute path to the database.`);
                    }
                    const handle = new BetterSqlite3(path, { fileMustExist: path !== ':memory:' });
                    handle.pragma(`foreign_keys = ${cfg.foreign_key_constraints === false ? 'OFF' : 'ON'}`);
                    return handle;
                },
            }),
            plugins,
            log: queryLog,
        });
    }
    if (driverName === 'pgsql') {
        const timeout = Number((cfg.options as Record<string, unknown> | undefined)?.timeout ?? 0);
        return new Kysely({
            dialect: new PostgresDialect({
                pool: async () => {
                    const pg = (await import('pg')).default;
                    const sslmode = cfg.sslmode === undefined ? undefined : String(cfg.sslmode);
                    const resolver = cfg.public_only === true ? (await import('@/server/support/Monitors/HostResolver')).hostResolver : null;
                    return logLostConnections(new pg.Pool({
                        host: String(cfg.host ?? '127.0.0.1'),
                        port: Number(cfg.port ?? 5432),
                        database: String(cfg.database ?? ''),
                        user: String(cfg.username ?? ''),
                        password: String(cfg.password ?? ''),
                        max: 5,
                        types: { getTypeParser: ((oid: number, format?: string) => PG_PARSERS[oid] ?? pg.types.getTypeParser(oid, format as 'text')) as never },
                        ...(resolver ? { stream: () => publicSocket(resolver) } : {}),
                        ...(sslmode === 'require' ? { ssl: { rejectUnauthorized: false } } : {}),
                        ...(timeout > 0 ? { connectionTimeoutMillis: timeout * 1000 } : {}),
                    }));
                },
            }),
            plugins,
            log: queryLog,
        });
    }
    return new Kysely({
        dialect: new MysqlDialect({
            pool: async () => {
                const mysql = await import('mysql2');
                return mysql.createPool({
                    host: String(cfg.host ?? '127.0.0.1'),
                    port: Number(cfg.port ?? 3306),
                    database: String(cfg.database ?? ''),
                    user: String(cfg.username ?? ''),
                    password: String(cfg.password ?? ''),
                    dateStrings: true,
                    jsonStrings: true,
                    supportBigNumbers: true,
                    bigNumberStrings: false,
                    timezone: 'Z',
                    connectionLimit: 5,
                    charset: 'utf8mb4',
                    // As mysqlnd: fetch the server's RSA key for caching_sha2_password over plain TCP.
                    allowPublicKeyRetrieval: true,
                    // options[Pdo\Mysql::ATTR_SSL_CA] (MYSQL_ATTR_SSL_CA): TLS checked against that CA.
                    ...mysqlSslOptions((cfg.options as Record<string, unknown> | undefined)?.[MYSQL_ATTR_SSL_CA]),
                });
            },
        }),
        plugins,
        log: queryLog,
    });
}

/** DB::connection($name)->transaction(fn). Nested calls on the same connection join it. */
export async function connectionTransaction<T>(name: string | null | undefined, fn: () => Promise<T>): Promise<T> {
    if (isDefault(name)) return transaction(fn);
    const current = txStorage.getStore();
    if (current?.has(name!)) return fn();
    return open(name!).kysely.transaction().execute((trx) => {
        const scope = new Map(current ?? []);
        scope.set(name!, trx);
        return txStorage.run(scope, fn);
    });
}

/** DB::purge($name): closes the handle; the next use opens it again from config. */
export async function purgeConnection(name: string): Promise<void> {
    const made = opened().get(name);
    opened().delete(name);
    if (made) await made.kysely.destroy().catch(() => undefined);
}

/** The names of the connections opened so far. */
export function openedConnections(): string[] {
    return [...opened().keys()];
}
