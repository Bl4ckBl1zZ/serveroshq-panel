/**
 * Redis (Illuminate\Redis\RedisManager) over ioredis, configured from config('database.redis')
 * exactly as Laravel reads it: REDIS_URL or REDIS_HOST / REDIS_PORT / REDIS_USERNAME /
 * REDIS_PASSWORD, REDIS_DB for `default` and REDIS_CACHE_DB for `cache`, REDIS_PREFIX as the
 * key prefix of every connection, REDIS_MAX_RETRIES and the backoff settings. REDIS_CLIENT may
 * be `phpredis` (Laravel's default, what compose.yaml sets) or `predis`: both mean "the Redis
 * client" here.
 *
 *   const redis = Redis.connection('cache');
 *   await redis.get('key');                      // reads `<REDIS_PREFIX>key`
 *
 * Keys are prefixed here (not by ioredis), the way phpredis' OPT_PREFIX does it: every key
 * argument, including the KEYS of a script, gets the connection's prefix, so the panel and a
 * Laravel install it replaces read and write the same keys.
 *
 * The store and queue code calls named operations (`addIfMissing`, `releaseLock`, `queuePop`...)
 * rather than raw scripts, so tests can swap in `FakeRedisServer` (`Redis.fake()`); the real
 * client runs Laravel's own Lua scripts for them.
 *
 * Connections are shared by the whole process (the container is reset between tests; sockets
 * aren't). `Redis.disconnect()` closes them (tests, one-shot commands).
 */
import IORedis, { type RedisOptions } from 'ioredis';
import { config } from './config';
import { facade } from './container';

// ----------------------------------------------------------------------------
// Lua scripts (Illuminate\Cache\LuaScripts, Illuminate\Queue\LuaScripts)
// ----------------------------------------------------------------------------

export const LuaScripts = {
    cacheAdd: `return redis.call('exists',KEYS[1])<1 and redis.call('setex',KEYS[1],ARGV[2],ARGV[1])`,
    refreshLock: `if redis.call("get",KEYS[1]) == ARGV[1] then
    if tonumber(ARGV[2]) > 0 then
        return redis.call("expire",KEYS[1],ARGV[2])
    end

    redis.call("persist",KEYS[1])

    return 1
else
    return 0
end`,
    releaseLock: `if redis.call("get",KEYS[1]) == ARGV[1] then
    return redis.call("del",KEYS[1])
else
    return 0
end`,
    queueSize: `return redis.call('llen', KEYS[1]) + redis.call('zcard', KEYS[2]) + redis.call('zcard', KEYS[3])`,
    queuePush: `-- Push the job onto the queue...
redis.call('rpush', KEYS[1], ARGV[1])
-- Push a notification onto the "notify" queue...
redis.call('rpush', KEYS[2], 1)`,
    queueLater: `-- Push the job onto the delayed queue...
redis.call('zadd', KEYS[1], ARGV[1], ARGV[2])`,
    queuePop: `-- Pop the first job off of the queue...
local job = redis.call('lpop', KEYS[1])
local reserved = false

if(job ~= false) then
    -- Increment the attempt count and place job on the reserved queue...
    reserved = cjson.decode(job)
    reserved['attempts'] = reserved['attempts'] + 1
    reserved = cjson.encode(reserved)
    redis.call('zadd', KEYS[2], ARGV[1], reserved)
    redis.call('lpop', KEYS[3])
end

return {job, reserved}`,
    queueRelease: `-- Remove the job from the current queue...
redis.call('zrem', KEYS[2], ARGV[1])

-- Add the job onto the "delayed" queue...
redis.call('zadd', KEYS[1], ARGV[2], ARGV[1])

return true`,
    queueMigrate: `-- Get all of the jobs with an expired "score"...
local val = redis.call('zrangebyscore', KEYS[1], '-inf', ARGV[1], 'limit', 0, ARGV[2])

-- If we have values in the array, we will remove them from the first queue
-- and add them onto the destination queue in chunks of 100, which moves
-- all of the appropriate jobs onto the destination queue very safely.
if(next(val) ~= nil) then
    redis.call('zremrangebyrank', KEYS[1], 0, #val - 1)

    for i = 1, #val, 100 do
        redis.call('rpush', KEYS[2], unpack(val, i, math.min(i+99, #val)))
        -- Push a notification for every job that was migrated...
        for j = i, math.min(i+99, #val) do
            redis.call('rpush', KEYS[3], 1)
        end
    end
end

return val`,
    queueClear: `local size = redis.call('llen', KEYS[1]) + redis.call('zcard', KEYS[2]) + redis.call('zcard', KEYS[3])
redis.call('del', KEYS[1], KEYS[2], KEYS[3], KEYS[4])
return size`,
} as const;

