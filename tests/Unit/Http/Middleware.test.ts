import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Auth } from '@/server/auth';
import { setConfig } from '@/server/laravel/config';
import { travel } from '@/server/laravel/clock';
import { temporarySignedRoute } from '@/server/laravel/url';
import { Browser, Workspace, bodyJson, makeUser, webRoute } from './support';

afterEach(() => Auth.forgetTestUser());

const ok = () => 'ok';

describe('route middleware', () => {
    it('auth: redirects guests to APP_URL/login and remembers the intended URL; 401 for JSON', async () => {
        webRoute('GET', 't/private', ok, ['web', 'auth']);
        webRoute('GET', 't/intended', (req) => ({ intended: req.session().get('url.intended', null) }));
        const browser = new Browser();
        const res = await browser.get('/t/private?x=1');
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/login');
        expect(await bodyJson(await browser.get('/t/intended', { headers: { accept: 'application/json' } }))).toEqual({ intended: 'https://serveros.test/t/private?x=1' });
        const json = await browser.get('/t/private', { headers: { accept: 'application/json' } });
        expect(json.status).toBe(401);
        expect(await bodyJson(json)).toEqual({ message: 'Unauthenticated.' });
    });

    it('auth: lets signed-in users through', async () => {
        Auth.actingAs(await makeUser());
        webRoute('GET', 't/private', ok, ['web', 'auth:web']);
        expect((await new Browser().get('/t/private')).status).toBe(200);
    });

    it('guest: sends signed-in users to the dashboard route', async () => {
        webRoute('GET', 't/login-page', ok, ['web', 'guest:web']);
        expect((await new Browser().get('/t/login-page')).status).toBe(200);
        Auth.actingAs(await makeUser());
        const res = await new Browser().get('/t/login-page');
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/dashboard');
    });

    it('verified: unverified users go to verification.notice; JSON gets 403', async () => {
        Auth.actingAs(await makeUser({ email_verified_at: null }));
        webRoute('GET', 't/verified', ok, ['web', 'auth', 'verified']);
        const res = await new Browser().get('/t/verified');
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/email/verify');
        const json = await new Browser().get('/t/verified', { headers: { accept: 'application/json' } });
        expect(json.status).toBe(403);
        expect(await bodyJson(json)).toEqual({ message: 'Your email address is not verified.' });
    });

    it('signed: accepts a valid temporary signature, refuses tampered or expired ones', async () => {
        webRoute('GET', 't/signed/{id}', ok, ['web', 'signed'], { name: 't.signed' });
        const url = temporarySignedRoute('t.signed', new Date(Date.now() + 60_000), { id: 5 });
        expect((await new Browser().get(url)).status).toBe(200);
        expect((await new Browser().get(url.replace('/5?', '/6?'))).status).toBe(403);
        travel(2 * 60_000);
        const expired = await new Browser().get(url, { headers: { accept: 'application/json' } });
        expect(expired.status).toBe(403);
        expect(await bodyJson(expired)).toEqual({ message: 'Invalid signature.' });
    });

    it('password.confirm: asks again after the timeout', async () => {
        Auth.actingAs(await makeUser({ password_set_at: new Date() }));
        webRoute('GET', 't/sensitive', ok, ['web', 'auth', 'password.confirm']);
        webRoute('POST', 't/confirm', (req) => {
            req.session().passwordConfirmed();
            return 'confirmed';
        });
        const browser = new Browser();
        const res = await browser.get('/t/sensitive');
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/user/confirm-password');
        expect((await browser.get('/t/sensitive', { headers: { accept: 'application/json' } })).status).toBe(423);
        await browser.post('/t/confirm');
        expect((await browser.get('/t/sensitive')).status).toBe(200);
        travel(10801 * 1000);
        expect((await browser.get('/t/sensitive')).status).toBe(302);
    });

    it('RequirePasswordIfSet: accounts without a password skip it', async () => {
        Auth.actingAs(await makeUser({ password_set_at: null }));
        webRoute('GET', 't/sensitive', ok, ['web', 'auth', 'App\\Http\\Middleware\\RequirePasswordIfSet']);
        expect((await new Browser().get('/t/sensitive')).status).toBe(200);
    });

    it('can:view,workspace: members pass, others get 403', async () => {
        const owner = await makeUser();
        const stranger = await makeUser();
        await db().insertInto('workspaces').values({ owner_id: owner.id, name: 'Acme', slug: 'acme' }).execute();
        const ws = (await Workspace.query().where('slug', 'acme').first())!;
        await db().insertInto('user_workspace').values({ workspace_id: ws.getKey() as number, user_id: owner.id, role: 'owner' }).execute();
        webRoute('GET', 't/ws/{workspace}', ok, ['web', 'auth', 'can:view,workspace'], { bindings: { workspace: 'App\\Models\\Workspace' } });
        const path = `/t/ws/${String(ws.getRouteKey())}`;
        Auth.actingAs(owner);
        expect((await new Browser().get(path)).status).toBe(200);
        Auth.actingAs(stranger);
        const res = await new Browser().get(path, { headers: { accept: 'application/json' } });
        expect(res.status).toBe(403);
        expect(await bodyJson(res)).toEqual({ message: 'This action is unauthorized.' });
    });

    it('SecurityHeaders and SetLocale run on web routes', async () => {
        webRoute('GET', 't/locale', async () => ({ locale: (await import('@/server/laravel/translator')).getLocale() }));
        const res = await new Browser().get('/t/locale', { headers: { 'accept-language': 'de-DE,en;q=0.5' } });
        expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
        expect(await bodyJson(res)).toEqual({ locale: 'de' });
        const zh = await new Browser().get('/t/locale', { headers: { 'accept-language': 'zh-Hans,en;q=0.5' } });
        expect(await bodyJson(zh)).toEqual({ locale: 'zh-CN' });
        const cookie = await new Browser().get('/t/locale', { headers: { 'accept-language': 'de' }, cookies: { locale: 'es' } });
        expect(await bodyJson(cookie)).toEqual({ locale: 'es' });
    });

    it('trims strings (not passwords) and turns empty strings into null', async () => {
        webRoute('POST', 't/input', (req) => req.all());
        const res = await new Browser().post('/t/input', { name: '  Ada  ', password: ' secret ', empty: '', nested: { a: ' b ' } });
        expect(await bodyJson(res)).toEqual({ name: 'Ada', password: ' secret ', empty: null, nested: { a: 'b' } });
    });

    it('AccountGuard signs suspended users out', async () => {
        setConfig({ 'mail.support.address': 'help@serveros.test' });
        Auth.actingAs(await makeUser({ suspended_at: new Date() }));
        webRoute('GET', 't/home', ok, ['web', 'auth']);
        const res = await new Browser().get('/t/home');
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://serveros.test/login');
    });
});
