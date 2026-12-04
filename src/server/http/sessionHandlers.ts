/**
 * Session persistence: Illuminate\Session\DatabaseSessionHandler (`sessions` table),
 * FileSessionHandler (`file`), the cache-based handler (`redis`, or any cache store named by
 * SESSION_STORE) and the array driver, plus config/session.php with its env defaults.
 * The `cookie` driver is not ported: nothing in this app's config or deploy files selects it.
 *
 *   sessionHandler()          // the process-wide handler for config('session.driver')
 *   sessionConfig().cookie    // 'serveros-session'
 *
 * The `sessions.payload` column is base64(JSON) exactly like Laravel with
 * `'serialization' => 'json'`, so SessionController's reader works on both.
 * One handler instance per process (and driver), so tests using the array
 * driver can read sessions written by earlier requests.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Kysely } from 'kysely';
import { db as appDb } from '@/server/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => appDb() as unknown as Kysely<Record<string, any>>;
import { config } from '@/server/laravel/config';
import { env, envString } from '@/server/laravel/env';
import { nowMs } from '@/server/laravel/clockState';
import { storagePath } from '@/server/laravel/paths';
import { CacheManager, RedisStore, Repository } from '@/server/laravel/cache';
import { ArraySessionHandler, type SessionHandler, type SessionMeta } from './session';

export interface SessionConfig {
    driver: string | null;
    /** SESSION_CONNECTION: the database / Redis connection sessions use. */
    connection: string | null;
    /** SESSION_STORE: the cache store of a cache-based driver. */
    store: string | null;
    /** Where the file driver keeps sessions (storage/framework/sessions). */
    files?: string;
    lifetime: number;
    expire_on_close: boolean;
    encrypt: boolean;
    table: string;
    lottery: [number, number];
    cookie: string;
    path: string;
    domain: string | null;
    secure: boolean | null;
    http_only: boolean;
    same_site: 'lax' | 'strict' | 'none' | null;
    partitioned: boolean;
    serialization: 'json';
}

/** Str::slug for the cookie name default. */
function slug(value: string): string {
    return value
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/[\s-]+/g, '-');
}

/** config('session') with config/session.php's defaults for keys not set. */
export function sessionConfig(): SessionConfig {
    const defaults: SessionConfig = {
        driver: (env('SESSION_DRIVER', 'database') as string | null) ?? null,
        connection: (env('SESSION_CONNECTION', null) as string | null) || null,
        store: (env('SESSION_STORE', null) as string | null) || null,
        lifetime: Number(env('SESSION_LIFETIME', 120)),
        expire_on_close: Boolean(env('SESSION_EXPIRE_ON_CLOSE', false)),
        encrypt: Boolean(env('SESSION_ENCRYPT', false)),
        table: envString('SESSION_TABLE', 'sessions'),
        lottery: [2, 100],
        cookie: envString('SESSION_COOKIE', slug(envString('APP_NAME', 'laravel')) + '-session'),
        path: envString('SESSION_PATH', '/'),
        domain: (env('SESSION_DOMAIN', null) as string | null) || null,
        secure: (env('SESSION_SECURE_COOKIE', null) as boolean | null) ?? null,
        http_only: env('SESSION_HTTP_ONLY', true) !== false,
        same_site: (env('SESSION_SAME_SITE', 'lax') as SessionConfig['same_site']) ?? null,
        partitioned: Boolean(env('SESSION_PARTITIONED_COOKIE', false)),
        serialization: 'json',
    };
    const configured = config<Partial<SessionConfig> | undefined>('session');
    if (!configured || typeof configured !== 'object') return defaults;
    const out = { ...defaults } as Record<string, unknown>;
    for (const [k, v] of Object.entries(configured)) if (v !== undefined) out[k] = v;
    return out as unknown as SessionConfig;
}

/** DatabaseSessionHandler on config('session.table'). */
export class DatabaseSessionHandler implements SessionHandler {
    constructor(
        protected table: string,
        protected lifetimeMinutes: number,
    ) {}

    protected now(): number {
        return Math.floor(nowMs() / 1000);
    }

    async read(id: string): Promise<string> {
        const row = (await db().selectFrom(this.table).select(['payload', 'last_activity']).where('id', '=', id).executeTakeFirst()) as
            | { payload: string; last_activity: number | string }
            | undefined;
        if (!row) return '';
        if (Number(row.last_activity) < this.now() - this.lifetimeMinutes * 60) return '';
        return row.payload ?? '';
    }

    async write(id: string, payload: string, meta: SessionMeta): Promise<void> {
        const values = {
            payload,
            last_activity: this.now(),
            user_id: meta.userId,
            ip_address: meta.ipAddress,
            user_agent: meta.userAgent === null ? null : meta.userAgent.slice(0, 500),
        };
        const updated = await db().updateTable(this.table).set(values).where('id', '=', id).executeTakeFirst();
        if (Number(updated.numUpdatedRows ?? 0) > 0) return;
        try {
            await db()
                .insertInto(this.table)
                .values({ id, ...values })
                .execute();
        } catch {
            // A concurrent request inserted it first (Laravel's QueryException fallback).
            await db().updateTable(this.table).set(values).where('id', '=', id).execute();
        }
    }

