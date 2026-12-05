/**
 * The Cache facade: Illuminate\Cache\CacheManager + Repository with the `database`
 * (DatabaseStore / DatabaseLock), `redis` (RedisStore / RedisLock), `array` (ArrayStore /
 * ArrayLock) and `null` stores.
 * Every call is async (the database store queries), otherwise the API is Laravel's.
 *
 *   await Cache.put('key', value, 600)            // seconds, a Date, or null = forever
 *   await Cache.remember('catalogue', 3600, async () => fetchIt())
 *   await Cache.store('array').get('x')
 *   await Cache.lock('deploy:3', 30).block(10, async () => work())
 *   await Cache.memo().rememberForever('domains', load)   // per-request memo (Cache::memo())
 *
 * Database rows stay readable by the Laravel app: `value` is PHP serialize() of the value
 * (php.ts: scalars, lists, assoc arrays), the key carries config('cache.prefix'), and
 * `expiration` is a unix timestamp. On SQLite/PostgreSQL a value containing NUL is
 * base64'd, as Laravel does. A row PHP wrote with an object (`O:...`) reads as a miss.
 *
 * Values are serialized in and out on every store (PHP arrays are values), so mutating a
 * value after put() or get() never changes what is cached, and only what PHP can hold is
 * accepted: scalars, null, arrays and plain objects (a Date, Map or class instance throws).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Kysely } from 'kysely';
import { db, driver as dbDriver, transaction, type DB } from '@/server/db';
import { scoped, setScoped } from '@/server/context';
import { config } from './config';
import { facade } from './container';
import { nowMs, time } from './clock';
import { serialize, unserialize } from './php';
import { Redis, type RedisConnection } from './redis';
import { Str } from './str';
import { storagePath } from './paths';

/** Repository::FLEXIBLE_CREATED_KEY_PREFIX. */
const FLEXIBLE_CREATED_KEY_PREFIX = 'illuminate:cache:flexible:created:';

export type Ttl = number | Date | null | undefined;
type Value = unknown;
type Awaitable<T> = T | Promise<T>;

const clone = <T>(v: T): T => (v === null || v === undefined || typeof v !== 'object' ? v : structuredClone(v));

/** Repository::getSeconds(): seconds until a Date (rounded up), or the number itself; never below 0. */
function getSeconds(ttl: number | Date): number {
    const seconds = ttl instanceof Date ? Math.ceil((ttl.getTime() - nowMs()) / 1000) : Math.trunc(ttl);
    return seconds > 0 ? seconds : 0;
}

// ----------------------------------------------------------------------------
// locks
// ----------------------------------------------------------------------------

/** Illuminate\Contracts\Cache\LockTimeoutException. */
export class LockTimeoutException extends Error {
    constructor(message = 'Unable to acquire lock.') {
        super(message);
    }
}

/** Illuminate\Cache\Lock. */
export abstract class Lock {
    protected sleepMilliseconds = 250;
    protected readonly ownerId: string;

    constructor(
        protected readonly name: string,
        protected readonly seconds: number,
        owner: string | null = null,
    ) {
        this.ownerId = owner ?? Str.random();
    }

    abstract acquire(): Promise<boolean>;
    abstract release(): Promise<boolean>;
    abstract forceRelease(): Promise<void>;
    protected abstract getCurrentOwner(): Promise<string | null>;

    /** Try once; with a callback, run it and release (Lock::get). */
    async get(): Promise<boolean>;
    async get<T>(callback: () => Awaitable<T>): Promise<T | false>;
    async get<T>(callback?: () => Awaitable<T>): Promise<T | boolean> {
        const acquired = await this.acquire();
        if (acquired && callback) {
            try {
                return await callback();
            } finally {
                await this.release();
            }
        }
        return acquired;
    }

    /**
     * Wait up to `seconds` for the lock (Lock::block), then run the callback and release.
     * The wait is measured on the real clock, so a frozen test clock can't stall it;
     * lock expiry itself follows the (travelled) app clock.
     */
    async block(seconds: number): Promise<true>;
    async block<T>(seconds: number, callback: () => Awaitable<T>): Promise<T>;
    async block<T>(seconds: number, callback?: () => Awaitable<T>): Promise<T | true> {
        const starting = Date.now();
        const milliseconds = seconds * 1000;
        while (!(await this.acquire())) {
            if (Date.now() + this.sleepMilliseconds - milliseconds >= starting) throw new LockTimeoutException();
            await new Promise((resolve) => setTimeout(resolve, this.sleepMilliseconds));
        }
        if (callback) {
            try {
                return await callback();
            } finally {
                await this.release();
            }
        }
        return true;
    }

    /** The owner token (pass it to restoreLock() elsewhere to release this lock). */
    owner(): string {
        return this.ownerId;
    }

    async isLocked(): Promise<boolean> {
        return (await this.getCurrentOwner()) !== null;
    }

    async isOwnedByCurrentProcess(): Promise<boolean> {
        return this.isOwnedBy(this.ownerId);
    }

    async isOwnedBy(owner: string): Promise<boolean> {
        return (await this.getCurrentOwner()) === owner;
    }

    betweenBlockedAttemptsSleepFor(milliseconds: number): this {
        this.sleepMilliseconds = milliseconds;
        return this;
    }

    async refresh(_seconds?: number): Promise<boolean> {
        void _seconds;
        throw new Error('This lock driver does not support refreshing locks.');
    }
}

/** Illuminate\Cache\ArrayLock. */
export class ArrayLock extends Lock {
    constructor(
        private readonly store: ArrayStore,
        name: string,
        seconds: number,
        owner: string | null = null,
    ) {
        super(name, seconds, owner);
    }

    async acquire(): Promise<boolean> {
        const existing = this.store.locks.get(this.name);
        const expiration = existing?.expiresAt ?? nowMs() + 1000;
        if (existing && expiration > nowMs()) return false;
        this.store.locks.set(this.name, { owner: this.ownerId, expiresAt: this.seconds === 0 ? null : nowMs() + this.seconds * 1000 });
        return true;
    }

    async release(): Promise<boolean> {
        if (!this.store.locks.has(this.name)) return false;
        if (!(await this.isOwnedByCurrentProcess())) return false;
        await this.forceRelease();
        return true;
    }

    async forceRelease(): Promise<void> {
        this.store.locks.delete(this.name);
    }

