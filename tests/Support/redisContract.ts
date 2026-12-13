/**
 * What the Redis cache, locks, sessions and queue must do, run twice: against the in-memory
 * fake (tests/Unit/Laravel/RedisFake.test.ts, every `npm test`) and against a real Redis
 * (tests/Redis/RealRedis.test.ts, `npm run test:redis`). Keys and stored values are checked
 * byte for byte against Laravel's layout:
 *
 *   cache:  <REDIS_PREFIX><cache prefix><key>  on the `cache` connection (REDIS_CACHE_DB)
 *   locks:  <REDIS_PREFIX><cache prefix><name> on the `default` connection
 *   queue:  <REDIS_PREFIX>queues:<name>[:delayed|:reserved|:notify] on the `default` connection
 */
import { describe, expect, it } from 'vitest';
import { baseDb } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';
import { freezeTime, time, travel } from '@/server/laravel/clock';
import { RateLimiterService } from '@/server/laravel/rateLimiter';
import { Redis } from '@/server/laravel/redis';
import { flushSessionHandlers, sessionHandler } from '@/server/http/sessionHandlers';
import { Job, Queue, Worker } from '@/server/queue';
import type { RedisJob, RedisQueue } from '@/server/queue/connections';
import { registerPhpClass } from '@/server/queue/serialize';
import { runCommand } from '@/server/console/kernel';

export interface RedisProbe {
    /** The raw value stored under a full key on a database (null when missing). */
    raw(db: number, key: string): Promise<string | null>;
    /** TTL in seconds of a full key (-1 no expiry, -2 missing). */
    ttl(db: number, key: string): Promise<number>;
    /** Members of a list, or of a sorted set by score. */
    list(db: number, key: string): Promise<string[]>;
    zset(db: number, key: string): Promise<[string, number][]>;
    /** Write a raw value (what PHP would have written). */
    write(db: number, key: string, value: string): Promise<void>;
}

const log: string[] = [];

class RedisPing extends Job {
    static override phpClass = 'Tests\\Jobs\\RedisPing';
    constructor(public label = 'ping') {
        super();
    }
    override handle(): void {
        log.push(`ping:${this.label}:${this.attempts()}`);
    }
}

class RedisBoom extends Job {
    static override phpClass = 'Tests\\Jobs\\RedisBoom';
    override tries: number | null = 2;
    override backoff: number | number[] | null = 5;
    override handle(): void {
        log.push(`boom:${this.attempts()}`);
        throw new Error('redis boom');
    }
}
registerPhpClass(RedisPing);
registerPhpClass(RedisBoom);

export const PREFIX = 'pfin-database-';
export const CACHE_PREFIX = 'pfin-cache-';

/** Point the app at Redis: cache, queue and sessions, with Laravel's config shape. */
export function useRedisConfig(connection: { host: string; port: number; password: string | null }): void {
    const conn = (database: number) => ({ url: null, host: connection.host, port: String(connection.port), username: null, password: connection.password, database: String(database), max_retries: 1, backoff_base: 50, backoff_cap: 200 });
    setConfig({
        'database.redis': { client: 'phpredis', options: { cluster: 'redis', prefix: PREFIX, persistent: false }, default: conn(0), cache: conn(1) },
        'cache.default': 'redis',
        'cache.prefix': CACHE_PREFIX,
        'cache.stores.redis': { driver: 'redis', connection: 'cache', lock_connection: 'default' },
        'queue.default': 'redis',
        'queue.connections.redis': { driver: 'redis', connection: 'default', queue: 'default', retry_after: 90, block_for: null, after_commit: false },
        'session.driver': 'redis',
        'session.connection': null,
        'session.store': null,
        'session.lifetime': 120,
    });
    Cache.forgetDriver('redis');
    flushSessionHandlers();
}

