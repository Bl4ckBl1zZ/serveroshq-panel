/**
 * Cache facade: Repository rules on the array store, the database store on an in-memory
 * SQLite (rows Laravel can read and rows Laravel wrote), locks, and Cache.memo().
 */
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSqliteDbFromHandle, db, setDb } from '@/server/db';
import { app } from '@/server/laravel/container';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { time, travel, travelBack, travelTo } from '@/server/laravel/clock';
import { Cache, LockTimeoutException, RedisStore } from '@/server/laravel/cache';
import { runScoped } from '@/server/context';

const PREFIX = 'serveros-cache-';

/** The same DDL as port/manifest/schema.sql (the migrations are built elsewhere). */
function freshDatabase() {
    const handle = new BetterSqlite3(':memory:');
    handle.exec(`
        CREATE TABLE IF NOT EXISTS "cache" ("key" varchar not null, "value" text not null, "expiration" integer not null, primary key ("key"));
        CREATE INDEX "cache_expiration_index" on "cache" ("expiration");
        CREATE TABLE IF NOT EXISTS "cache_locks" ("key" varchar not null, "owner" varchar not null, "expiration" integer not null, primary key ("key"));
        CREATE INDEX "cache_locks_expiration_index" on "cache_locks" ("expiration");
    `);
    setDb(createSqliteDbFromHandle(handle), 'sqlite');
}

beforeEach(() => {
    resetConfig();
    app.forgetInstance('cache');
    setConfig({ 'cache.default': 'array', 'cache.prefix': PREFIX, 'cache.stores.database.lock_lottery': [0, 100] });
    travelTo('2026-12-03 10:00:00');
});
afterEach(() => {
    travelBack();
    resetConfig();
});