    override async refresh(seconds?: number): Promise<boolean> {
        if (!(await this.isOwnedByCurrentProcess())) return false;
        const lock = this.store.locks.get(this.name)!;
        if (lock.expiresAt !== null && lock.expiresAt <= nowMs()) return false;
        const s = seconds ?? this.seconds;
        lock.expiresAt = s === 0 ? null : nowMs() + s * 1000;
        return true;
    }

    protected async getCurrentOwner(): Promise<string | null> {
        return this.store.locks.get(this.name)?.owner ?? null;
    }
}

type AnyDb = Kysely<DB>;

/** Illuminate\Cache\DatabaseLock (table cache_locks: key, owner, expiration). */
export class DatabaseLock extends Lock {
    constructor(
        private readonly table: 'cache_locks',
        name: string,
        seconds: number,
        owner: string | null = null,
        private readonly lottery: [number, number] | null = [2, 100],
        private readonly defaultTimeoutInSeconds = 86400,
    ) {
        super(name, seconds, owner);
    }

    private expiresAt(seconds = this.seconds): number {
        return time() + (seconds > 0 ? seconds : this.defaultTimeoutInSeconds);
    }

    async acquire(): Promise<boolean> {
        const record = { key: this.name, owner: this.ownerId, expiration: this.expiresAt() };
        let acquired = (await insertOrIgnore(db(), this.table, record)) > 0;
        if (!acquired) {
            const updated = await db()
                .updateTable(this.table)
                .set({ owner: this.ownerId, expiration: this.expiresAt() })
                .where('key', '=', this.name)
                .where((eb) => eb.or([eb('owner', '=', this.ownerId), eb('expiration', '<=', time())]))
                .executeTakeFirst();
            acquired = Number(updated.numUpdatedRows) >= 1;
        }
        if (this.lottery && this.lottery.length === 2 && Math.floor(Math.random() * this.lottery[1]) + 1 <= this.lottery[0]) {
            await this.pruneExpiredLocks();
        }
        return acquired;
    }

    override async refresh(seconds?: number): Promise<boolean> {
        const updated = await db()
            .updateTable(this.table)
            .set({ expiration: this.expiresAt(seconds ?? this.seconds) })
            .where('key', '=', this.name)
            .where('owner', '=', this.ownerId)
            .where('expiration', '>', time())
            .executeTakeFirst();
        return Number(updated.numUpdatedRows) >= 1;
    }

    async release(): Promise<boolean> {
        const deleted = await db().deleteFrom(this.table).where('key', '=', this.name).where('owner', '=', this.ownerId).executeTakeFirst();
        return Number(deleted.numDeletedRows) > 0;
    }

    async forceRelease(): Promise<void> {
        await db().deleteFrom(this.table).where('key', '=', this.name).execute();
    }

    async pruneExpiredLocks(): Promise<void> {
        await db().deleteFrom(this.table).where('expiration', '<=', time()).execute();
    }

    protected async getCurrentOwner(): Promise<string | null> {
        const row = await db().selectFrom(this.table).select('owner').where('key', '=', this.name).where('expiration', '>', time()).executeTakeFirst();
        return row?.owner ?? null;
    }
}

/**
 * Illuminate\Cache\RedisLock: SET name owner EX seconds NX (SETNX without seconds, a lock
 * that never expires), released by the owner-checking script. `name` carries the cache
 * prefix; the connection adds REDIS_PREFIX.
 */
export class RedisLock extends Lock {
    constructor(
        private readonly redis: RedisConnection,
        name: string,
        seconds: number,
        owner: string | null = null,
    ) {
        super(name, seconds, owner);
    }

    async acquire(): Promise<boolean> {
        if (this.seconds > 0) return this.redis.setNxEx(this.name, this.ownerId, this.seconds);
        return (await this.redis.setnx(this.name, this.ownerId)) === 1;
    }

    override async refresh(seconds?: number): Promise<boolean> {
        return this.redis.refreshLock(this.name, this.ownerId, seconds ?? this.seconds);
    }

    async release(): Promise<boolean> {
        return this.redis.releaseLock(this.name, this.ownerId);
    }

    async forceRelease(): Promise<void> {
        await this.redis.del(this.name);
    }

    protected async getCurrentOwner(): Promise<string | null> {
        return this.redis.get(this.name);
    }
}

/** INSERT that skips a duplicate key (insertOrIgnore), per driver. Returns rows inserted. */
async function insertOrIgnore(conn: AnyDb, table: 'cache' | 'cache_locks', row: Record<string, unknown>): Promise<number> {
    const d = dbDriver();
    const q = conn.insertInto(table).values(row as never);
    const result = d === 'pgsql' ? await q.onConflict((oc) => oc.doNothing()).executeTakeFirst() : await q.ignore().executeTakeFirst();
    return Number(result.numInsertedOrUpdatedRows ?? 0n);
}

// ----------------------------------------------------------------------------
// stores
// ----------------------------------------------------------------------------

/** Illuminate\Contracts\Cache\Store (+ LockProvider). */
export interface Store {
    get(key: string): Promise<Value>;
    many(keys: string[]): Promise<Record<string, Value>>;
    put(key: string, value: Value, seconds: number): Promise<boolean>;
    putMany(values: Record<string, Value>, seconds: number): Promise<boolean>;
    add?(key: string, value: Value, seconds: number): Promise<boolean>;
    increment(key: string, value?: number): Promise<number | false>;
    decrement(key: string, value?: number): Promise<number | false>;
    forever(key: string, value: Value): Promise<boolean>;
    forget(key: string): Promise<boolean>;
    flush(): Promise<boolean>;
    touch(key: string, seconds: number): Promise<boolean>;
    getPrefix(): string;
    lock(name: string, seconds?: number, owner?: string | null): Lock;
    restoreLock(name: string, owner: string): Lock;
}

/**
 * Illuminate\Cache\ArrayStore. Values go through php.ts serialize()/unserialize() so the
 * array store (tests) accepts and returns exactly what the database store (production)
 * does: a Date or Map fails here too, `undefined` comes back null, `{}` comes back [].
 */
export class ArrayStore implements Store {
    private storage = new Map<string, { value: string; expiresAt: number }>();
    /** name -> lock (ArrayLock reads and writes this). */
    readonly locks = new Map<string, { owner: string; expiresAt: number | null }>();