// ----------------------------------------------------------------------------
// the operations the cache, locks, sessions and queue need (keys already prefixed)
// ----------------------------------------------------------------------------

export interface RedisCommands {
    get(key: string): Promise<string | null>;
    mget(keys: string[]): Promise<(string | null)[]>;
    /** SETEX for each pair inside MULTI/EXEC; true when every SETEX answered OK. */
    setexMany(entries: [string, string][], seconds: number): Promise<boolean>;
    setex(key: string, seconds: number, value: string): Promise<boolean>;
    set(key: string, value: string): Promise<boolean>;
    /** SET key value EX seconds NX. */
    setNxEx(key: string, value: string, seconds: number): Promise<boolean>;
    /** SETNX: 1 when set. */
    setnx(key: string, value: string): Promise<number>;
    /** INCRBY (a negative amount decrements); throws when the value isn't an integer. */
    incrby(key: string, amount: number): Promise<number>;
    del(keys: string[]): Promise<number>;
    expire(key: string, seconds: number): Promise<boolean>;
    flushdb(): Promise<void>;
    keys(pattern: string): Promise<string[]>;
    zrem(key: string, member: string): Promise<number>;
    zcard(key: string): Promise<number>;
    llen(key: string): Promise<number>;
    /** BLPOP with a timeout in seconds; null when nothing came. */
    blpop(key: string, seconds: number): Promise<[string, string] | null>;
    /** The scripts, by name. */
    addIfMissing(key: string, value: string, seconds: number): Promise<boolean>;
    refreshLock(key: string, owner: string, seconds: number): Promise<boolean>;
    releaseLock(key: string, owner: string): Promise<boolean>;
    queueSize(queue: string, delayed: string, reserved: string): Promise<number>;
    queuePush(queue: string, notify: string, payload: string): Promise<void>;
    queueLater(delayed: string, availableAt: number, payload: string): Promise<void>;
    queuePop(queue: string, reserved: string, notify: string, reserveUntil: number): Promise<[string | null, string | null]>;
    queueRelease(delayed: string, reserved: string, job: string, availableAt: number): Promise<void>;
    queueMigrate(from: string, to: string, notify: string, now: number, limit: number): Promise<string[]>;
    queueClear(queue: string, delayed: string, reserved: string, notify: string): Promise<number>;
    quit(): Promise<void>;
}

/** The real client. */
export class IoRedisCommands implements RedisCommands {
    constructor(readonly client: IORedis) {}

    private async script(lua: string, keys: string[], args: (string | number)[]): Promise<unknown> {
        return this.client.eval(lua, keys.length, ...keys, ...args.map(String));
    }

