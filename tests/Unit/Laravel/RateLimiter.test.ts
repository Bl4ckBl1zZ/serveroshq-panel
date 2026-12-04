/**
 * RateLimiter on the Cache, with Laravel's key cleaning (fixture from the oracle) and
 * time travel; Limit definitions and named limiters.
 */
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSqliteDbFromHandle, db, setDb } from '@/server/db';
import { app } from '@/server/laravel/container';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { travel, travelBack, travelTo } from '@/server/laravel/clock';
import { Cache } from '@/server/laravel/cache';
import { Limit, RateLimiter, RateLimiterService, Unlimited, cleanRateLimiterKey, namedLimiterKey } from '@/server/laravel/rateLimiter';
import fixture from '../../fixtures/laravel/rate_limiter.json';

beforeEach(() => {
    resetConfig();
    app.forgetInstance('cache');
    app.forgetInstance('rate_limiter');
    setConfig({ 'cache.default': 'array' });
    travelTo('2026-12-03 10:00:00');
});
afterEach(() => {
    travelBack();
    resetConfig();
});

describe('cleanRateLimiterKey matches Laravel', () => {
    for (const c of fixture.clean) {
        it(JSON.stringify(c.key), () => {
            expect(cleanRateLimiterKey(c.key)).toBe(c.clean);
            expect(cleanRateLimiterKey(cleanRateLimiterKey(c.key))).toBe(c.twice);
        });
    }

    it('names a limiter key md5(name . key) like ThrottleRequests', () => {
        const e = fixture.named_key_example;
        expect(namedLimiterKey(e.limiter, e.by)).toBe(e.key);
    });
});

describe('counting', () => {
    it('limits after max attempts until the decay passes', async () => {
        const key = 'login|jane@example.com';
        for (let i = 1; i <= 5; i++) {
            expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(false);
            expect(await RateLimiter.hit(key, 60)).toBe(i);
        }
        expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(true);
        expect(await RateLimiter.attempts(key)).toBe(5);
        expect(await RateLimiter.remaining(key, 5)).toBe(0);
        expect(await RateLimiter.availableIn(key)).toBe(60);
        travel(45_000);
        expect(await RateLimiter.availableIn(key)).toBe(15);
        travel(15_000);
        expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(false);
        expect(await RateLimiter.attempts(key)).toBe(0);
        expect(await RateLimiter.availableIn(key)).toBe(0);
    });

    it('keeps the first window: hits do not extend the timer', async () => {
        await RateLimiter.hit('k', 60);
        travel(30_000);
        await RateLimiter.hit('k', 60);
        expect(await RateLimiter.availableIn('k')).toBe(30);
        travel(30_000);
        expect(await RateLimiter.attempts('k')).toBe(0);
        expect(await RateLimiter.hit('k', 60)).toBe(1);
    });

    it('counts remaining and retries left', async () => {
        await RateLimiter.hit('r');
        await RateLimiter.hit('r');
        expect(await RateLimiter.remaining('r', 5)).toBe(3);
        expect(await RateLimiter.retriesLeft('r', 5)).toBe(3);
    });

    it('increments by an amount and decrements', async () => {
        expect(await RateLimiter.increment('i', 60, 5)).toBe(5);
        expect(await RateLimiter.decrement('i', 60, 2)).toBe(3);
    });

    it('resets and clears', async () => {
        await RateLimiter.hit('c');
        await RateLimiter.resetAttempts('c');
        expect(await RateLimiter.attempts('c')).toBe(0);
        expect(await RateLimiter.availableIn('c')).toBe(60);
        await RateLimiter.clear('c');
        expect(await RateLimiter.availableIn('c')).toBe(0);
        expect(await Cache.has('c:timer')).toBe(false);
    });

    it('attempt() runs the callback while under the limit', async () => {
        expect(await RateLimiter.attempt('a', 2, () => 'sent')).toBe('sent');
        expect(await RateLimiter.attempt('a', 2, () => undefined)).toBe(true);
        expect(await RateLimiter.attempt('a', 2, () => 'blocked')).toBe(false);
    });

    it('stores counters under the cleaned key, with a :timer entry', async () => {
        await RateLimiter.hit("o'neil", 60);
        expect(await Cache.get('o&#039;neil')).toBe(1);
        expect(await Cache.get('o&#039;neil:timer')).toBe(Math.floor(Date.parse('2026-12-03T10:00:00Z') / 1000) + 60);
    });

    it('works on a given store (new RateLimiter(Cache::store()))', async () => {
        const limiter = new RateLimiterService(Cache.store('array'));
        await limiter.hit('x');
        expect(await limiter.attempts('x')).toBe(1);
    });
});