    async get(key: string): Promise<Value> {
        const item = this.storage.get(key);
        if (!item) return null;
        if (item.expiresAt !== 0 && nowMs() / 1000 >= item.expiresAt) {
            this.storage.delete(key);
            return null;
        }
        return unserialize(item.value);
    }

    async many(keys: string[]): Promise<Record<string, Value>> {
        const out: Record<string, Value> = {};
        for (const k of keys) out[k] = await this.get(k);
        return out;
    }

    async put(key: string, value: Value, seconds: number): Promise<boolean> {
        this.storage.set(key, { value: serialize(value), expiresAt: seconds > 0 ? nowMs() / 1000 + seconds : 0 });
        return true;
    }

    async putMany(values: Record<string, Value>, seconds: number): Promise<boolean> {
        for (const [k, v] of Object.entries(values)) await this.put(k, v, seconds);
        return true;
    }

    async increment(key: string, value = 1): Promise<number> {
        const existing = await this.get(key);
        if (existing !== null && existing !== undefined) {
            const incremented = Math.trunc(Number(existing) || 0) + value;
            this.storage.get(key)!.value = serialize(incremented);
            return incremented;
        }
        await this.forever(key, value);
        return value;
    }

    async decrement(key: string, value = 1): Promise<number> {
        return this.increment(key, value * -1);
    }

    async forever(key: string, value: Value): Promise<boolean> {
        return this.put(key, value, 0);
    }

    async touch(key: string, seconds: number): Promise<boolean> {
        const item = this.storage.get(key);
        if (!item) return false;
        if (item.expiresAt !== 0 && nowMs() / 1000 >= item.expiresAt) {
            this.storage.delete(key);
            return false;
        }
        item.expiresAt = seconds > 0 ? nowMs() / 1000 + seconds : 0;
        return true;
    }

    async forget(key: string): Promise<boolean> {
        return this.storage.delete(key);
    }

    async flush(): Promise<boolean> {
        this.storage.clear();
        return true;
    }

    getPrefix(): string {
        return '';
    }

    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        return new ArrayLock(this, name, seconds, owner);
    }

    restoreLock(name: string, owner: string): Lock {
        return this.lock(name, 0, owner);
    }
}

/** Illuminate\Cache\NullStore: remembers nothing, locks always succeed. */
export class NullStore implements Store {
    private readonly locks = new ArrayStore();
    async get(): Promise<Value> { return null; }
    async many(keys: string[]): Promise<Record<string, Value>> { return Object.fromEntries(keys.map((k) => [k, null])); }
    async put(): Promise<boolean> { return false; }
    async putMany(): Promise<boolean> { return false; }
    async increment(): Promise<false> { return false; }
    async decrement(): Promise<false> { return false; }
    async forever(): Promise<boolean> { return false; }
    async touch(): Promise<boolean> { return false; }
    async forget(): Promise<boolean> { return true; }
    async flush(): Promise<boolean> { return true; }
    getPrefix(): string { return ''; }
    lock(name: string, seconds = 0, owner: string | null = null): Lock { return this.locks.lock(name, seconds, owner); }
    restoreLock(name: string, owner: string): Lock { return this.lock(name, 0, owner); }
}

/** Illuminate\Cache\CacheLock: a lock kept as a cache item (`add`), as FileLock does on the file store. */
export class CacheLock extends Lock {
    constructor(
        private readonly store: Store,
        name: string,
        seconds: number,
        owner: string | null = null,
    ) {
        super(name, seconds, owner);
    }
    async acquire(): Promise<boolean> {
        if (this.store.add) return this.store.add(this.name, this.ownerId, this.seconds);
        if ((await this.store.get(this.name)) !== null) return false;
        return this.seconds > 0 ? this.store.put(this.name, this.ownerId, this.seconds) : this.store.forever(this.name, this.ownerId);
    }
    async release(): Promise<boolean> {
        if (!(await this.isOwnedByCurrentProcess())) return false;
        return this.store.forget(this.name);
    }
    async forceRelease(): Promise<void> {
        await this.store.forget(this.name);
    }
    protected async getCurrentOwner(): Promise<string | null> {
        const owner = await this.store.get(this.name);
        return owner === null ? null : String(owner);
    }
}

/**
 * Illuminate\Cache\FileStore: one file per key at `<dir>/<sha1[0..2]>/<sha1[2..4]>/<sha1>`
 * holding a 10-digit expiry (9999999999 = forever) followed by the serialized value. The
 * cache prefix is not used (as in Laravel). Locks are cache items in `lockDirectory`.
 */
