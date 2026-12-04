/**
 * Upgrading from the PHP panel: an install that moved storage/ with LARAVEL_STORAGE_PATH keeps
 * its daemon CA, uploads and deploy sources there; the port must look in the same place.
 */
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { basePath, storagePath } from '@/server/laravel/paths';

const before = process.env.LARAVEL_STORAGE_PATH;
afterEach(() => {
    if (before === undefined) delete process.env.LARAVEL_STORAGE_PATH;
    else process.env.LARAVEL_STORAGE_PATH = before;
});

describe('storage path', () => {
    it('is <base>/storage by default', () => {
        delete process.env.LARAVEL_STORAGE_PATH;
        expect(storagePath()).toBe(basePath('storage'));
        expect(storagePath('app/private/daemon-ca.crt')).toBe(path.join(basePath('storage'), 'app/private/daemon-ca.crt'));
    });

    it('follows LARAVEL_STORAGE_PATH, as Laravel does', () => {
        process.env.LARAVEL_STORAGE_PATH = '/srv/serveros/storage/';
        expect(storagePath()).toBe('/srv/serveros/storage');
        expect(storagePath('app/private/daemon-ca.key')).toBe('/srv/serveros/storage/app/private/daemon-ca.key');
        expect(storagePath('/app/public')).toBe('/srv/serveros/storage/app/public');
        expect(basePath('lang')).not.toContain('/srv/serveros');
    });
});
