import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { setConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Auth, SESSION_LOGIN_KEY } from '@/server/auth';
import { decryptCookieValue } from '@/server/http/cookies';
import { ArraySessionHandler, Session } from '@/server/http/session';
import { flushSessionHandlers, sessionHandler } from '@/server/http/sessionHandlers';
import { Browser, bodyJson, fixture, makeUser, webRoute } from './support';

describe('session', () => {
    it('keeps flash data for exactly one more request', async () => {
        webRoute('POST', 't/flash', (req) => {
            req.session().flash('status', 'saved');
            req.session().now('now-only', 'here');
            return { ok: true };
        });
        webRoute('GET', 't/read', (req) => ({ status: req.session().get('status', null), now: req.session().get('now-only', null) }));
        const browser = new Browser();
        await browser.post('/t/flash');
        expect(await bodyJson(await browser.get('/t/read'))).toEqual({ status: 'saved', now: null });
        expect(await bodyJson(await browser.get('/t/read'))).toEqual({ status: null, now: null });
    });

    it('reflash and keep carry flash data forward', async () => {
        webRoute('POST', 't/flash', (req) => {
            req.session().flash('a', 1);
            req.session().flash('b', 2);
            return '';
        });
        webRoute('GET', 't/keep', (req) => {
            req.session().keep('a');
            return { a: req.session().get('a', null), b: req.session().get('b', null) };
        });
        const browser = new Browser();
        await browser.post('/t/flash');
        expect(await bodyJson(await browser.get('/t/keep'))).toEqual({ a: 1, b: 2 });
        expect(await bodyJson(await browser.get('/t/keep'))).toEqual({ a: 1, b: null });
    });

    it('sets the session cookie from config/session.php and stores the previous url for GET page visits', async () => {
        webRoute('GET', 't/page', () => 'page', ['web'], { name: 't.page' });
        webRoute('GET', 't/prev', (req) => ({ prev: req.session().previousUrl(), route: req.session().previousRoute() }));
        const browser = new Browser();
        const res = await browser.get('/t/page');
        const cookie = res.cookies.find((c) => c.name === 'serveros-session')!;
        expect(cookie).toMatchObject({ minutes: 120, path: '/', httpOnly: true, sameSite: 'lax' });
        expect(Session.isValidId(decryptCookieValue('serveros-session', cookie.value))).toBe(true);
        // ajax requests don't move the previous URL
        await browser.get('/t/prev', { headers: { 'x-requested-with': 'XMLHttpRequest' } });
        const json = await bodyJson<{ prev: string; route: string }>(await browser.get('/t/prev', { headers: { 'x-requested-with': 'XMLHttpRequest' } }));
        expect(json).toEqual({ prev: 'https://serveros.test/t/page', route: 't.page' });
    });

    it('uses one array handler per process, so sessions written by a request can be read later', async () => {
        webRoute('POST', 't/put', (req) => {
            req.session().put('color', 'blue');
            return req.session().getId();
        });
        const res = await new Browser().post('/t/put');
        const id = await (await import('./support')).bodyText(res);
        const payload = await sessionHandler('array').read(id);
        expect(JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))).toMatchObject({ color: 'blue' });
        expect(sessionHandler('array')).toBeInstanceOf(ArraySessionHandler);
    });

    it('uses the session bound in the container for every request (tests)', async () => {
        const session = new Session(Session.generateId(), 'serveros-session', new ArraySessionHandler());
        session.put('seeded', 'yes');
        app.instance('session.store', session);
        webRoute('GET', 't/seeded', (req) => ({ seeded: req.session().get('seeded'), same: req.session() === session }));
        expect(await bodyJson(await new Browser().get('/t/seeded'))).toEqual({ seeded: 'yes', same: true });
    });

    it('writes base64 JSON payloads to the sessions table with the user and client', async () => {
        setConfig({ 'session.driver': 'database' });
        flushSessionHandlers();
        const user = await makeUser();
        webRoute('POST', 't/login', async () => {
            await Auth.login(user);
            return 'ok';
        });
        const browser = new Browser();
        await browser.post('/t/login', {}, { headers: { 'user-agent': 'Vitest' } });
        const id = decryptCookieValue('serveros-session', browser.cookies['serveros-session'])!;
        const row = (await db().selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirst()) as Record<string, unknown>;
        expect(row).toMatchObject({ user_id: user.id, ip_address: '127.0.0.1', user_agent: 'Vitest' });
        const data = JSON.parse(Buffer.from(String(row.payload), 'base64').toString('utf8')) as Record<string, unknown>;
        expect(data[SESSION_LOGIN_KEY]).toBe(user.id);
        expect(typeof data._token).toBe('string');
    });

    it('reads a session Laravel wrote, through a Laravel-encrypted cookie', async () => {
        const f = fixture<{ laravel: { session: { value: string; plain: string }; xsrf: { plain: string } }; session_payload: string }>('laravel-cookies.json');
        setConfig({ 'session.driver': 'database' });
        flushSessionHandlers();
        await db()
            .insertInto('sessions')
            .values({ id: f.laravel.session.plain, payload: f.session_payload, last_activity: Math.floor(Date.now() / 1000), user_id: null, ip_address: null, user_agent: null })
            .execute();
        webRoute('GET', 't/token', (req) => ({ id: req.session().getId(), token: req.session().token(), prev: req.session().previousUrl() }));
        const res = await new Browser().get('/t/token', { headers: { 'x-requested-with': 'XMLHttpRequest' }, cookies: { 'serveros-session': f.laravel.session.value } });
        expect(await bodyJson(res)).toEqual({ id: f.laravel.session.plain, token: f.laravel.xsrf.plain, prev: 'http://localhost/dashboard' });
    });

    it('treats expired sessions as empty', async () => {
        setConfig({ 'session.driver': 'database' });
        flushSessionHandlers();
        const id = Session.generateId();
        const payload = Buffer.from(JSON.stringify({ _token: 'x'.repeat(40), stale: true })).toString('base64');
        await db().insertInto('sessions').values({ id, payload, last_activity: Math.floor(Date.now() / 1000) - 121 * 60 }).execute();
        expect(await sessionHandler().read(id)).toBe('');
        expect(await sessionHandler().gc!(120 * 60)).toBe(1);
    });
});