describe('Repository on the array store', () => {
    it('puts, gets and forgets', async () => {
        expect(await Cache.get('missing')).toBeNull();
        expect(await Cache.get('missing', 'default')).toBe('default');
        expect(await Cache.get('missing', () => 'lazy')).toBe('lazy');
        expect(await Cache.put('name', 'web', 60)).toBe(true);
        expect(await Cache.get('name')).toBe('web');
        expect(await Cache.has('name')).toBe(true);
        expect(await Cache.missing('name')).toBe(false);
        expect(await Cache.forget('name')).toBe(true);
        expect(await Cache.has('name')).toBe(false);
    });

    it('expires after the TTL', async () => {
        await Cache.put('k', 1, 60);
        travel(59_000);
        expect(await Cache.get('k')).toBe(1);
        travel(1_000);
        expect(await Cache.get('k')).toBeNull();
    });

    it('takes a Date as TTL, forgets on TTL <= 0 and keeps forever on null', async () => {
        await Cache.put('date', 'x', new Date(Date.parse('2026-12-03T10:00:30Z')));
        travel(29_000);
        expect(await Cache.get('date')).toBe('x');
        travel(1_000);
        expect(await Cache.get('date')).toBeNull();
        await Cache.put('gone', 'x', 60);
        await Cache.put('gone', 'y', 0);
        expect(await Cache.has('gone')).toBe(false);
        await Cache.put('forever', 'x');
        travel(10 * 365 * 86400_000);
        expect(await Cache.get('forever')).toBe('x');
    });

    it('adds only when missing', async () => {
        expect(await Cache.add('a', 1, 60)).toBe(true);
        expect(await Cache.add('a', 2, 60)).toBe(false);
        expect(await Cache.get('a')).toBe(1);
        expect(await Cache.add('b', 1, 0)).toBe(false);
        expect(await Cache.add('c', 1)).toBe(true);
    });

    it('remembers', async () => {
        let calls = 0;
        const fn = async () => ++calls;
        expect(await Cache.remember('r', 60, fn)).toBe(1);
        expect(await Cache.remember('r', 60, fn)).toBe(1);
        travel(61_000);
        expect(await Cache.remember('r', 60, fn)).toBe(2);
        expect(await Cache.rememberForever('rf', fn)).toBe(3);
        expect(await Cache.rememberForever('rf', fn)).toBe(3);
        expect(await Cache.remember('ttl-from-value', (v: number) => v, async () => 5)).toBe(5);
        travel(5_000);
        expect(await Cache.has('ttl-from-value')).toBe(false);
    });

    it('does not remember null', async () => {
        let calls = 0;
        await Cache.remember('n', 60, () => {
            calls++;
            return null;
        });
        await Cache.remember('n', 60, () => {
            calls++;
            return null;
        });
        expect(calls).toBe(2);
    });

    it('pulls, increments and decrements', async () => {
        await Cache.put('p', 'v', 60);
        expect(await Cache.pull('p')).toBe('v');
        expect(await Cache.has('p')).toBe(false);
        expect(await Cache.increment('counter')).toBe(1);
        expect(await Cache.increment('counter', 5)).toBe(6);
        expect(await Cache.decrement('counter', 2)).toBe(4);
    });

    it('reads and writes many', async () => {
        await Cache.putMany({ a: 1, b: 2 }, 60);
        expect(await Cache.many(['a', 'b', 'c'])).toEqual({ a: 1, b: 2, c: null });
        expect(await Cache.many({ a: 'x', c: 'fallback' })).toEqual({ a: 1, c: 'fallback' });
    });

    it('copies values like PHP arrays', async () => {
        const value = { list: [1, 2] };
        await Cache.put('obj', value, 60);
        value.list.push(3);
        const read = await Cache.get<{ list: number[] }>('obj');
        expect(read.list).toEqual([1, 2]);
        read.list.push(9);
        expect((await Cache.get<{ list: number[] }>('obj')).list).toEqual([1, 2]);
    });

    it('accepts only what the database store can hold, like it', async () => {
        await expect(Cache.put('d', new Date(), 60)).rejects.toThrow(/DateTime objects are not supported/);
        await expect(Cache.put('m', new Map([['a', 1]]), 60)).rejects.toThrow(/Map instances are not supported/);
        await Cache.put('u', { a: undefined, b: {} }, 60);
        expect(await Cache.get('u')).toEqual({ a: null, b: [] });
    });

    it('typed getters check the type like Laravel', async () => {
        await Cache.put('s', 'text', 60);
        await Cache.put('i', '42', 60);
        expect(await Cache.string('s')).toBe('text');
        expect(await Cache.integer('i')).toBe(42);
        await expect(Cache.integer('s')).rejects.toThrow('Cache value for key [s] must be an integer, string given.');
        await expect(Cache.boolean('missing')).rejects.toThrow('Cache value for key [missing] must be a boolean, NULL given.');
    });

    it('flushes', async () => {
        await Cache.put('x', 1, 60);
        await Cache.flush();
        expect(await Cache.has('x')).toBe(false);
    });

    it('resolves named stores and refuses unsupported drivers', async () => {
        await Cache.store('array').put('x', 1, 60);
        expect(await Cache.store('array').get('x')).toBe(1);
        // redis is ported now (RedisStore; tests/Unit/Laravel/RedisFake.test.ts); memcached still is not.
        expect(Cache.store('redis').getStore()).toBeInstanceOf(RedisStore);
        expect(() => Cache.store('memcached')).toThrow(/Cache driver \[memcached\] is not supported/);
        expect(() => Cache.store('nope')).toThrow('Cache store [nope] is not defined.');
    });
});

