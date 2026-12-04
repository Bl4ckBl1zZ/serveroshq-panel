/**
 * The Redis cache, locks, sessions and queue on the in-memory fake (tests/Support/redisContract.ts
 * holds the cases; tests/Redis/RealRedis.test.ts runs the same ones against a real Redis).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeRedisManager, Redis, ioRedisOptions, redisConnectionConfig } from '@/server/laravel/redis';
import { setConfig } from '@/server/laravel/config';
import { redisContract, useRedisConfig, type RedisProbe } from '@tests/Support/redisContract';

let fake: FakeRedisManager;

const probe = (): RedisProbe => ({
    async raw(db, key) {
        const e = fake.servers.get(db)?.data.get(key);
        return e?.kind === 'string' && (fake.servers.get(db)!.ttl(key) !== -2) ? e.value : null;
    },
    async ttl(db, key) {
        return fake.servers.get(db)?.ttl(key) ?? -2;
    },
    async list(db, key) {
        const e = fake.servers.get(db)?.data.get(key);
        return e?.kind === 'list' ? [...e.value] : [];
    },
    async zset(db, key) {
        const e = fake.servers.get(db)?.data.get(key);
        return e?.kind === 'zset' ? [...e.value.entries()].sort((a, b) => a[1] - b[1]) : [];
    },
    async write(db, key, value) {
        fake.connection(db === 0 ? 'default' : 'cache');
        fake.servers.get(db)!.data.set(key, { kind: 'string', value });
    },
});

beforeEach(() => {
    useRedisConfig({ host: '127.0.0.1', port: 6379, password: null });
    fake = Redis.fake();
    fake.connection('default');
    fake.connection('cache');
});

redisContract(probe);

describe('configuration', () => {
    it('reads Laravel’s settings: REDIS_URL over the host keys, options.prefix on every connection', () => {
        setConfig({
            'database.redis': {
                client: 'phpredis',
                options: { prefix: 'serveros-database-' },
                default: { url: 'rediss://user:p%40ss@redis.internal:6390/4', host: '127.0.0.1', port: '6379', password: null, database: '0', max_retries: 5, backoff_base: 10, backoff_cap: 500 },
                cache: { url: null, host: 'redis', port: '6379', password: 'secret', database: '1' },
            },
        });
        expect(redisConnectionConfig('default')).toMatchObject({ host: 'redis.internal', port: 6390, username: 'user', password: 'p@ss', database: 4, prefix: 'serveros-database-', tls: true, maxRetries: 5 });
        expect(redisConnectionConfig('cache')).toMatchObject({ host: 'redis', port: 6379, password: 'secret', database: 1, prefix: 'serveros-database-', tls: false, maxRetries: 3 });
        const options = ioRedisOptions(redisConnectionConfig('default'));
        expect(options).toMatchObject({ maxRetriesPerRequest: 5, db: 4, lazyConnect: true });
        for (let i = 0; i < 20; i++) {
            const delay = (options.retryStrategy as (n: number) => number)(i);
            expect(delay).toBeGreaterThanOrEqual(10);
            expect(delay).toBeLessThanOrEqual(500);
        }
    });

    it('the shipped config: REDIS_* env as config/database.php reads it, and the prefix from APP_NAME', async () => {
        const { default: databaseConfig } = await import('@/server/config/database');
        const old = { ...process.env };
        try {
            Object.assign(process.env, { REDIS_HOST: 'redis', REDIS_PORT: '6379', REDIS_PASSWORD: 'pw', REDIS_CLIENT: 'phpredis', APP_NAME: 'ServerOS' });
            delete process.env.REDIS_URL;
            delete process.env.REDIS_PREFIX;
            delete process.env.REDIS_CACHE_DB;
            const redis = (databaseConfig() as { redis: Record<string, Record<string, unknown>> }).redis;
            expect(redis.client).toBe('phpredis');
            expect(redis.options.prefix).toBe('serveros-database-');
            expect(redis.default).toMatchObject({ host: 'redis', port: '6379', password: 'pw', database: '0' });
            expect(redis.cache).toMatchObject({ database: '1' });
        } finally {
            process.env = old;
        }
    });
});