export class FileStore implements Store {
    constructor(
        private readonly directory: string,
        private readonly lockDirectory: string | null = null,
    ) {}
    path(key: string): string {
        const hash = createHash('sha1').update(key).digest('hex');
        return path.join(this.directory, hash.slice(0, 2), hash.slice(2, 4), hash);
    }
    private payload(key: string): { data: Value; time: number } | null {
        let contents: string;
        try {
            contents = fs.readFileSync(this.path(key), 'utf8');
        } catch {
            return null;
        }
        const expire = Number.parseInt(contents.slice(0, 10), 10);
        if (!Number.isFinite(expire) || time() >= expire) {
            void this.forget(key);
            return null;
        }
        try {
            return { data: unserialize(contents.slice(10)) as Value, time: expire === 9999999999 ? 0 : expire - time() };
        } catch {
            void this.forget(key);
            return null;
        }
    }
    private expiration(seconds: number): number {
        const t = time() + seconds;
        return seconds === 0 || t > 9999999999 ? 9999999999 : t;
    }
    async get(key: string): Promise<Value> {
        return this.payload(key)?.data ?? null;
    }
    async many(keys: string[]): Promise<Record<string, Value>> {
        return Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await this.get(k)] as const)));
    }
    async put(key: string, value: Value, seconds: number): Promise<boolean> {
        const file = this.path(key);
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tmp = `${file}.${process.pid}.${Str.random(8)}`;
            fs.writeFileSync(tmp, String(this.expiration(seconds)).padStart(10, '0') + serialize(value));
            fs.renameSync(tmp, file);
            return true;
        } catch {
            return false;
        }
    }
    async putMany(values: Record<string, Value>, seconds: number): Promise<boolean> {
        let ok = true;
        for (const [k, v] of Object.entries(values)) ok = (await this.put(k, v, seconds)) && ok;
        return ok;
    }
    async add(key: string, value: Value, seconds: number): Promise<boolean> {
        const file = this.path(key);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // FileStore::add takes an exclusive lock on the file. Here the full file is written to a temp
        // path and hard-linked into place, which fails when the target exists, so a live file is never
        // replaced. payload() has already removed an expired or unreadable file.
        if (this.payload(key) !== null) return false;
        const tmp = `${file}.${process.pid}.${Str.random(8)}`;
        try {
            fs.writeFileSync(tmp, String(this.expiration(seconds)).padStart(10, '0') + serialize(value));
            fs.linkSync(tmp, file);
            return true;
        } catch {
            return false;
        } finally {
            fs.rmSync(tmp, { force: true });
        }
    }
    async increment(key: string, value = 1): Promise<number | false> {
        const raw = this.payload(key);
        const current = raw === null ? 0 : Number(raw.data);
        if (!Number.isInteger(current)) return false;
        const next = current + value;
        await this.put(key, next, raw?.time ?? 0);
        return next;
    }
    async decrement(key: string, value = 1): Promise<number | false> {
        return this.increment(key, -value);
    }
    async forever(key: string, value: Value): Promise<boolean> {
        return this.put(key, value, 0);
    }
    async touch(key: string, seconds: number): Promise<boolean> {
        const raw = this.payload(key);
        if (raw === null) return false;
        return this.put(key, raw.data, seconds);
    }
    async forget(key: string): Promise<boolean> {
        try {
            fs.unlinkSync(this.path(key));
            return true;
        } catch {
            return false;
        }
    }
    async flush(): Promise<boolean> {
        if (!fs.existsSync(this.directory)) return false;
        for (const entry of fs.readdirSync(this.directory)) fs.rmSync(path.join(this.directory, entry), { recursive: true, force: true });
        return true;
    }
    getPrefix(): string {
        return '';
    }
    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        const store = this.lockDirectory && this.lockDirectory !== this.directory ? new FileStore(this.lockDirectory) : this;
        return new CacheLock(store, name, seconds, owner);
    }
    restoreLock(name: string, owner: string): Lock {
        return this.lock(name, 0, owner);
    }
}

/**
 * Illuminate\Cache\FailoverStore: each call goes to the first store that answers without
 * throwing (config `stores`); when all throw, the last error is thrown.
 */
export class FailoverStore implements Store {
    constructor(private readonly stores: (() => Store)[]) {}
    private async attempt<T>(call: (store: Store) => T | Promise<T>): Promise<T> {
        let last: unknown = new Error('All failover cache stores failed.');
        for (const store of this.stores) {
            try {
                return await call(store());
            } catch (e) {
                last = e;
            }
        }
        throw last;
    }
    get(key: string) { return this.attempt((s) => s.get(key)); }
    many(keys: string[]) { return this.attempt((s) => s.many(keys)); }
    put(key: string, value: Value, seconds: number) { return this.attempt((s) => s.put(key, value, seconds)); }
    putMany(values: Record<string, Value>, seconds: number) { return this.attempt((s) => s.putMany(values, seconds)); }
    add(key: string, value: Value, seconds: number) {
        return this.attempt(async (s) => {
            if (s.add) return s.add(key, value, seconds);
            if ((await s.get(key)) !== null) return false;
            return seconds > 0 ? s.put(key, value, seconds) : s.forever(key, value);
        });
    }
    increment(key: string, value?: number) { return this.attempt((s) => s.increment(key, value)); }
    decrement(key: string, value?: number) { return this.attempt((s) => s.decrement(key, value)); }
    forever(key: string, value: Value) { return this.attempt((s) => s.forever(key, value)); }
    forget(key: string) { return this.attempt((s) => s.forget(key)); }
    flush() { return this.attempt((s) => s.flush()); }
    touch(key: string, seconds: number) { return this.attempt((s) => s.touch(key, seconds)); }
    getPrefix(): string { return this.stores[0]?.().getPrefix() ?? ''; }
    lock(name: string, seconds = 0, owner: string | null = null): Lock { return new CacheLock(this, name, seconds, owner); }
    restoreLock(name: string, owner: string): Lock { return this.lock(name, 0, owner); }
}

/** Illuminate\Cache\DatabaseStore on the default connection (tables `cache`, `cache_locks`). */
export class DatabaseStore implements Store {
    constructor(
        private readonly prefix = '',
        private readonly lockLottery: [number, number] | null = [2, 100],
        private readonly defaultLockTimeoutInSeconds = 86400,
    ) {}

    private get table() {
        return 'cache' as const;
    }

    /** serialize(), base64'd on SQLite/PostgreSQL when it holds a NUL byte. */
    private serialize(value: Value): string {
        const result = serialize(value);
        if ((dbDriver() === 'pgsql' || dbDriver() === 'sqlite') && result.includes('\0')) return Buffer.from(result, 'utf8').toString('base64');
        return result;
    }

    /** unserialize(); a value PHP wrote with objects (or anything unreadable) is a miss. */
    private unserialize(raw: string): Value {
        let value = raw;
        if ((dbDriver() === 'pgsql' || dbDriver() === 'sqlite') && !value.includes(':') && !value.includes(';')) value = Buffer.from(value, 'base64').toString('utf8');
        try {
            return unserialize(value);
        } catch {
            return null;
        }
    }

    async get(key: string): Promise<Value> {
        return (await this.many([key]))[key];
    }

    async many(keys: string[]): Promise<Record<string, Value>> {
        if (!keys.length) return {};
        const rows = await db()
            .selectFrom(this.table)
            .selectAll()
            .where(
                'key',
                'in',
                keys.map((k) => this.prefix + k),
            )
            .execute();
        const current = time();
        const live = rows.filter((r) => Number(r.expiration) > current);
        const expired = rows.filter((r) => Number(r.expiration) <= current);
        if (expired.length) await this.forgetManyIfExpired(expired.map((r) => r.key), true);
        const out: Record<string, Value> = {};
        for (const k of keys) {
            const row = live.find((r) => r.key === this.prefix + k);
            out[k] = row ? this.unserialize(row.value) : null;
        }
        return out;
    }

    async put(key: string, value: Value, seconds: number): Promise<boolean> {
        return this.putMany({ [key]: value }, seconds);
    }

