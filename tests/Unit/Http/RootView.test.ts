/**
 * A package site's root view (HandleInertiaRequests::rootView, ErrorPage's Inertia::setRootView)
 * reaches the page render, and the root layout finds the component a package registered for it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { inertia } from '@/server/http/inertia';
import { runPage } from '@/server/http/pageRender';
import { Request } from '@/server/http/Request';
import { config } from '@/server/laravel/config';
import { Extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { MarketingSite } from '@/server/support/Extensions/MarketingSite';
import { packageRootView } from '@/ui/extensions';
import { clearPackages, registerPackage } from '@/ui/packageRegistry';
import { webRoute } from './support';

const html = { accept: 'text/html' };

afterEach(() => clearPackages());

describe('the root view of a page', () => {
    it('is the panel’s own `app` by default', async () => {
        webRoute('GET', 't/plain-page', () => inertia('test/Page'), ['web'], { page: 'test/Page', name: 'plain.page' });
        const result = await runPage(new Request(`https://${config('app.domain')}/t/plain-page`, { headers: html }));
        expect(result.kind === 'page' && result.outcome.rootView).toBe('app');
    });

    it('is the package site’s on its pages, and on its hosts’ error pages', async () => {
        setExtensions(new Extensions()).setMarketingSite(new MarketingSite({ rootView: 'site', routes: ['site.*'] }));
        webRoute('GET', 't/site-page', () => inertia('test/Page'), ['web'], { page: 'test/Page', name: 'site.page' });
        const page = await runPage(new Request(`https://${config('app.domain')}/t/site-page`, { headers: html }));
        expect(page.kind === 'page' && page.outcome.rootView).toBe('site');

        const missing = await runPage(new Request(`https://${config('app.domain')}/t/no-such-page`, { headers: html }));
        expect(missing.kind === 'page' && [missing.outcome.page.component, missing.outcome.status, missing.outcome.rootView]).toEqual(['errors/Error', 404, 'site']);
    });

    it('the layout draws a registered root view, and the panel’s layout otherwise', () => {
        const Site = () => null;
        expect(packageRootView('site')).toBeNull();
        registerPackage('serveroshq/example', { rootViews: { site: Site } });
        expect(packageRootView('site')).toBe(Site);
        expect(packageRootView('app')).toBeNull();
    });
});