describe('limits and named limiters', () => {
    it('builds limits like Illuminate\\Cache\\RateLimiting\\Limit', () => {
        expect(Limit.perMinute(5).by('k')).toMatchObject({ key: 'k', maxAttempts: 5, decaySeconds: 60 });
        expect(Limit.perMinutes(5, 10)).toMatchObject({ maxAttempts: 10, decaySeconds: 300 });
        expect(Limit.perHour(3)).toMatchObject({ maxAttempts: 3, decaySeconds: 3600 });
        expect(Limit.perDay(60)).toMatchObject({ maxAttempts: 60, decaySeconds: 86400 });
        expect(Limit.perSecond(2)).toMatchObject({ maxAttempts: 2, decaySeconds: 1 });
        expect(Limit.none()).toBeInstanceOf(Unlimited);
        expect(Limit.perMinute(5).fallbackKey()).toBe('attempts:5:decay:60');
        expect(Limit.perMinute(5).by('k').fallbackKey()).toBe('k:attempts:5:decay:60');
    });

    it('registers a limiter and gives duplicate keys their fallback key', async () => {
        RateLimiter.for('test-login', (email: string) => [Limit.perMinute(5).by(email), Limit.perMinutes(5, 10).by(email)]);
        const limiter = RateLimiter.limiter('test-login')!;
        const limits = (await limiter('jane')) as Limit[];
        expect(limits.map((l) => l.key)).toEqual(['jane:attempts:5:decay:60', 'jane:attempts:10:decay:300']);
        expect(RateLimiter.limiter('nope')).toBeUndefined();
    });

    it('keeps limiters across a container flush', () => {
        RateLimiter.for('test-kept', () => Limit.none());
        app.forgetInstances();
        expect(RateLimiter.limiter('test-kept')).toBeDefined();
    });
});

describe('on the database store', () => {
    const PREFIX = 'serveros-cache-';

    beforeEach(() => {
        const handle = new BetterSqlite3(':memory:');
        handle.exec(`
            CREATE TABLE IF NOT EXISTS "cache" ("key" varchar not null, "value" text not null, "expiration" integer not null, primary key ("key"));
            CREATE TABLE IF NOT EXISTS "cache_locks" ("key" varchar not null, "owner" varchar not null, "expiration" integer not null, primary key ("key"));
        `);
        setDb(createSqliteDbFromHandle(handle), 'sqlite');
        setConfig({ 'cache.default': 'database', 'cache.prefix': PREFIX });
    });

    const rows = () => db().selectFrom('cache').selectAll().orderBy('key').execute();

    it('limits after max attempts until the decay passes, with Laravel-shaped rows', async () => {
        const key = "login|o'neil@example.com|127.0.0.1";
        for (let i = 1; i <= 5; i++) {
            expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(false);
            expect(await RateLimiter.hit(key, 60)).toBe(i);
        }
        expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(true);
        const now = Math.floor(Date.parse('2026-12-03T10:00:00Z') / 1000);
        const clean = 'login|o&#039;neil@example.com|127.0.0.1';
        expect(await rows()).toEqual([
            { key: PREFIX + clean, value: 'i:5;', expiration: now + 60 },
            { key: PREFIX + clean + ':timer', value: `i:${now + 60};`, expiration: now + 60 },
        ]);
        expect(await RateLimiter.availableIn(key)).toBe(60);
        travel(60_000);
        expect(await RateLimiter.tooManyAttempts(key, 5)).toBe(false);
        expect(await RateLimiter.hit(key, 60)).toBe(1);
    });

    it('keeps the first window: hits do not extend the timer', async () => {
        await RateLimiter.hit('k', 60);
        travel(30_000);
        expect(await RateLimiter.hit('k', 60)).toBe(2);
        expect(await RateLimiter.availableIn('k')).toBe(30);
        travel(30_000);
        expect(await RateLimiter.attempts('k')).toBe(0);
        expect(await RateLimiter.hit('k', 60)).toBe(1);
        expect(await RateLimiter.remaining('k', 3)).toBe(2);
    });

    it('clears both entries', async () => {
        await RateLimiter.hit('c');
        await RateLimiter.clear('c');
        expect(await rows()).toEqual([]);
    });
});