    async putMany(values: Record<string, Value>, seconds: number): Promise<boolean> {
        const expiration = time() + seconds;
        const rows = Object.entries(values).map(([k, v]) => ({ key: this.prefix + k, value: this.serialize(v), expiration }));
        if (!rows.length) return false;
        const q = db().insertInto(this.table).values(rows);
        const d = dbDriver();
        const result =
            d === 'mysql' || d === 'mariadb'
                ? await q.onDuplicateKeyUpdate((eb) => ({ value: eb.fn('values', [eb.ref('value')]), expiration: eb.fn('values', [eb.ref('expiration')]) })).executeTakeFirst()
                : await q.onConflict((oc) => oc.column('key').doUpdateSet((eb) => ({ value: eb.ref('excluded.value'), expiration: eb.ref('excluded.expiration') }))).executeTakeFirst();
        return Number(result.numInsertedOrUpdatedRows ?? 0n) > 0;
    }

    async add(key: string, value: Value, seconds: number): Promise<boolean> {
        if ((await this.get(key)) !== null) return false;
        return (await insertOrIgnore(db(), this.table, { key: this.prefix + key, value: this.serialize(value), expiration: time() + seconds })) > 0;
    }

    async increment(key: string, value = 1): Promise<number | false> {
        return this.incrementOrDecrement(key, value, (current, v) => current + v);
    }

    async decrement(key: string, value = 1): Promise<number | false> {
        return this.incrementOrDecrement(key, value, (current, v) => current - v);
    }

    private async incrementOrDecrement(key: string, value: number, callback: (current: number, value: number) => number): Promise<number | false> {
        return transaction(async () => {
            const prefixed = this.prefix + key;
            let q = db().selectFrom(this.table).selectAll().where('key', '=', prefixed);
            // SQLite has no row locks (Laravel's SQLite grammar drops FOR UPDATE too).
            if (dbDriver() !== 'sqlite') q = q.forUpdate();
            const row = await q.executeTakeFirst();
            if (!row) return false;
            const current = this.unserialize(row.value);
            if (!isNumeric(current)) return false;
            const next = callback(Math.trunc(Number(current)), value);
            await db().updateTable(this.table).set({ value: this.serialize(next) }).where('key', '=', prefixed).execute();
            return next;
        });
    }

    async forever(key: string, value: Value): Promise<boolean> {
        return this.put(key, value, 315360000);
    }

    async touch(key: string, seconds: number): Promise<boolean> {
        const now = time();
        const updated = await db()
            .updateTable(this.table)
            .set({ expiration: now + seconds })
            .where('key', '=', this.prefix + key)
            .where('expiration', '>', now)
            .executeTakeFirst();
        return Number(updated.numUpdatedRows) > 0;
    }

    async forget(key: string): Promise<boolean> {
        await db()
            .deleteFrom(this.table)
            .where('key', 'in', [this.prefix + key, this.prefix + FLEXIBLE_CREATED_KEY_PREFIX + key])
            .execute();
        return true;
    }

    private async forgetManyIfExpired(keys: string[], prefixed: boolean): Promise<void> {
        const all = keys.flatMap((k) =>
            prefixed ? [k, this.prefix + FLEXIBLE_CREATED_KEY_PREFIX + Str.chopStart(k, this.prefix)] : [this.prefix + k, this.prefix + FLEXIBLE_CREATED_KEY_PREFIX + k],
        );
        await db().deleteFrom(this.table).where('key', 'in', all).where('expiration', '<=', time()).execute();
    }

    async flush(): Promise<boolean> {
        await db().deleteFrom(this.table).execute();
        return true;
    }

    getPrefix(): string {
        return this.prefix;
    }

    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        return new DatabaseLock('cache_locks', this.prefix + name, seconds, owner, this.lockLottery, this.defaultLockTimeoutInSeconds);
    }

    restoreLock(name: string, owner: string): Lock {
        return this.lock(name, 0, owner);
    }
}

/**
 * Illuminate\Cache\RedisStore on a Redis connection (`cache` by default: REDIS_CACHE_DB),
 * with locks on the lock connection (`default`). Keys are REDIS_PREFIX + the cache prefix + the
 * key, as Laravel writes them, so a Laravel install's cache and locks carry over.
 *
 * Values: a finite number is stored as its digits (INCRBY works on it), anything else as PHP
 * serialize(), as Laravel does. One difference: Laravel also stores a numeric *string* raw, so
 * it can't tell "5" from 5 when reading; here a string is always serialized (Laravel reads it
 * back as the same string) and a raw number reads back as a number.
 */
export class RedisStore implements Store {
    constructor(
        private prefix = '',
        private connectionName = 'default',
        private lockConnectionName: string | null = null,
    ) {}

    connection(): RedisConnection {
        return Redis.connection(this.connectionName);
    }

    lockConnection(): RedisConnection {
        return Redis.connection(this.lockConnectionName ?? this.connectionName);
    }

    setConnection(name: string): this {
        this.connectionName = name;
        return this;
    }

    setLockConnection(name: string): this {
        this.lockConnectionName = name;
        return this;
    }

    private pack(value: Value): string {
        if (typeof value === 'number' && Number.isFinite(value)) return phpNumber(value);
        return serialize(value);
    }

    private unpack(raw: string | null): Value {
        if (raw === null) return null;
        if (isNumeric(raw)) return Number(raw);
        try {
            return unserialize(raw);
        } catch {
            // A value PHP wrote with objects: a miss, as the database store treats it.
            return null;
        }
    }

    async get(key: string): Promise<Value> {
        return this.unpack(await this.connection().get(this.prefix + key));
    }

    async many(keys: string[]): Promise<Record<string, Value>> {
        if (!keys.length) return {};
        const values = await this.connection().mget(keys.map((k) => this.prefix + k));
        const out: Record<string, Value> = {};
        keys.forEach((k, i) => (out[k] = this.unpack(values[i] ?? null)));
        return out;
    }

    async put(key: string, value: Value, seconds: number): Promise<boolean> {
        return this.connection().setex(this.prefix + key, Math.max(1, Math.trunc(seconds)), this.pack(value));
    }

    async putMany(values: Record<string, Value>, seconds: number): Promise<boolean> {
        const entries = Object.entries(values).map(([k, v]) => [this.prefix + k, this.pack(v)] as [string, string]);
        if (!entries.length) return false;
        return this.connection().setexMany(entries, Math.max(1, Math.trunc(seconds)));
    }

    async add(key: string, value: Value, seconds: number): Promise<boolean> {
        return this.connection().addIfMissing(this.prefix + key, this.pack(value), Math.max(1, Math.trunc(seconds)));
    }