    get(key: string) {
        return this.client.get(key);
    }
    async mget(keys: string[]) {
        return keys.length === 0 ? [] : this.client.mget(...keys);
    }
    async setexMany(entries: [string, string][], seconds: number) {
        const multi = this.client.multi();
        for (const [key, value] of entries) multi.setex(key, seconds, value);
        const results = (await multi.exec()) ?? [];
        return results.length > 0 && results.every(([error, reply]) => !error && reply === 'OK');
    }
    async setex(key: string, seconds: number, value: string) {
        return (await this.client.setex(key, seconds, value)) === 'OK';
    }
    async set(key: string, value: string) {
        return (await this.client.set(key, value)) === 'OK';
    }
    async setNxEx(key: string, value: string, seconds: number) {
        return (await this.client.set(key, value, 'EX', seconds, 'NX')) === 'OK';
    }
    setnx(key: string, value: string) {
        return this.client.setnx(key, value);
    }
    incrby(key: string, amount: number) {
        return this.client.incrby(key, amount);
    }
    async del(keys: string[]) {
        return keys.length === 0 ? 0 : this.client.del(...keys);
    }
    async expire(key: string, seconds: number) {
        return (await this.client.expire(key, seconds)) === 1;
    }
    async flushdb() {
        await this.client.flushdb();
    }
    keys(pattern: string) {
        return this.client.keys(pattern);
    }
    zrem(key: string, member: string) {
        return this.client.zrem(key, member);
    }
    zcard(key: string) {
        return this.client.zcard(key);
    }
    llen(key: string) {
        return this.client.llen(key);
    }
    /** BLPOP holds its socket until it answers, so it runs on its own client, not the shared one. */
    private blocking: IORedis | null = null;
    async blpop(key: string, seconds: number) {
        if (!this.blocking) {
            this.blocking = this.client.duplicate();
            this.blocking.on('error', () => undefined);
        }
        return (await this.blocking.blpop(key, seconds)) as [string, string] | null;
    }
    async addIfMissing(key: string, value: string, seconds: number) {
        return Boolean(await this.script(LuaScripts.cacheAdd, [key], [value, seconds]));
    }
    async refreshLock(key: string, owner: string, seconds: number) {
        return Boolean(await this.script(LuaScripts.refreshLock, [key], [owner, seconds]));
    }
    async releaseLock(key: string, owner: string) {
        return Boolean(await this.script(LuaScripts.releaseLock, [key], [owner]));
    }
    async queueSize(queue: string, delayed: string, reserved: string) {
        return Number(await this.script(LuaScripts.queueSize, [queue, delayed, reserved], []));
    }
    async queuePush(queue: string, notify: string, payload: string) {
        await this.script(LuaScripts.queuePush, [queue, notify], [payload]);
    }
    async queueLater(delayed: string, availableAt: number, payload: string) {
        await this.script(LuaScripts.queueLater, [delayed], [availableAt, payload]);
    }
    async queuePop(queue: string, reserved: string, notify: string, reserveUntil: number): Promise<[string | null, string | null]> {
        const result = (await this.script(LuaScripts.queuePop, [queue, reserved, notify], [reserveUntil])) as (string | null)[] | null;
        // Lua false comes back as nil.
        return [result?.[0] || null, result?.[1] || null];
    }
    async queueRelease(delayed: string, reserved: string, job: string, availableAt: number) {
        await this.script(LuaScripts.queueRelease, [delayed, reserved], [job, availableAt]);
    }
    async queueMigrate(from: string, to: string, notify: string, now: number, limit: number) {
        return ((await this.script(LuaScripts.queueMigrate, [from, to, notify], [now, limit])) as string[] | null) ?? [];
    }
    async queueClear(queue: string, delayed: string, reserved: string, notify: string) {
        return Number(await this.script(LuaScripts.queueClear, [queue, delayed, reserved, notify], []));
    }
    async quit() {
        const blocking = this.blocking;
        this.blocking = null;
        for (const client of blocking ? [this.client, blocking] : [this.client]) {
            try {
                await client.quit();
            } catch {
                client.disconnect();
            }
        }
    }
}

// ----------------------------------------------------------------------------
// a connection: the prefix plus the commands
// ----------------------------------------------------------------------------

/** Illuminate\Redis\Connections\Connection: a named connection with its key prefix. */
export class RedisConnection {
    constructor(
        readonly name: string,
        readonly prefix: string,
        readonly commands: RedisCommands,
    ) {}

    /** The stored key for a key (phpredis' _prefix()). */
    key(key: string): string {
        return this.prefix + key;
    }

