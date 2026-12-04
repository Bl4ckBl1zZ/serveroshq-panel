/**
 * The Redis cache, locks, sessions and queue against a real Redis (the same cases as the fake in
 * tests/Unit/Laravel/RedisFake.test.ts). Needs REDIS_TEST_URL, e.g. a throwaway container with a
 * password, as the self-hosted compose file runs it:
 *
 *   docker run -d --name pfin-redis -p 127.0.0.1:55401:6379 redis:7-alpine --requirepass pfin-secret
 *   REDIS_TEST_URL=redis://:pfin-secret@127.0.0.1:55401 npm run test:redis
 *
 * `npm test` leaves this folder out (vitest.config.ts); `npm run test:redis` runs it and fails
 * when REDIS_TEST_URL is missing.
 */
import IORedis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';
import { disconnectRedis, Redis } from '@/server/laravel/redis';
import { redisContract, useRedisConfig, type RedisProbe } from '@tests/Support/redisContract';

const url = process.env.REDIS_TEST_URL;
if (!url) throw new Error('REDIS_TEST_URL is not set: start a throwaway Redis and point it there (see this file’s header).');
const parsed = new URL(url);
const connection = { host: parsed.hostname, port: Number(parsed.port || 6379), password: decodeURIComponent(parsed.password) || null };

const raw = [0, 1].map((db) => new IORedis({ host: connection.host, port: connection.port, password: connection.password ?? undefined, db, lazyConnect: true }));

const probe = (): RedisProbe => ({
    async raw(db, key) {
        const type = await raw[db].type(key);
        return type === 'string' ? raw[db].get(key) : null;
    },
    ttl: (db, key) => raw[db].ttl(key),
    list: (db, key) => raw[db].lrange(key, 0, -1),
    async zset(db, key) {
        const flat = await raw[db].zrange(key, 0, -1, 'WITHSCORES');
        const out: [string, number][] = [];
        for (let i = 0; i < flat.length; i += 2) out.push([flat[i], Number(flat[i + 1])]);
        return out;
    },
    async write(db, key, value) {
        await raw[db].set(key, value);
    },
});

beforeAll(async () => {
    await Promise.all(raw.map((r) => r.connect()));
});

beforeEach(async () => {
    await Promise.all(raw.map((r) => r.flushdb()));
    useRedisConfig(connection);
});

afterAll(async () => {
    await Promise.all(raw.map((r) => r.quit()));
    await disconnectRedis();
});

redisContract(probe);

describe('a real server', () => {
    it('runs Laravel’s scripts with the prefix on their keys', async () => {
        expect(await Cache.add('scripted', 'v', 30)).toBe(true);
        expect(await raw[1].exists('pfin-database-pfin-cache-scripted')).toBe(1);
        expect(await raw[1].exists('pfin-cache-scripted')).toBe(0);
    });

    it('a wrong password fails the command instead of hanging', async () => {
        setConfig({ 'database.redis.default.password': 'wrong', 'database.redis.default.host': connection.host });
        const started = Date.now();
        await expect(Redis.connection('default').get('x')).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(10_000);
    });

    it('a server that is down fails within the retries', async () => {
        setConfig({ 'database.redis.default.port': '55499' });
        const started = Date.now();
        await expect(Redis.connection('default').get('x')).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(15_000);
    });
});