export function redisContract(probe: () => RedisProbe): void {
    describe('the cache store', () => {
        it('writes Laravel’s keys: the connection prefix, then the cache prefix, on the cache database', async () => {
            expect(await Cache.put('greeting', 'hello', 60)).toBe(true);
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}greeting`)).toBe('s:5:"hello";');
            const ttl = await probe().ttl(1, `${PREFIX}${CACHE_PREFIX}greeting`);
            expect(ttl).toBeGreaterThan(55);
            expect(ttl).toBeLessThanOrEqual(60);
            expect(await Cache.get('greeting')).toBe('hello');
            expect(await probe().raw(0, `${PREFIX}${CACHE_PREFIX}greeting`)).toBeNull();
        });

        it('stores numbers as digits, so increment works on them, and arrays serialized', async () => {
            await Cache.put('count', 5, 60);
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}count`)).toBe('5');
            expect(await Cache.get('count')).toBe(5);
            expect(await Cache.increment('count')).toBe(6);
            expect(await Cache.decrement('count', 2)).toBe(4);
            expect(await Cache.increment('fresh', 3)).toBe(3);
            await Cache.put('word', 'abc', 60);
            expect(await Cache.increment('word')).toBe(false);
            await Cache.forever('settings', { theme: 'dark', sizes: [1, 2] });
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}settings`)).toBe('a:2:{s:5:"theme";s:4:"dark";s:5:"sizes";a:2:{i:0;i:1;i:1;i:2;}}');
            expect(await probe().ttl(1, `${PREFIX}${CACHE_PREFIX}settings`)).toBe(-1);
            expect(await Cache.get('settings')).toEqual({ theme: 'dark', sizes: [1, 2] });
            await Cache.put('digits', '007', 60);
            expect(await Cache.get('digits')).toBe('007');
        });

        it('reads what Laravel wrote, and treats a PHP object as a miss', async () => {
            await probe().write(1, `${PREFIX}${CACHE_PREFIX}php-array`, 'a:1:{s:2:"id";i:42;}');
            await probe().write(1, `${PREFIX}${CACHE_PREFIX}php-number`, '12');
            await probe().write(1, `${PREFIX}${CACHE_PREFIX}php-float`, '1.5');
            await probe().write(1, `${PREFIX}${CACHE_PREFIX}php-object`, 'O:8:"stdClass":0:{}');
            expect(await Cache.get('php-array')).toEqual({ id: 42 });
            expect(await Cache.get('php-number')).toBe(12);
            expect(await Cache.get('php-float')).toBe(1.5);
            expect(await Cache.get('php-object', 'fallback')).toBe('fallback');
        });

        it('adds only when missing, and handles many keys at once', async () => {
            expect(await Cache.add('once', 'first', 60)).toBe(true);
            expect(await Cache.add('once', 'second', 60)).toBe(false);
            expect(await Cache.get('once')).toBe('first');
            await Cache.putMany({ a: 1, b: 'two' }, 60);
            expect(await Cache.many(['a', 'b', 'c'])).toEqual({ a: 1, b: 'two', c: null });
            expect(await Cache.remember('remembered', 60, () => 'computed')).toBe('computed');
            expect(await Cache.remember('remembered', 60, () => 'again')).toBe('computed');
        });

        it('touches, forgets and flushes only the cache database', async () => {
            await Cache.forever('kept', 1);
            expect(await Cache.touch('kept', 30)).toBe(true);
            const ttl = await probe().ttl(1, `${PREFIX}${CACHE_PREFIX}kept`);
            expect(ttl).toBeGreaterThan(25);
            expect(await Cache.forget('kept')).toBe(true);
            expect(await Cache.forget('kept')).toBe(false);
            await Cache.put('x', 1, 60);
            const lock = Cache.lock('survives-flush', 60);
            expect(await lock.get()).toBe(true);
            await Cache.flush();
            expect(await Cache.get('x')).toBeNull();
            expect(await lock.isLocked()).toBe(true);
            await lock.release();
        });
    });

    describe('locks', () => {
        it('live on the default connection under the cache prefix, and only the owner releases', async () => {
            const lock = Cache.lock('deploy:3', 30);
            expect(await lock.get()).toBe(true);
            expect(await probe().raw(0, `${PREFIX}${CACHE_PREFIX}deploy:3`)).toBe(lock.owner());
            expect(await probe().ttl(0, `${PREFIX}${CACHE_PREFIX}deploy:3`)).toBeGreaterThan(25);
            expect(await Cache.lock('deploy:3', 30).get()).toBe(false);
            expect(await Cache.restoreLock('deploy:3', 'someone-else').release()).toBe(false);
            expect(await Cache.restoreLock('deploy:3', lock.owner()).release()).toBe(true);
            expect(await probe().raw(0, `${PREFIX}${CACHE_PREFIX}deploy:3`)).toBeNull();
        });

        it('without seconds never expire; refresh and force release work', async () => {
            const lock = Cache.lock('forever-lock');
            expect(await lock.get()).toBe(true);
            expect(await probe().ttl(0, `${PREFIX}${CACHE_PREFIX}forever-lock`)).toBe(-1);
            expect(await lock.refresh(20)).toBe(true);
            expect(await probe().ttl(0, `${PREFIX}${CACHE_PREFIX}forever-lock`)).toBeGreaterThan(15);
            expect(await Cache.restoreLock('forever-lock', 'other').refresh(20)).toBe(false);
            await Cache.lock('forever-lock').forceRelease();
            expect(await lock.isLocked()).toBe(false);
        });

        it('a lock Laravel holds blocks the panel, and its owner token releases it here', async () => {
            await probe().write(0, `${PREFIX}${CACHE_PREFIX}php-held`, 'php-owner-token');
            expect(await Cache.lock('php-held', 10).get()).toBe(false);
            expect(await Cache.restoreLock('php-held', 'php-owner-token').release()).toBe(true);
            expect(await Cache.lock('php-held', 10).get(async () => 'ran')).toBe('ran');
        });

        it('block() waits for the holder', async () => {
            const held = Cache.lock('wait-for-me', 5);
            await held.get();
            setTimeout(() => void held.release(), 300);
            const started = Date.now();
            expect(await Cache.lock('wait-for-me', 5).betweenBlockedAttemptsSleepFor(50).block(3, () => 'got it')).toBe('got it');
            expect(Date.now() - started).toBeGreaterThanOrEqual(250);
        });

        it('carry the rate limiter (add then increment on the same key)', async () => {
            const limiter = new RateLimiterService(Cache.store());
            expect(await limiter.hit('login:1', 60)).toBe(1);
            expect(await limiter.hit('login:1', 60)).toBe(2);
            expect(await limiter.attempts('login:1')).toBe(2);
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}login:1`)).toBe('2');
        });
    });

    describe('sessions', () => {
        it('SESSION_DRIVER=redis keeps the payload under the cache prefix on the default connection', async () => {
            const handler = sessionHandler('redis');
            await handler.write('abc123', 'payload-1', { userId: null, ipAddress: null, userAgent: null });
            expect(await probe().raw(0, `${PREFIX}${CACHE_PREFIX}abc123`)).toBe('s:9:"payload-1";');
            const ttl = await probe().ttl(0, `${PREFIX}${CACHE_PREFIX}abc123`);
            expect(ttl).toBeGreaterThan(7000);
            expect(ttl).toBeLessThanOrEqual(7200);
            expect(await handler.read('abc123')).toBe('payload-1');
            expect(await handler.read('missing')).toBe('');
            await handler.destroy('abc123');
            expect(await handler.read('abc123')).toBe('');
        });

        it('SESSION_CONNECTION picks the Redis connection', async () => {
            setConfig({ 'session.connection': 'cache' });
            flushSessionHandlers();
            await sessionHandler('redis').write('on-cache-db', 'p', { userId: null, ipAddress: null, userAgent: null });
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}on-cache-db`)).toBe('s:1:"p";');
        });
    });

    describe('the queue', () => {
        const queue = () => Queue.connection('redis') as RedisQueue;

        it('pushes onto Laravel’s list with an id and attempts, and pops into the reserved set', async () => {
            await RedisPing.dispatch('one');
            const [raw] = await probe().list(0, `${PREFIX}queues:default`);
            const payload = JSON.parse(raw) as Record<string, unknown>;
            expect(payload.displayName).toBe('Tests\\Jobs\\RedisPing');
            expect(payload.attempts).toBe(0);
            expect(String(payload.id)).toMatch(/^[A-Za-z0-9]{32}$/);
            expect(await probe().list(0, `${PREFIX}queues:default:notify`)).toEqual(['1']);
            expect(await queue().size()).toBe(1);

            const job = (await queue().pop()) as RedisJob;
            expect(job.attempts()).toBe(1);
            expect(job.getJobId()).toBe(payload.id);
            const reserved = await probe().zset(0, `${PREFIX}queues:default:reserved`);
            expect(reserved).toHaveLength(1);
            expect(JSON.parse(reserved[0][0]).attempts).toBe(1);
            expect(reserved[0][1]).toBe(time() + 90);
            expect(await probe().list(0, `${PREFIX}queues:default:notify`)).toEqual([]);
            await job.delete();
            expect(await queue().size()).toBe(0);
        });

        it('delays, releases and hands back expired reservations', async () => {
            await queue().later(30, new RedisPing('later'));
            expect(await queue().pop()).toBeNull();
            expect(await probe().zset(0, `${PREFIX}queues:default:delayed`)).toHaveLength(1);
            travel(31_000);
            const job = (await queue().pop()) as RedisJob;
            expect(job).not.toBeNull();
            await job.release(10);
            expect(await queue().pop()).toBeNull();
            travel(11_000);
            const again = (await queue().pop()) as RedisJob;
            expect(again.attempts()).toBe(2);
            // never deleted: reserved for retry_after (90 s), then handed out again
            travel(91_000);
            const third = (await queue().pop()) as RedisJob;
            expect(third.attempts()).toBe(3);
            await third.delete();
            expect(await queue().size()).toBe(0);
        });

        it('the worker runs jobs and records the ones that fail for good', async () => {
            log.length = 0;
            await RedisPing.dispatch('worked');
            await RedisBoom.dispatch();
            const worker = new Worker();
            expect(await worker.runNextJob('redis', 'default', { maxTries: 3 })).toBe(true);
            expect(await worker.runNextJob('redis', 'default', { maxTries: 3 })).toBe(true);
            expect(log).toEqual(['ping:worked:1', 'boom:1']);
            travel(6_000);
            expect(await worker.runNextJob('redis', 'default', { maxTries: 3 })).toBe(true);
            expect(log).toEqual(['ping:worked:1', 'boom:1', 'boom:2']);
            const failed = (await baseDb().selectFrom('failed_jobs').selectAll().execute()) as { connection: string; queue: string }[];
            expect(failed.map((f) => [f.connection, f.queue])).toEqual([['redis', 'default']]);
            expect(await queue().size()).toBe(0);
        });

        it('a job Laravel queued fails into failed_jobs instead of stopping the worker', async () => {
            const php = JSON.stringify({ uuid: 'u-1', displayName: 'App\\Jobs\\SendNtfy', job: 'Illuminate\\Queue\\CallQueuedHandler@call', maxTries: 1, data: { commandName: 'App\\Jobs\\SendNtfy', command: 'O:16:"App\\Jobs\\SendNtfy":0:{}' }, id: 'php-job', attempts: 0 });
            await queue().pushRaw(php);
            expect(await new Worker().runNextJob('redis', 'default', { maxTries: 1 })).toBe(true);
            expect(await baseDb().selectFrom('failed_jobs').selectAll().execute()).toHaveLength(1);
            expect(await queue().size()).toBe(0);
        });

        it('clears a queue', async () => {
            await RedisPing.dispatch('a');
            await queue().later(60, new RedisPing('b'));
            expect(await queue().clear()).toBe(2);
            expect(await queue().size()).toBe(0);
        });

        it('queue:restart stops a running worker', async () => {
            const worker = new Worker();
            let restarted = false;
            const running = worker.daemon('redis', 'default', { sleep: 0.05 }, () => restarted);
            await new Promise((r) => setTimeout(r, 120));
            freezeTime();
            const result = await runCommand('queue:restart', []);
            expect(result.exitCode).toBe(0);
            expect(result.output).toContain('Broadcasting queue restart signal.');
            const exit = await Promise.race([running, new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
            restarted = true;
            expect(exit).toBe('restart');
            expect(await probe().raw(1, `${PREFIX}${CACHE_PREFIX}illuminate:queue:restart`)).toBe(String(time()));
        });
    });

    it('fails fast with a clear error for an unknown connection or client', async () => {
        expect(() => Redis.connection('nope')).toThrow('Redis connection [nope] not configured.');
        setConfig({ 'database.redis.client': 'relay' });
        expect(() => Redis.connection('other')).toThrow('Redis client [relay] is not supported');
    });
}