    get(key: string) {
        return this.commands.get(this.key(key));
    }
    mget(keys: string[]) {
        return this.commands.mget(keys.map((k) => this.key(k)));
    }
    setexMany(entries: [string, string][], seconds: number) {
        return this.commands.setexMany(
            entries.map(([k, v]) => [this.key(k), v]),
            seconds,
        );
    }
    setex(key: string, seconds: number, value: string) {
        return this.commands.setex(this.key(key), seconds, value);
    }
    set(key: string, value: string) {
        return this.commands.set(this.key(key), value);
    }
    setNxEx(key: string, value: string, seconds: number) {
        return this.commands.setNxEx(this.key(key), value, seconds);
    }
    setnx(key: string, value: string) {
        return this.commands.setnx(this.key(key), value);
    }
    incrby(key: string, amount: number) {
        return this.commands.incrby(this.key(key), amount);
    }
    del(...keys: string[]) {
        return this.commands.del(keys.map((k) => this.key(k)));
    }
    expire(key: string, seconds: number) {
        return this.commands.expire(this.key(key), seconds);
    }
    flushdb() {
        return this.commands.flushdb();
    }
    /** KEYS with the prefix added to the pattern; the answers keep it, as phpredis returns them. */
    keys(pattern: string) {
        return this.commands.keys(this.key(pattern));
    }
    zrem(key: string, member: string) {
        return this.commands.zrem(this.key(key), member);
    }
    zcard(key: string) {
        return this.commands.zcard(this.key(key));
    }
    llen(key: string) {
        return this.commands.llen(this.key(key));
    }
    blpop(key: string, seconds: number) {
        return this.commands.blpop(this.key(key), seconds);
    }
    addIfMissing(key: string, value: string, seconds: number) {
        return this.commands.addIfMissing(this.key(key), value, seconds);
    }
    refreshLock(key: string, owner: string, seconds: number) {
        return this.commands.refreshLock(this.key(key), owner, seconds);
    }
    releaseLock(key: string, owner: string) {
        return this.commands.releaseLock(this.key(key), owner);
    }
    queueSize(queue: string) {
        return this.commands.queueSize(this.key(queue), this.key(`${queue}:delayed`), this.key(`${queue}:reserved`));
    }
    queuePush(queue: string, payload: string) {
        return this.commands.queuePush(this.key(queue), this.key(`${queue}:notify`), payload);
    }
    queueLater(queue: string, availableAt: number, payload: string) {
        return this.commands.queueLater(this.key(`${queue}:delayed`), availableAt, payload);
    }
    queuePop(queue: string, reserveUntil: number) {
        return this.commands.queuePop(this.key(queue), this.key(`${queue}:reserved`), this.key(`${queue}:notify`), reserveUntil);
    }
    queueRelease(queue: string, job: string, availableAt: number) {
        return this.commands.queueRelease(this.key(`${queue}:delayed`), this.key(`${queue}:reserved`), job, availableAt);
    }
    queueMigrate(from: string, to: string, now: number, limit: number) {
        return this.commands.queueMigrate(this.key(from), this.key(to), this.key(`${to}:notify`), now, limit);
    }
    queueClear(queue: string) {
        return this.commands.queueClear(this.key(queue), this.key(`${queue}:delayed`), this.key(`${queue}:reserved`), this.key(`${queue}:notify`));
    }
}

// ----------------------------------------------------------------------------
// configuration
// ----------------------------------------------------------------------------

export interface RedisConnectionConfig {
    host: string;
    port: number;
    username: string | null;
    password: string | null;
    database: number;
    prefix: string;
    tls: boolean;
    maxRetries: number;
    backoffBase: number;
    backoffCap: number;
    name: string | null;
    readTimeout: number | null;
}

type Cfg = Record<string, unknown>;

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/**
 * The settings for a connection, as Laravel's RedisManager::resolve() merges them: the
 * connection's keys over `options` (so `options.prefix` is every connection's prefix), with
 * REDIS_URL's parts (ConfigurationUrlParser) over both.
 */