    async increment(key: string, value = 1): Promise<number | false> {
        try {
            return await this.connection().incrby(this.prefix + key, Math.trunc(value));
        } catch (e) {
            // phpredis answers false when the value isn't an integer.
            if (e instanceof Error && /not an integer|wrong kind/i.test(e.message)) return false;
            throw e;
        }
    }

    async decrement(key: string, value = 1): Promise<number | false> {
        return this.increment(key, -value);
    }

    async forever(key: string, value: Value): Promise<boolean> {
        return this.connection().set(this.prefix + key, this.pack(value));
    }

    async touch(key: string, seconds: number): Promise<boolean> {
        return this.connection().expire(this.prefix + key, Math.max(1, Math.trunc(seconds)));
    }

    async forget(key: string): Promise<boolean> {
        return (await this.connection().del(this.prefix + key)) > 0;
    }

    /** FLUSHDB on the cache connection, as Laravel does (the whole database). */
    async flush(): Promise<boolean> {
        await this.connection().flushdb();
        return true;
    }

    getPrefix(): string {
        return this.prefix;
    }

    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        return new RedisLock(this.lockConnection(), this.prefix + name, seconds, owner);
    }

    restoreLock(name: string, owner: string): Lock {
        return this.lock(name, 0, owner);
    }
}

/** A number as stored in Redis: its digits (PHP's is_numeric() and INCRBY read them). */
function phpNumber(value: number): string {
    return String(value);
}

function isNumeric(v: unknown): boolean {
    if (typeof v === 'number') return Number.isFinite(v);
    return typeof v === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v);
}

/** Illuminate\Cache\MemoizedStore: reads remembered in memory, writes go through. */
export class MemoizedStore implements Store {
    private readonly memo = new Map<string, Value>();

    constructor(private readonly repository: Repository) {}

    private prefixed(key: string): string {
        return this.repository.getStore().getPrefix() + key;
    }

    async get(key: string): Promise<Value> {
        const k = this.prefixed(key);
        if (this.memo.has(k)) return clone(this.memo.get(k));
        const value = await this.repository.get(key);
        this.memo.set(k, clone(value));
        return value;
    }

    async many(keys: string[]): Promise<Record<string, Value>> {
        const out: Record<string, Value> = {};
        for (const k of keys) out[k] = await this.get(k);
        return out;
    }

    async put(key: string, value: Value, seconds: number): Promise<boolean> {
        this.memo.delete(this.prefixed(key));
        return this.repository.put(key, value, seconds);
    }

    async putMany(values: Record<string, Value>, seconds: number): Promise<boolean> {
        for (const k of Object.keys(values)) this.memo.delete(this.prefixed(k));
        return this.repository.putMany(values, seconds);
    }

    async add(key: string, value: Value, seconds: number): Promise<boolean> {
        this.memo.delete(this.prefixed(key));
        return this.repository.add(key, value, seconds);
    }

    async increment(key: string, value = 1): Promise<number | false> {
        this.memo.delete(this.prefixed(key));
        return this.repository.increment(key, value);
    }

    async decrement(key: string, value = 1): Promise<number | false> {
        this.memo.delete(this.prefixed(key));
        return this.repository.decrement(key, value);
    }

    async forever(key: string, value: Value): Promise<boolean> {
        this.memo.delete(this.prefixed(key));
        return this.repository.forever(key, value);
    }

    async touch(key: string, seconds: number): Promise<boolean> {
        this.memo.delete(this.prefixed(key));
        return this.repository.touch(key, seconds);
    }

    async forget(key: string): Promise<boolean> {
        this.memo.delete(this.prefixed(key));
        return this.repository.forget(key);
    }

    async flush(): Promise<boolean> {
        this.memo.clear();
        return this.repository.flush();
    }

    getPrefix(): string {
        return this.repository.getStore().getPrefix();
    }

    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        return this.repository.lock(name, seconds, owner);
    }

    restoreLock(name: string, owner: string): Lock {
        return this.repository.restoreLock(name, owner);
    }
}

// ----------------------------------------------------------------------------
// repository
// ----------------------------------------------------------------------------

/**
 * CacheHit / CacheMissed: Repository reads tell these listeners about each key
 * (Pulse's CacheInteractions recorder listens).
 */
export const cacheReadListeners: ((hit: boolean, key: string) => void)[] = [];

function cacheRead(hit: boolean, key: string): void {
    for (const listener of cacheReadListeners) {
        try {
            listener(hit, key);
        } catch {
            // A listener never breaks a cache read.
        }
    }
}

/** Illuminate\Cache\Repository: TTL rules, remember(), typed getters. */
export class Repository {
    constructor(private readonly store: Store) {}

    getStore(): Store {
        return this.store;
    }

    async has(key: string): Promise<boolean> {
        return (await this.get(key)) !== null;
    }

    async missing(key: string): Promise<boolean> {
        return !(await this.has(key));
    }

    /** get(key, default): the default may be a function, called only on a miss. */
    async get<T = Value>(key: string, fallback: T | (() => Awaitable<T>) | null = null): Promise<T> {
        const value = await this.store.get(key);
        cacheRead(value !== null && value !== undefined, key);
        if (value === null || value === undefined) return (typeof fallback === 'function' ? await (fallback as () => Awaitable<T>)() : fallback) as T;
        return value as T;
    }

    /**
     * many(['a', 'b']) or many({ a: default, b: default }): missing keys get their
     * default (only in the object form, like Laravel).
     */
    async many(keys: string[] | Record<string, unknown>): Promise<Record<string, Value>> {
        const names = Array.isArray(keys) ? keys : Object.keys(keys);
        const values = await this.store.many(names);
        const out: Record<string, Value> = {};
        for (const k of names) {
            const v = values[k];
            cacheRead(v !== null && v !== undefined, k);
            if (v === null || v === undefined) {
                const d = Array.isArray(keys) ? null : (keys as Record<string, unknown>)[k];
                out[k] = typeof d === 'function' ? await (d as () => unknown)() : (d ?? null);
            } else out[k] = v;
        }
        return out;
    }

    async pull<T = Value>(key: string, fallback: T | null = null): Promise<T> {
        const value = await this.get<T>(key, fallback);
        await this.forget(key);
        return value;
    }