describe('locks on the array store', () => {
    it('one owner at a time, released by its owner', async () => {
        const a = Cache.lock('job', 10);
        const b = Cache.lock('job', 10);
        expect(await a.get()).toBe(true);
        expect(await b.get()).toBe(false);
        expect(await b.release()).toBe(false);
        expect(await Cache.restoreLock('job', a.owner()).release()).toBe(true);
        expect(await b.get()).toBe(true);
        await Cache.lock('job').forceRelease();
        expect(await a.get()).toBe(true);
    });

    it('expires after its seconds', async () => {
        expect(await Cache.lock('exp', 5).get()).toBe(true);
        travel(4_000);
        expect(await Cache.lock('exp', 5).get()).toBe(false);
        travel(1_000);
        expect(await Cache.lock('exp', 5).get()).toBe(true);
    });

    it('runs a callback and releases', async () => {
        expect(await Cache.lock('cb', 10).get(async () => 'done')).toBe('done');
        expect(await Cache.lock('cb', 10).get()).toBe(true);
        expect(await Cache.lock('cb', 10).get(async () => 'not run')).toBe(false);
    });

    it('blocks until free or times out on the real clock', async () => {
        const holder = Cache.lock('blk', 30);
        await holder.get();
        const waiter = Cache.lock('blk', 30).betweenBlockedAttemptsSleepFor(5);
        await expect(waiter.block(0.05)).rejects.toBeInstanceOf(LockTimeoutException);
        setTimeout(() => void holder.release(), 20);
        expect(await Cache.lock('blk', 30).betweenBlockedAttemptsSleepFor(5).block(2, async () => 'ran')).toBe('ran');
    });
});

describe('Cache.memo()', () => {
    it('remembers reads for the scope and forgets on writes through it', async () => {
        await runScoped(async () => {
            await Cache.put('m', 'one', 60);
            expect(await Cache.memo().get('m')).toBe('one');
            await Cache.put('m', 'two', 60);
            expect(await Cache.memo().get('m')).toBe('one');
            await Cache.memo().forget('m');
            expect(await Cache.memo().get('m')).toBeNull();
            expect(await Cache.memo().rememberForever('m', () => 'three')).toBe('three');
            expect(await Cache.get('m')).toBe('three');
        });
        await runScoped(async () => {
            await Cache.put('m', 'four', 60);
            expect(await Cache.memo().get('m')).toBe('four');
        });
    });
});

