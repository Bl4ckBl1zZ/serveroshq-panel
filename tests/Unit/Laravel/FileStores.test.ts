/**
 * Stores on files: the cache's `file` (and `storage`) store in Laravel's layout, the `failover`
 * cache store, and the `file` session driver.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { CacheManager } from '@/server/laravel/cache';
import { travel, time } from '@/server/laravel/clock';
import { flushSessionHandlers, sessionHandler } from '@/server/http/sessionHandlers';

let dir = '';
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stores-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    flushSessionHandlers();
});

describe('the file cache store', () => {
    it("writes Laravel's file layout: sha1 directories, a 10-digit expiry and the serialized value", async () => {
        setConfig({ 'cache.stores.file': { driver: 'file', path: dir } });
        const cache = new CacheManager().store('file');
        await cache.put('machines:7', 'web-01', 60);
        const hash = createHash('sha1').update('machines:7').digest('hex');
        const file = path.join(dir, hash.slice(0, 2), hash.slice(2, 4), hash);
        expect(fs.readFileSync(file, 'utf8')).toBe(`${time() + 60}s:6:"web-01";`);
        expect(await cache.get('machines:7')).toBe('web-01');
        await cache.forever('forever', [1, 2]);
        expect(fs.readFileSync(path.join(dir, ...((h) => [h.slice(0, 2), h.slice(2, 4), h])(createHash('sha1').update('forever').digest('hex'))), 'utf8')).toBe(
            '9999999999a:2:{i:0;i:1;i:1;i:2;}',
        );
        travel(61_000);
        expect(await cache.get('machines:7')).toBeNull();
        expect(fs.existsSync(file)).toBe(false);
    });

    it('adds, counts and locks', async () => {
        setConfig({ 'cache.stores.file': { driver: 'file', path: dir } });
        const cache = new CacheManager().store('file');
        expect(await cache.add('once', 1, 60)).toBe(true);
        expect(await cache.add('once', 2, 60)).toBe(false);
        expect(await cache.increment('hits')).toBe(1);
        expect(await cache.increment('hits', 4)).toBe(5);
        const lock = cache.lock('deploy', 10);
        expect(await lock.get()).toBe(true);
        expect(await cache.lock('deploy', 10).get()).toBe(false);
        expect(await lock.release()).toBe(true);
        expect(await cache.lock('deploy', 10).get()).toBe(true);
        expect(await cache.flush()).toBe(true);
        expect(await cache.get('once')).toBeNull();
    });

    it('keeps the storage store under the disk root', async () => {
        setConfig({ 'filesystems.disks.local': { driver: 'local', root: dir }, 'cache.stores.storage': { driver: 'storage', disk: 'local', path: 'framework/cache/data' } });
        await new CacheManager().store('storage').put('k', 1, 60);
        expect(fs.existsSync(path.join(dir, 'framework/cache/data'))).toBe(true);
    });
});

describe('the failover cache store', () => {
    it('uses the next store when one throws', async () => {
        const manager = new CacheManager();
        manager.extend('broken', () => {
            throw new Error('unreachable');
        });
        setConfig({
            'cache.stores.broken': { driver: 'broken' },
            'cache.stores.array': { driver: 'array' },
            'cache.stores.failover': { driver: 'failover', stores: ['broken', 'array'] },
        });
        const cache = manager.store('failover');
        await cache.put('a', 'b', 60);
        expect(await cache.get('a')).toBe('b');
        expect(await manager.store('array').get('a')).toBe('b');
    });
});

describe('the file session driver', () => {
    it('reads what it wrote until the lifetime passes, then collects it', async () => {
        setConfig({ 'session.driver': 'file', 'session.files': dir, 'session.lifetime': 120 });
        const handler = sessionHandler();
        await handler.write('abc', '{"_token":"x"}', { userId: null, ipAddress: null, userAgent: null } as never);
        expect(fs.readFileSync(path.join(dir, 'abc'), 'utf8')).toBe('{"_token":"x"}');
        expect(await handler.read('abc')).toBe('{"_token":"x"}');
        expect(await handler.read('../abc')).toBe('{"_token":"x"}');
        travel(121 * 60_000);
        expect(await handler.read('abc')).toBe('');
        expect(await handler.gc?.(120 * 60)).toBe(1);
        expect(fs.existsSync(path.join(dir, 'abc'))).toBe(false);
        await handler.write('gone', 'x', { userId: null, ipAddress: null, userAgent: null } as never);
        await handler.destroy('gone');
        expect(fs.existsSync(path.join(dir, 'gone'))).toBe(false);
    });
});