    async destroy(id: string): Promise<void> {
        await db().deleteFrom(this.table).where('id', '=', id).execute();
    }

    async gc(lifetimeSeconds: number): Promise<number> {
        const res = await db()
            .deleteFrom(this.table)
            .where('last_activity', '<=', this.now() - lifetimeSeconds)
            .executeTakeFirst();
        return Number(res.numDeletedRows ?? 0);
    }
}

/**
 * Illuminate\Session\CacheBasedSessionHandler: the payload under the session id in a cache
 * store, for `lifetime` minutes. Sessions in Redis (SESSION_DRIVER=redis) use the `redis`
 * store on SESSION_CONNECTION (the `default` Redis connection when unset), as Laravel's
 * SessionManager::createRedisDriver sets it.
 */
export class CacheBasedSessionHandler implements SessionHandler {
    constructor(
        readonly cache: Repository,
        protected lifetimeMinutes: number,
    ) {}

    async read(id: string): Promise<string> {
        const value = await this.cache.get<unknown>(id, '');
        return typeof value === 'string' ? value : '';
    }

    async write(id: string, payload: string): Promise<void> {
        await this.cache.put(id, payload, this.lifetimeMinutes * 60);
    }

    async destroy(id: string): Promise<void> {
        await this.cache.forget(id);
    }

    async gc(): Promise<number> {
        return 0;
    }
}

/** Illuminate\Session\FileSessionHandler: one file per session id, stale after `lifetime` minutes. */
export class FileSessionHandler implements SessionHandler {
    constructor(
        private readonly directory: string,
        private readonly lifetimeMinutes: number,
    ) {}
    private file(id: string): string {
        return path.join(this.directory, path.basename(id));
    }
    async read(id: string): Promise<string> {
        try {
            const file = this.file(id);
            if (fs.statSync(file).mtimeMs >= nowMs() - this.lifetimeMinutes * 60_000) return fs.readFileSync(file, 'utf8');
        } catch {
            // No file: an empty session.
        }
        return '';
    }
    async write(id: string, payload: string): Promise<void> {
        fs.mkdirSync(this.directory, { recursive: true });
        const file = this.file(id);
        fs.writeFileSync(file, payload);
        const at = new Date(nowMs());
        fs.utimesSync(file, at, at);
    }
    async destroy(id: string): Promise<void> {
        fs.rmSync(this.file(id), { force: true });
    }
    async gc(lifetimeSeconds = this.lifetimeMinutes * 60): Promise<number> {
        let removed = 0;
        let entries: string[] = [];
        try {
            entries = fs.readdirSync(this.directory);
        } catch {
            return 0;
        }
        for (const name of entries) {
            if (name.startsWith('.')) continue;
            const file = path.join(this.directory, name);
            try {
                const stat = fs.statSync(file);
                if (stat.isFile() && stat.mtimeMs <= nowMs() - lifetimeSeconds * 1000) {
                    fs.unlinkSync(file);
                    removed++;
                }
            } catch {
                // Gone already.
            }
        }
        return removed;
    }
}

function cacheHandler(driver: string, cfg: SessionConfig): SessionHandler {
    const storeName = cfg.store || driver;
    if (driver === 'redis') {
        const storeCfg = (config<Record<string, unknown> | undefined>(`cache.stores.${storeName}`) ?? {}) as Record<string, unknown>;
        const prefix = storeCfg.prefix !== undefined && storeCfg.prefix !== null ? String(storeCfg.prefix) : String(config('cache.prefix', '') ?? '');
        const lockConnection = storeCfg.lock_connection ? String(storeCfg.lock_connection) : null;
        return new CacheBasedSessionHandler(new Repository(new RedisStore(prefix, cfg.connection ?? 'default', lockConnection)), cfg.lifetime);
    }
    return new CacheBasedSessionHandler(new CacheManager().store(storeName), cfg.lifetime);
}

const globalKey = Symbol.for('serveros.session.handlers');
const g = globalThis as unknown as Record<symbol, Map<string, SessionHandler>>;
const handlers: Map<string, SessionHandler> = (g[globalKey] ??= new Map());

/** The handler for config('session.driver'), one per process. */
export function sessionHandler(driver: string | null = sessionConfig().driver): SessionHandler {
    const cfg = sessionConfig();
    const key = `${driver}:${cfg.table}:${cfg.connection ?? ''}:${cfg.store ?? ''}:${cfg.files ?? ''}`;
    let handler = handlers.get(key);
    if (handler) return handler;
    switch (driver) {
        case 'array':
            handler = new ArraySessionHandler(cfg.lifetime);
            break;
        case 'database':
            handler = new DatabaseSessionHandler(cfg.table, cfg.lifetime);
            break;
        case 'file':
            handler = new FileSessionHandler(cfg.files ?? storagePath('framework/sessions'), cfg.lifetime);
            break;
        case 'redis':
        case 'memcached':
        case 'dynamodb':
        case 'apc':
            handler = cacheHandler(driver, cfg);
            break;
        default:
            throw new Error(`Session driver [${driver}] not supported (database, file, redis, the cache-based drivers and array are ported).`);
    }
    handlers.set(key, handler);
    return handler;
}

/** Forget the process-wide handlers (tests). */
export function flushSessionHandlers(): void {
    handlers.clear();
}