    /** put(key, value, ttl): seconds or a Date; null = forever; a TTL <= 0 forgets the key. */
    async put(key: string, value: Value, ttl: Ttl = null): Promise<boolean> {
        if (ttl === null || ttl === undefined) return this.forever(key, value);
        const seconds = getSeconds(ttl);
        if (seconds <= 0) return this.forget(key);
        return this.store.put(key, value, seconds);
    }

    async set(key: string, value: Value, ttl: Ttl = null): Promise<boolean> {
        return this.put(key, value, ttl);
    }

    async putMany(values: Record<string, Value>, ttl: Ttl = null): Promise<boolean> {
        if (ttl === null || ttl === undefined) {
            let ok = true;
            for (const [k, v] of Object.entries(values)) if (!(await this.forever(k, v))) ok = false;
            return ok;
        }
        const seconds = getSeconds(ttl);
        if (seconds <= 0) {
            let ok = true;
            for (const k of Object.keys(values)) if (!(await this.forget(k))) ok = false;
            return ok;
        }
        return this.store.putMany(values, seconds);
    }

    /** add(): store only if missing. Returns whether it was stored. */
    async add(key: string, value: Value, ttl: Ttl = null): Promise<boolean> {
        let seconds: number | null = null;
        if (ttl !== null && ttl !== undefined) {
            seconds = getSeconds(ttl);
            if (seconds <= 0) return false;
            if (this.store.add) return this.store.add(key, value, seconds);
        }
        if ((await this.get(key)) === null) return this.put(key, value, seconds);
        return false;
    }

    async increment(key: string, value = 1): Promise<number | false> {
        return this.store.increment(key, value);
    }

    async decrement(key: string, value = 1): Promise<number | false> {
        return this.store.decrement(key, value);
    }

    async forever(key: string, value: Value): Promise<boolean> {
        return this.store.forever(key, value);
    }

    /** remember(key, ttl, callback): the cached value, or the callback's (then cached). */
    async remember<T>(key: string, ttl: Ttl | ((value: T) => Ttl), callback: () => Awaitable<T>): Promise<T> {
        const value = await this.get<T | null>(key);
        if (value !== null && value !== undefined) return value;
        const fresh = await callback();
        await this.put(key, fresh, typeof ttl === 'function' ? ttl(fresh) : ttl);
        return fresh;
    }

    async rememberForever<T>(key: string, callback: () => Awaitable<T>): Promise<T> {
        const value = await this.get<T | null>(key);
        if (value !== null && value !== undefined) return value;
        const fresh = await callback();
        await this.forever(key, fresh);
        return fresh;
    }

    async sear<T>(key: string, callback: () => Awaitable<T>): Promise<T> {
        return this.rememberForever(key, callback);
    }

    async touch(key: string, ttl: number | Date): Promise<boolean> {
        const seconds = getSeconds(ttl);
        if (seconds <= 0) return this.forget(key);
        return this.store.touch(key, seconds);
    }

    async forget(key: string): Promise<boolean> {
        return this.store.forget(key);
    }

    async delete(key: string): Promise<boolean> {
        return this.forget(key);
    }

    async flush(): Promise<boolean> {
        return this.store.flush();
    }

    async clear(): Promise<boolean> {
        return this.flush();
    }

    lock(name: string, seconds = 0, owner: string | null = null): Lock {
        return this.store.lock(name, seconds, owner);
    }

    restoreLock(name: string, owner: string): Lock {
        return this.store.restoreLock(name, owner);
    }

    /** withoutOverlapping(key, callback, lockFor, waitFor). */
    async withoutOverlapping<T>(key: string, callback: () => Awaitable<T>, lockFor = 0, waitFor = 10, owner: string | null = null): Promise<T> {
        return this.store.lock(key, lockFor, owner).block(waitFor, callback);
    }

    async string(key: string, fallback: string | null = null): Promise<string> {
        const v: unknown = await this.get<unknown>(key, fallback);
        if (typeof v !== 'string') throw new Error(`Cache value for key [${key}] must be a string, ${phpType(v)} given.`);
        return v;
    }

    async integer(key: string, fallback: number | null = null): Promise<number> {
        const v: unknown = await this.get<unknown>(key, fallback);
        if (typeof v === 'number' && Number.isInteger(v)) return v;
        if (typeof v === 'string' && /^[+-]?\d+$/.test(v.trim())) return Number(v);
        throw new Error(`Cache value for key [${key}] must be an integer, ${phpType(v)} given.`);
    }

    async float(key: string, fallback: number | null = null): Promise<number> {
        const v: unknown = await this.get<unknown>(key, fallback);
        if (typeof v === 'number') return v;
        if (isNumeric(v)) return Number(v);
        throw new Error(`Cache value for key [${key}] must be a float, ${phpType(v)} given.`);
    }

    async boolean(key: string, fallback: boolean | null = null): Promise<boolean> {
        const v: unknown = await this.get<unknown>(key, fallback);
        if (typeof v !== 'boolean') throw new Error(`Cache value for key [${key}] must be a boolean, ${phpType(v)} given.`);
        return v;
    }

    async array<T = Value>(key: string, fallback: T[] | Record<string, T> | null = null): Promise<T[] | Record<string, T>> {
        const v: unknown = await this.get<unknown>(key, fallback);
        if (v === null || typeof v !== 'object') throw new Error(`Cache value for key [${key}] must be an array, ${phpType(v)} given.`);
        return v as T[] | Record<string, T>;
    }
}

function phpType(v: unknown): string {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'boolean') return 'boolean';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'double';
    if (typeof v === 'string') return 'string';
    if (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype) return 'array';
    return 'object';
}

// ----------------------------------------------------------------------------
// manager + facade
// ----------------------------------------------------------------------------

type StoreConfig = Record<string, unknown> & { driver?: string };

/** Illuminate\Cache\CacheManager: resolves stores from config('cache.stores.*'). */
export class CacheManager {
    private readonly stores = new Map<string, Repository>();
    private readonly customCreators = new Map<string, (config: StoreConfig) => Store>();

    getDefaultDriver(): string {
        return String(config('cache.default', 'database'));
    }

    /** Cache::store($name): the repository for a configured store. */
    store(name: string | null = null): Repository {
        const n = name ?? this.getDefaultDriver();
        let repo = this.stores.get(n);
        if (!repo) {
            repo = new Repository(this.resolve(n));
            this.stores.set(n, repo);
        }
        return repo;
    }

    driver(name: string | null = null): Repository {
        return this.store(name);
    }