describe('the database store', () => {
    beforeEach(() => {
        freshDatabase();
        setConfig({ 'cache.default': 'database' });
    });

    const row = (key: string) => db().selectFrom('cache').selectAll().where('key', '=', key).executeTakeFirst();

    it('writes rows Laravel reads: prefixed key, PHP serialize, unix expiration', async () => {
        await Cache.put('settings', { name: 'web', ports: [80, 443], tls: true }, 60);
        expect(await row(PREFIX + 'settings')).toEqual({
            key: PREFIX + 'settings',
            value: 'a:3:{s:4:"name";s:3:"web";s:5:"ports";a:2:{i:0;i:80;i:1;i:443;}s:3:"tls";b:1;}',
            expiration: time() + 60,
        });
        await Cache.forever('beat', 1764756000);
        expect(await row(PREFIX + 'beat')).toMatchObject({ value: 'i:1764756000;', expiration: time() + 315360000 });
        expect(await Cache.get('settings')).toEqual({ name: 'web', ports: [80, 443], tls: true });
    });

    it('reads rows Laravel wrote, and treats PHP objects as a miss', async () => {
        await db()
            .insertInto('cache')
            .values([
                { key: PREFIX + 'php', value: 'a:2:{s:1:"a";i:1;s:1:"b";a:1:{i:0;s:4:"Grü";}}', expiration: time() + 60 },
                { key: PREFIX + 'obj', value: 'O:8:"stdClass":0:{}', expiration: time() + 60 },
                { key: PREFIX + 'nul', value: Buffer.from('s:3:"a\0b";').toString('base64'), expiration: time() + 60 },
            ])
            .execute();
        expect(await Cache.get('php')).toEqual({ a: 1, b: ['Grü'] });
        expect(await Cache.get('obj')).toBeNull();
        expect(await Cache.get('nul')).toBe('a\0b');
    });

    it('base64s values holding a NUL byte, as Laravel does on SQLite', async () => {
        await Cache.put('bin', 'x\0y', 60);
        expect((await row(PREFIX + 'bin'))!.value).toBe(Buffer.from('s:3:"x\0y";').toString('base64'));
        expect(await Cache.get('bin')).toBe('x\0y');
    });

    it('deletes expired rows when read', async () => {
        await Cache.put('old', 1, 10);
        travel(10_000);
        expect(await Cache.get('old')).toBeNull();
        expect(await row(PREFIX + 'old')).toBeUndefined();
    });

    it('overwrites with put and respects add', async () => {
        await Cache.put('k', 1, 60);
        await Cache.put('k', 2, 60);
        expect(await Cache.get('k')).toBe(2);
        expect(await Cache.add('k', 3, 60)).toBe(false);
        travel(60_000);
        expect(await Cache.add('k', 4, 60)).toBe(true);
        expect(await Cache.get('k')).toBe(4);
    });

    it('increments existing numbers only', async () => {
        expect(await Cache.increment('n')).toBe(false);
        await Cache.put('n', 5, 60);
        expect(await Cache.increment('n')).toBe(6);
        expect(await Cache.decrement('n', 3)).toBe(3);
        expect((await row(PREFIX + 'n'))!.value).toBe('i:3;');
        await Cache.put('s', 'text', 60);
        expect(await Cache.increment('s')).toBe(false);
    });

    it('forgets, flushes and reads many', async () => {
        await Cache.putMany({ a: 1, b: 'two' }, 60);
        expect(await Cache.many(['a', 'b', 'c'])).toEqual({ a: 1, b: 'two', c: null });
        await Cache.forget('a');
        expect(await Cache.has('a')).toBe(false);
        await Cache.flush();
        expect(await Cache.has('b')).toBe(false);
    });

    it('touches a live key', async () => {
        await Cache.put('t', 1, 10);
        expect(await Cache.touch('t', 100)).toBe(true);
        travel(50_000);
        expect(await Cache.get('t')).toBe(1);
    });

    describe('locks in cache_locks', () => {
        const lockRow = (key: string) => db().selectFrom('cache_locks').selectAll().where('key', '=', key).executeTakeFirst();

        it('inserts a row per lock, prefixed, with its owner and expiry', async () => {
            const lock = Cache.lock('deploy', 30);
            expect(await lock.get()).toBe(true);
            expect(await lockRow(PREFIX + 'deploy')).toEqual({ key: PREFIX + 'deploy', owner: lock.owner(), expiration: time() + 30 });
            expect(await Cache.lock('deploy', 30).get()).toBe(false);
            expect(await lock.isOwnedByCurrentProcess()).toBe(true);
        });

        it('takes over an expired lock', async () => {
            await Cache.lock('stale', 5).get();
            travel(5_000);
            const next = Cache.lock('stale', 5);
            expect(await next.get()).toBe(true);
            expect((await lockRow(PREFIX + 'stale'))!.owner).toBe(next.owner());
        });

        it('a lock without seconds lasts a day (lock_timeout)', async () => {
            await Cache.lock('day').get();
            expect((await lockRow(PREFIX + 'day'))!.expiration).toBe(time() + 86400);
        });

        it('releases only for its owner; forceRelease always', async () => {
            const lock = Cache.lock('rel', 30);
            await lock.get();
            expect(await Cache.lock('rel', 30).release()).toBe(false);
            expect(await Cache.restoreLock('rel', lock.owner()).release()).toBe(true);
            expect(await lockRow(PREFIX + 'rel')).toBeUndefined();
            await Cache.lock('rel', 30).get();
            await Cache.lock('rel').forceRelease();
            expect(await lockRow(PREFIX + 'rel')).toBeUndefined();
        });

        it('refreshes its expiry while owned', async () => {
            const lock = Cache.lock('ref', 10);
            await lock.get();
            travel(5_000);
            expect(await lock.refresh(60)).toBe(true);
            expect((await lockRow(PREFIX + 'ref'))!.expiration).toBe(time() + 60);
        });

        it('blocks with a callback and releases after', async () => {
            expect(await Cache.lock('b', 10).block(1, async () => 'ok')).toBe('ok');
            expect(await lockRow(PREFIX + 'b')).toBeUndefined();
        });
    });
});
