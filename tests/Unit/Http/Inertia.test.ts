import { afterEach, describe, expect, it } from 'vitest';
import { Auth } from '@/server/auth';
import { Inertia, inertia, type InertiaPage } from '@/server/http/inertia';
import { back } from '@/server/http/redirect';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Browser, bodyJson, makeUser, webRoute } from './support';

afterEach(() => Auth.forgetTestUser());

const X = { 'x-inertia': 'true', accept: 'text/html, application/xhtml+xml' };

/** The PHP keys of HandleInertiaRequests::share (plus Inertia's `errors`). */
const SHARED_KEYS = [
    'errors', 'name', 'celebrate', 'appUrl', 'selfHostedEdition', 'changelogLinks', 'dashboardUrl', 'siteOrigin', 'openSource', 'statusUrl', 'brand', 'docsUrl',
    'feedbackUrl', 'mobileLayout', 'auth', 'workspaces', 'extensions', 'upgrade', 'workspaceBase', 'workspaceAccess', 'viewingAs',
    'workspaceTheme', 'setupGuide', 'setupStepsLeft', 'locale', 'locales', 'githubApp', 'githubAppSetup', 'agentsPreview',
    'panelVersion', 'rail', 'sidebarOpen', 'staff',
];

describe('inertia', () => {
    it('shares HandleInertiaRequests props with the same keys', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', { own: 1 }));
        const page = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: X }));
        expect(page.component).toBe('test/Page');
        expect(Object.keys(page.props).sort()).toEqual([...SHARED_KEYS, 'own'].sort());
        expect(page.props).toMatchObject({
            name: 'ServerOS',
            appUrl: 'https://serveros.test',
            changelogLinks: { page: 'https://serveros.test/changelog', feed: 'https://serveros.test/changelog/rss' },
            dashboardUrl: 'https://cloud.serveros.test',
            siteOrigin: 'https://serveros.test',
            auth: { user: null },
            workspaces: [],
            locale: 'en',
            sidebarOpen: true,
            staff: { admin: false, sales: false },
            errors: {},
            panelVersion: null,
        });
        expect(page.version).toBeNull();
    });

    it('shares the signed-in user (hidden attributes left out) and their workspaces', async () => {
        const user = await makeUser({ name: 'Grace' });
        Auth.actingAs(user);
        webRoute('GET', 't/page', () => inertia('test/Page'));
        const page = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: X }));
        const shared = page.props as { auth: { user: Record<string, unknown> }; panelVersion: string };
        expect(shared.auth.user).toMatchObject({ id: user.id, name: 'Grace' });
        expect(shared.auth.user).not.toHaveProperty('password');
        expect(typeof shared.panelVersion).toBe('string');
    });

    it('partial reloads return only the asked-for props (and always props)', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', { a: () => 1, b: () => 2, c: Inertia.optional(() => 3) }));
        const res = await new Browser().get('/t/page', { headers: { ...X, 'x-inertia-partial-component': 'test/Page', 'x-inertia-partial-data': 'b,c' } });
        const page = await bodyJson<InertiaPage>(res);
        expect(Object.keys(page.props).sort()).toEqual(['b', 'c', 'errors']);
        expect(page.props).toMatchObject({ b: 2, c: 3 });
        const full = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: X }));
        expect(full.props).not.toHaveProperty('c');
    });

    it('keeps scalar values and resolves nested functions and promises in list props', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', {
            entries: [{ empty: '', missing: null, active: false, count: 0, tags: [() => 'first', Promise.resolve('second')], details: async () => ({ value: () => 3 }) }],
        }));
        const page = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: X }));
        expect(page.props.entries).toStrictEqual([{ empty: '', missing: null, active: false, count: 0, tags: ['first', 'second'], details: { value: 3 } }]);
    });

    it('defers props to a second request', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', { slow: Inertia.defer(() => 'later', 'stats') }));
        const page = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: X }));
        expect(page.props).not.toHaveProperty('slow');
        expect(page.deferredProps).toEqual({ stats: ['slow'] });
        const later = await bodyJson<InertiaPage>(await new Browser().get('/t/page', { headers: { ...X, 'x-inertia-partial-component': 'test/Page', 'x-inertia-partial-data': 'slow' } }));
        expect(later.props.slow).toBe('later');
    });

    it('flash data reaches the next page once', async () => {
        webRoute('POST', 't/save', () => {
            Inertia.flash('toast', { type: 'success', message: 'Saved.' });
            return back(302, '/t/page');
        });
        webRoute('GET', 't/page', () => inertia('test/Page'));
        const browser = new Browser();
        await browser.post('/t/save', {}, { headers: X });
        const page = await bodyJson<InertiaPage>(await browser.get('/t/page', { headers: X }));
        expect(page.flash).toEqual({ toast: { type: 'success', message: 'Saved.' } });
        const again = await bodyJson<InertiaPage>(await browser.get('/t/page', { headers: X }));
        expect(again.flash).toBeUndefined();
    });

    it('validation errors come back as the errors prop, first message per field, and old input is kept', async () => {
        webRoute('POST', 't/save', () => {
            throw ValidationException.withMessages({ name: ['The name field is required.', 'Second.'], email: 'Bad email.' });
        });
        webRoute('GET', 't/page', (req) => inertia('test/Page', { old: req.old('nickname') ?? null }));
        const browser = new Browser();
        const res = await browser.post('/t/save', { nickname: 'ada', password: 'secret' }, { headers: { ...X, referer: 'https://serveros.test/t/page' } });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/t/page');
        const page = await bodyJson<InertiaPage>(await browser.get('/t/page', { headers: X }));
        expect(page.props.errors).toEqual({ name: 'The name field is required.', email: 'Bad email.' });
        expect(page.props.old).toBe('ada');
        const bag = await bodyJson<InertiaPage>(await browser.get('/t/page', { headers: { ...X, 'x-inertia-error-bag': 'profile' } }));
        expect(bag.props.errors).toEqual({});
    });

    it('turns 302 into 303 after Inertia PUT/PATCH/DELETE', async () => {
        webRoute('PUT', 't/thing', () => back(302, '/t/page'));
        webRoute('DELETE', 't/thing', () => back(302, '/t/page'));
        expect((await new Browser().send('PUT', '/t/thing', { headers: X })).status).toBe(303);
        expect((await new Browser().send('DELETE', '/t/thing', { headers: X })).status).toBe(303);
        expect((await new Browser().send('PUT', '/t/thing')).status).toBe(302);
    });

    it('a stale asset version forces a full visit (409 + X-Inertia-Location)', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page'));
        const res = await new Browser().get('/t/page', { headers: { ...X, 'x-inertia-version': 'old' } });
        expect(res.status).toBe(409);
        expect(res.headers.get('x-inertia-location')).toBe('https://serveros.test/t/page');
    });

    it('non-Inertia GETs get the HTML shell with the page', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', { a: 1 }));
        const res = await new Browser().get('/t/page');
        expect(res.headers.get('content-type')).toContain('text/html');
        expect((res.original as InertiaPage).props.a).toBe(1);
        expect(res.headers.get('vary')).toContain('X-Inertia');
    });
});