    /** Cache::memo($store): reads memoized for the current request (scope), writes through. */
    memo(name: string | null = null): Repository {
        const n = name ?? this.getDefaultDriver();
        const key = `cache.memo.${n}`;
        let repo = scoped<Repository>(key);
        if (!repo) {
            repo = new Repository(new MemoizedStore(this.store(n)));
            setScoped(key, repo);
        }
        return repo;
    }

    /** Cache::extend($driver, $factory) for a custom driver. */
    extend(driver: string, factory: (config: StoreConfig) => Store): this {
        this.customCreators.set(driver, factory);
        return this;
    }

    /** Forget resolved stores (Cache::forgetDriver). */
    forgetDriver(name: string | null = null): this {
        this.stores.delete(name ?? this.getDefaultDriver());
        return this;
    }

    private resolve(name: string): Store {
        const cfg = config<StoreConfig | null>(`cache.stores.${name}`, null);
        if (!cfg) throw new Error(`Cache store [${name}] is not defined.`);
        const driverName = String(cfg.driver ?? '');
        const custom = this.customCreators.get(driverName);
        if (custom) return custom(cfg);
        const prefix = cfg.prefix !== undefined && cfg.prefix !== null ? String(cfg.prefix) : String(config('cache.prefix', '') ?? '');
        switch (driverName) {
            case 'array':
                return new ArrayStore();
            case 'null':
                return new NullStore();
            case 'database': {
                const lottery = (cfg.lock_lottery as [number, number] | undefined) ?? [2, 100];
                return new DatabaseStore(prefix, lottery, Number(cfg.lock_timeout ?? 86400));
            }
            case 'redis': {
                const connection = String(cfg.connection ?? 'default');
                return new RedisStore(prefix, connection, cfg.lock_connection ? String(cfg.lock_connection) : connection);
            }
            case 'file':
                return new FileStore(String(cfg.path ?? storagePath('framework/cache/data')), cfg.lock_path ? String(cfg.lock_path) : null);
            case 'storage': {
                // Laravel 13's StorageStore: the file layout on a filesystem disk (only local disks here).
                const diskName = String(cfg.disk ?? config('filesystems.default', 'local') ?? 'local');
                const disk = (config<Record<string, unknown> | undefined>(`filesystems.disks.${diskName}`) ?? {}) as Record<string, unknown>;
                if (disk.driver !== 'local') throw new Error(`Cache driver [storage] needs a local disk; [${diskName}] uses [${String(disk.driver)}].`);
                return new FileStore(path.join(String(disk.root ?? storagePath('app')), String(cfg.path ?? 'framework/cache/data')));
            }
            case 'failover': {
                const names = ((cfg.stores as string[] | undefined) ?? []).map(String);
                return new FailoverStore(names.map((n) => () => this.store(n).getStore()));
            }
            default:
                // memcached, dynamodb and octane need a PHP extension, the AWS SDK or Octane, which the Laravel app doesn't install.
                throw new Error(`Cache driver [${driverName}] is not supported (stores: database, redis, file, storage, failover, array, null).`);
        }
    }

    // The default store's Repository methods (Cache::get(...) etc.).
    has(key: string) { return this.store().has(key); }
    missing(key: string) { return this.store().missing(key); }
    get<T = Value>(key: string, fallback: T | (() => Awaitable<T>) | null = null) { return this.store().get<T>(key, fallback); }
    many(keys: string[] | Record<string, unknown>) { return this.store().many(keys); }
    pull<T = Value>(key: string, fallback: T | null = null) { return this.store().pull<T>(key, fallback); }
    put(key: string, value: Value, ttl: Ttl = null) { return this.store().put(key, value, ttl); }
    /** Cache::set(key, value, ttl); set(name, repository) installs a ready store (tests). */
    set(key: string, value: Value, ttl?: Ttl): Promise<boolean>;
    set(name: string, repository: Repository): this;
    set(key: string, value: unknown, ttl: Ttl = null): Promise<boolean> | this {
        if (value instanceof Repository) {
            this.stores.set(key, value);
            return this;
        }
        return this.store().put(key, value, ttl);
    }
    putMany(values: Record<string, Value>, ttl: Ttl = null) { return this.store().putMany(values, ttl); }
    add(key: string, value: Value, ttl: Ttl = null) { return this.store().add(key, value, ttl); }
    increment(key: string, value = 1) { return this.store().increment(key, value); }
    decrement(key: string, value = 1) { return this.store().decrement(key, value); }
    forever(key: string, value: Value) { return this.store().forever(key, value); }
    remember<T>(key: string, ttl: Ttl | ((value: T) => Ttl), callback: () => Awaitable<T>) { return this.store().remember<T>(key, ttl, callback); }
    rememberForever<T>(key: string, callback: () => Awaitable<T>) { return this.store().rememberForever<T>(key, callback); }
    sear<T>(key: string, callback: () => Awaitable<T>) { return this.store().sear<T>(key, callback); }
    touch(key: string, ttl: number | Date) { return this.store().touch(key, ttl); }
    forget(key: string) { return this.store().forget(key); }
    delete(key: string) { return this.store().delete(key); }
    flush() { return this.store().flush(); }
    clear() { return this.store().clear(); }
    lock(name: string, seconds = 0, owner: string | null = null) { return this.store().lock(name, seconds, owner); }
    restoreLock(name: string, owner: string) { return this.store().restoreLock(name, owner); }
    withoutOverlapping<T>(key: string, callback: () => Awaitable<T>, lockFor = 0, waitFor = 10, owner: string | null = null) { return this.store().withoutOverlapping<T>(key, callback, lockFor, waitFor, owner); }
    string(key: string, fallback: string | null = null) { return this.store().string(key, fallback); }
    integer(key: string, fallback: number | null = null) { return this.store().integer(key, fallback); }
    float(key: string, fallback: number | null = null) { return this.store().float(key, fallback); }
    boolean(key: string, fallback: boolean | null = null) { return this.store().boolean(key, fallback); }
    array<T = Value>(key: string, fallback: T[] | Record<string, T> | null = null) { return this.store().array<T>(key, fallback); }
    getStore(): Store { return this.store().getStore(); }
    getPrefix(): string { return this.store().getStore().getPrefix(); }
}

/** The Cache facade (container key 'cache'; tests get a fresh manager per test). */
export const Cache = facade('cache', () => new CacheManager());
