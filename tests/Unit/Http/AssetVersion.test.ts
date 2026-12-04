/** Inertia's asset version (src/server/http/assetVersion.ts): carried by every page, checked on every Inertia visit. */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { assetVersion, setAssetVersion } from '@/server/http/assetVersion';
import { inertia, type InertiaPage } from '@/server/http/inertia';
import { version } from '@/server/http/middleware/app/HandleInertiaRequests';
import { Request } from '@/server/http/Request';
import { config } from '@tests/harness';
import { Browser, bodyJson, webRoute } from './support';

const X = { 'x-inertia': 'true', accept: 'text/html, application/xhtml+xml' };
const md5 = (value: string) => crypto.createHash('md5').update(value).digest('hex');

afterEach(() => {
    setAssetVersion(undefined);
    delete process.env.INERTIA_ASSET_VERSION;
});

describe('asset version', () => {
    it('is null without a build, as Laravel without a manifest', () => {
        expect(assetVersion()).toBeNull();
        expect(version(new Request('https://serveros.test/t/page'))).toBeNull();
    });

    it('follows ASSET_URL, then an explicit version', () => {
        process.env.INERTIA_ASSET_VERSION = 'build-7';
        setAssetVersion(undefined);
        expect(assetVersion()).toBe(md5('build-7'));

        config({ 'app.asset_url': 'https://cdn.serveros.test' });
        expect(assetVersion()).toBe(md5('https://cdn.serveros.test'));
    });

    it('is on the page, and a visit from another build gets a 409 to reload', async () => {
        setAssetVersion('v2');
        webRoute('GET', 't/page', () => inertia('test/Page'));

        const page = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: { ...X, 'x-inertia-version': 'v2' } }));
        expect(page.version).toBe('v2');
        expect((await new Browser().get('/t/page')).original).toMatchObject({ version: 'v2' });

        for (const stale of [{ 'x-inertia-version': 'v1' }, {}] as Record<string, string>[]) {
            const res = await new Browser().get('/t/page', { headers: { ...X, ...stale } });
            expect(res.status).toBe(409);
            expect(res.headers.get('x-inertia-location')).toBe('https://serveros.test/t/page');
        }
    });
});