export function redisConnectionConfig(name: string): RedisConnectionConfig {
    const redis = (config<Cfg | undefined>('database.redis') ?? {}) as Cfg;
    const client = String(redis.client ?? 'phpredis');
    if (!['phpredis', 'predis'].includes(client) && typeof redis.client === 'string') {
        throw new Error(`Redis client [${client}] is not supported (use phpredis or predis; both run on the same client here).`);
    }
    const connection = redis[name] as Cfg | undefined;
    if (!connection || typeof connection !== 'object' || name === 'options' || name === 'client') {
        throw new Error(`Redis connection [${name}] not configured.`);
    }
    const options = (redis.options ?? {}) as Cfg;
    const merged: Cfg = { ...options, ...connection };
    const url = str(merged.url);
    if (url) {
        const u = new URL(url);
        if (u.hostname) merged.host = decodeURIComponent(u.hostname.replace(/^\[|\]$/g, ''));
        if (u.port) merged.port = u.port;
        if (u.username) merged.username = decodeURIComponent(u.username);
        if (u.password) merged.password = decodeURIComponent(u.password);
        const db = u.pathname.replace(/^\//, '');
        if (db !== '') merged.database = db;
        if (u.protocol === 'rediss:' || u.protocol === 'tls:') merged.scheme = 'tls';
    }
    const host = String(merged.host ?? '127.0.0.1');
    return {
        host: host.replace(/^tls:\/\//, ''),
        port: Number(merged.port ?? 6379) || 6379,
        username: str(merged.username),
        password: str(merged.password),
        database: Number(merged.database ?? 0) || 0,
        prefix: String(merged.prefix ?? ''),
        tls: merged.scheme === 'tls' || host.startsWith('tls://'),
        maxRetries: merged.max_retries === undefined || merged.max_retries === null ? 3 : Number(merged.max_retries),
        backoffBase: Number(merged.backoff_base ?? 100) || 100,
        backoffCap: Number(merged.backoff_cap ?? 1000) || 1000,
        name: str(merged.name),
        readTimeout: merged.read_timeout ? Number(merged.read_timeout) : null,
    };
}

/** ioredis settings for a connection: commands fail after max_retries instead of queueing forever. */
export function ioRedisOptions(cfg: RedisConnectionConfig): RedisOptions {
    let previous = cfg.backoffBase;
    return {
        host: cfg.host,
        port: cfg.port,
        username: cfg.username ?? undefined,
        password: cfg.password ?? undefined,
        db: cfg.database,
        tls: cfg.tls ? {} : undefined,
        connectionName: cfg.name ?? undefined,
        commandTimeout: cfg.readTimeout ? cfg.readTimeout * 1000 : undefined,
        lazyConnect: true,
        maxRetriesPerRequest: Math.max(0, cfg.maxRetries),
        connectTimeout: 5000,
        // decorrelated jitter, Laravel's default backoff algorithm, between base and cap.
        retryStrategy: () => {
            previous = Math.min(cfg.backoffCap, Math.floor(cfg.backoffBase + Math.random() * (previous * 3 - cfg.backoffBase)));
            return Math.max(cfg.backoffBase, previous);
        },
    };
}

// ----------------------------------------------------------------------------
// manager + facade
// ----------------------------------------------------------------------------

type Clients = Map<string, RedisCommands>;
const CLIENTS = Symbol.for('serveros.redis.clients');
const g = globalThis as unknown as Record<symbol, Clients | undefined>;
/** One client per server/database/credentials, for the whole process. */
const clients: Clients = (g[CLIENTS] ??= new Map());

function clientKey(cfg: RedisConnectionConfig): string {
    return JSON.stringify([cfg.host, cfg.port, cfg.database, cfg.username, cfg.password, cfg.tls]);
}

export class RedisManager {
    protected readonly resolved = new Map<string, RedisConnection>();

    /** Redis::connection($name): `default` unless named. */
    connection(name: string | null = null): RedisConnection {
        const n = name ?? 'default';
        let conn = this.resolved.get(n);
        if (!conn) {
            const cfg = redisConnectionConfig(n);
            conn = new RedisConnection(n, cfg.prefix, this.commandsFor(cfg));
            this.resolved.set(n, conn);
        }
        return conn;
    }

    protected commandsFor(cfg: RedisConnectionConfig): RedisCommands {
        const key = clientKey(cfg);
        let commands = clients.get(key);
        if (!commands) {
            const client = new IORedis(ioRedisOptions(cfg));
            // Errors reach the caller of each command; don't also crash on the socket's 'error'.
            client.on('error', () => undefined);
            commands = new IoRedisCommands(client);
            clients.set(key, commands);
        }
        return commands;
    }

    /** Close every connection this process opened (Redis::purge for all). */
    async disconnect(): Promise<void> {
        this.resolved.clear();
        await disconnectRedis();
    }

    /**
     * Swap every connection for an in-memory server (tests): one FakeRedisServer per
     * database number, shared by connections that point at the same database.
     */
    fake(): FakeRedisManager {
        const fake = new FakeRedisManager();
        Redis.swap(fake);
        return fake;
    }
}

/** Closes the process' Redis clients. */
export async function disconnectRedis(): Promise<void> {
    const all = [...clients.values()];
    clients.clear();
    await Promise.all(all.map((c) => c.quit()));
}

export class FakeRedisManager extends RedisManager {
    readonly servers = new Map<number, FakeRedisCommands>();

    protected override commandsFor(cfg: RedisConnectionConfig): RedisCommands {
        let server = this.servers.get(cfg.database);
        if (!server) {
            server = new FakeRedisCommands();
            this.servers.set(cfg.database, server);
        }
        return server;
    }

    /** The fake database a connection writes to (to look at raw keys in tests). */
    server(name: string | null = null): FakeRedisCommands {
        return this.connection(name).commands as FakeRedisCommands;
    }
}

/** The Redis facade (container key 'redis'). */
export const Redis = facade('redis', () => new RedisManager());

// ----------------------------------------------------------------------------
// the in-memory fake
// ----------------------------------------------------------------------------

type Entry = { kind: 'string'; value: string } | { kind: 'list'; value: string[] } | { kind: 'zset'; value: Map<string, number> };

/**
 * One Redis database in memory, with the operations above (the scripts' effects written out in
 * TypeScript). Expiry follows the real clock, as Redis does.
 */
export class FakeRedisCommands implements RedisCommands {
    readonly data = new Map<string, Entry>();
    private readonly expires = new Map<string, number>();

    now(): number {
        return Date.now();
    }

    private live(key: string): Entry | undefined {
        const at = this.expires.get(key);
        if (at !== undefined && at <= this.now()) {
            this.data.delete(key);
            this.expires.delete(key);
        }
        return this.data.get(key);
    }

    private string(key: string): string | null {
        const e = this.live(key);
        if (!e) return null;
        if (e.kind !== 'string') throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
        return e.value;
    }

    private list(key: string, create = false): string[] | null {
        const e = this.live(key);
        if (!e) {
            if (!create) return null;
            const value: string[] = [];
            this.data.set(key, { kind: 'list', value });
            return value;
        }
        if (e.kind !== 'list') throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
        return e.value;
    }

    private zset(key: string, create = false): Map<string, number> | null {
        const e = this.live(key);
        if (!e) {
            if (!create) return null;
            const value = new Map<string, number>();
            this.data.set(key, { kind: 'zset', value });
            return value;
        }
        if (e.kind !== 'zset') throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
        return e.value;
    }

    private put(key: string, value: string, seconds: number | null): void {
        this.data.set(key, { kind: 'string', value });
        if (seconds === null) this.expires.delete(key);
        else this.expires.set(key, this.now() + seconds * 1000);
    }

    /** Seconds left on a key (-1 none, -2 missing), like TTL. */
    ttl(key: string): number {
        if (!this.live(key)) return -2;
        const at = this.expires.get(key);
        return at === undefined ? -1 : Math.ceil((at - this.now()) / 1000);
    }

    async get(key: string) {
        return this.string(key);
    }
    async mget(keys: string[]) {
        return keys.map((k) => {
            const e = this.live(k);
            return e?.kind === 'string' ? e.value : null;
        });
    }
    async setexMany(entries: [string, string][], seconds: number) {
        for (const [k, v] of entries) this.put(k, v, seconds);
        return entries.length > 0;
    }
    async setex(key: string, seconds: number, value: string) {
        if (seconds <= 0) throw new Error("ERR invalid expire time in 'setex' command");
        this.put(key, value, seconds);
        return true;
    }
    async set(key: string, value: string) {
        this.put(key, value, null);
        return true;
    }
    async setNxEx(key: string, value: string, seconds: number) {
        if (this.live(key)) return false;
        this.put(key, value, seconds);
        return true;
    }
    async setnx(key: string, value: string) {
        if (this.live(key)) return 0;
        this.put(key, value, null);
        return 1;
    }
    async incrby(key: string, amount: number) {
        const current = this.string(key);
        if (current !== null && !/^-?\d+$/.test(current)) throw new Error('ERR value is not an integer or out of range');
        const next = Number(current ?? 0) + amount;
        const at = this.expires.get(key);
        this.data.set(key, { kind: 'string', value: String(next) });
        if (at === undefined) this.expires.delete(key);
        return next;
    }
    async del(keys: string[]) {
        let n = 0;
        for (const k of keys) {
            if (this.live(k)) n++;
            this.data.delete(k);
            this.expires.delete(k);
        }
        return n;
    }
    async expire(key: string, seconds: number) {
        if (!this.live(key)) return false;
        if (seconds <= 0) {
            this.data.delete(key);
            this.expires.delete(key);
        } else this.expires.set(key, this.now() + seconds * 1000);
        return true;
    }
    async flushdb() {
        this.data.clear();
        this.expires.clear();
    }
    async keys(pattern: string) {
        const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
        return [...this.data.keys()].filter((k) => this.live(k) && re.test(k));
    }
    async zrem(key: string, member: string) {
        return this.zset(key)?.delete(member) ? 1 : 0;
    }
    async zcard(key: string) {
        return this.zset(key)?.size ?? 0;
    }
    async llen(key: string) {
        return this.list(key)?.length ?? 0;
    }
    async blpop(key: string, seconds: number): Promise<[string, string] | null> {
        const until = Date.now() + seconds * 1000;
        for (;;) {
            const list = this.list(key);
            if (list && list.length > 0) {
                const value = list.shift()!;
                if (list.length === 0) this.data.delete(key);
                return [key, value];
            }
            if (Date.now() >= until) return null;
            await new Promise((r) => setTimeout(r, 20));
        }
    }
    async addIfMissing(key: string, value: string, seconds: number) {
        if (this.live(key)) return false;
        return this.setex(key, seconds, value);
    }
    async refreshLock(key: string, owner: string, seconds: number) {
        if (this.string(key) !== owner) return false;
        if (seconds > 0) return this.expire(key, seconds);
        this.expires.delete(key);
        return true;
    }
    async releaseLock(key: string, owner: string) {
        if (this.string(key) !== owner) return false;
        return (await this.del([key])) > 0;
    }
    async queueSize(queue: string, delayed: string, reserved: string) {
        return (await this.llen(queue)) + (await this.zcard(delayed)) + (await this.zcard(reserved));
    }
    async queuePush(queue: string, notify: string, payload: string) {
        this.list(queue, true)!.push(payload);
        this.list(notify, true)!.push('1');
    }
    async queueLater(delayed: string, availableAt: number, payload: string) {
        this.zset(delayed, true)!.set(payload, availableAt);
    }
    async queuePop(queue: string, reserved: string, notify: string, reserveUntil: number): Promise<[string | null, string | null]> {
        const list = this.list(queue);
        const job = list?.shift() ?? null;
        if (list && list.length === 0) this.data.delete(queue);
        if (job === null) return [null, null];
        const decoded = JSON.parse(job) as Record<string, unknown>;
        decoded.attempts = Number(decoded.attempts ?? 0) + 1;
        const json = JSON.stringify(decoded);
        this.zset(reserved, true)!.set(json, reserveUntil);
        const notes = this.list(notify);
        notes?.shift();
        if (notes && notes.length === 0) this.data.delete(notify);
        return [job, json];
    }
    async queueRelease(delayed: string, reserved: string, job: string, availableAt: number) {
        this.zset(reserved)?.delete(job);
        this.zset(delayed, true)!.set(job, availableAt);
    }
    async queueMigrate(from: string, to: string, notify: string, now: number, limit: number) {
        const set = this.zset(from);
        if (!set) return [];
        const due = [...set.entries()]
            .filter(([, score]) => score <= now)
            .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
            .map(([member]) => member);
        const take = limit > 0 ? due.slice(0, limit) : due;
        for (const member of take) {
            set.delete(member);
            this.list(to, true)!.push(member);
            this.list(notify, true)!.push('1');
        }
        if (set.size === 0) this.data.delete(from);
        return take;
    }
    async queueClear(queue: string, delayed: string, reserved: string, notify: string) {
        const size = await this.queueSize(queue, delayed, reserved);
        await this.del([queue, delayed, reserved, notify]);
        return size;
    }
    async quit() {}
}
