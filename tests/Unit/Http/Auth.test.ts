import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Auth, Failed, Login, Logout, onAuthEvent, RECALLER_COOKIE, SESSION_LOGIN_KEY, type AuthEvent } from '@/server/auth';
import { decryptCookieValue } from '@/server/http/cookies';
import { Browser, User, bodyJson, fixture, makeUser, webRoute } from './support';

interface RememberFixture {
    recaller_name: string;
    login_key: string;
    laravel: { remember: { value: string; plain: string; user_id: number; remember_token: string; password_hash: string; hash_for_cookie: string } };
}
const f = fixture<RememberFixture>('laravel-cookies.json');

afterEach(() => Auth.forgetTestUser());

describe('auth (SessionGuard)', () => {
    it('uses Laravel’s session key and remember cookie name', () => {
        expect(SESSION_LOGIN_KEY).toBe(f.login_key);
        expect(RECALLER_COOKIE).toBe(f.recaller_name);
        expect(Auth.guard().hashPasswordForCookie(f.laravel.remember.password_hash)).toBe(f.laravel.remember.hash_for_cookie);
    });

    it('attempts credentials, logs in with a new session id and CSRF token, and fires events', async () => {
        const user = await makeUser({ email: 'ada@example.com', password: 'secret-pass' });
        const events: AuthEvent[] = [];
        const off = onAuthEvent((e) => void events.push(e));
        webRoute('GET', 't/session', (req) => ({ id: req.session().getId(), token: req.session().token(), user: req.user<User>()?.id ?? null }));
        webRoute('POST', 't/attempt', async (req) => ({ ok: await Auth.attempt({ email: req.input('email'), password: req.input('password') }), user: Auth.id() }));
        const browser = new Browser();
        const before = await bodyJson<{ id: string; token: string }>(await browser.get('/t/session'));
        expect(await bodyJson(await browser.post('/t/attempt', { email: 'ada@example.com', password: 'wrong' }))).toEqual({ ok: false, user: null });
        expect(await bodyJson(await browser.post('/t/attempt', { email: 'ada@example.com', password: 'secret-pass' }))).toEqual({ ok: true, user: user.id });
        const after = await bodyJson<{ id: string; token: string; user: number }>(await browser.get('/t/session'));
        expect(after.user).toBe(user.id);
        expect(after.id).not.toBe(before.id);
        expect(after.token).not.toBe(before.token);
        expect(events.some((e) => e instanceof Failed)).toBe(true);
        expect(events.some((e) => e instanceof Login && e.user.id === user.id && e.remember === false)).toBe(true);
        off();
    });

    it('queues a Laravel-format remember cookie and sets remember_token', async () => {
        const user = await makeUser();
        webRoute('POST', 't/remember', async () => {
            await Auth.login(user, true);
            return 'ok';
        });
        const browser = new Browser();
        await browser.post('/t/remember');
        const fresh = (await User.find(user.id))!;
        expect(fresh.remember_token).toMatch(/^[A-Za-z0-9]{60}$/);
        const plain = decryptCookieValue(RECALLER_COOKIE, browser.cookies[RECALLER_COOKIE])!;
        expect(plain).toBe(`${user.id}|${fresh.remember_token}|${Auth.guard().hashPasswordForCookie(fresh.password)}`);
        expect(browser.last!.res.cookies.find((c) => c.name === RECALLER_COOKIE)!.minutes).toBe(576000);
    });

    it('signs in from a remember cookie Laravel made', async () => {
        const r = f.laravel.remember;
        await db()
            .insertInto('users')
            .values({ id: r.user_id, name: 'Remembered', email: 'remembered@example.com', password: r.password_hash, remember_token: r.remember_token, email_verified_at: '2026-01-01 00:00:00' })
            .execute();
        webRoute('GET', 't/me', (req) => ({ id: req.user<User>()?.id ?? null, via: Auth.viaRemember(), key: req.session().get(SESSION_LOGIN_KEY, null) }));
        const res = await new Browser().get('/t/me', { cookies: { [RECALLER_COOKIE]: r.value } });
        expect(await bodyJson(res)).toEqual({ id: 42, via: true, key: 42 });
    });

    it('ignores a remember cookie whose token or password no longer matches', async () => {
        const r = f.laravel.remember;
        await db()
            .insertInto('users')
            .values({ id: r.user_id, name: 'Rotated', email: 'rotated@example.com', password: r.password_hash, remember_token: 'X'.repeat(60) })
            .execute();
        webRoute('GET', 't/me', (req) => ({ id: req.user<User>()?.id ?? null }));
        expect(await bodyJson(await new Browser().get('/t/me', { cookies: { [RECALLER_COOKIE]: r.value } }))).toEqual({ id: null });
    });

    it('logs out: forgets the session key, rotates the remember token and expires the cookie', async () => {
        const user = await makeUser();
        webRoute('POST', 't/login', async () => {
            await Auth.login(user, true);
            return 'ok';
        });
        webRoute('POST', 't/logout', async (req) => {
            await Auth.logoutAndInvalidate();
            return { user: req.user(), key: req.session().get(SESSION_LOGIN_KEY, null) };
        });
        const events: AuthEvent[] = [];
        const off = onAuthEvent((e) => void events.push(e));
        const browser = new Browser();
        await browser.post('/t/login');
        const token = (await User.find(user.id))!.remember_token;
        expect(await bodyJson(await browser.post('/t/logout'))).toEqual({ user: null, key: null });
        expect((await User.find(user.id))!.remember_token).not.toBe(token);
        expect(browser.cookies[RECALLER_COOKIE]).toBeUndefined();
        expect(events.some((e) => e instanceof Logout)).toBe(true);
        off();
    });

    it('acts as a user across requests until one logs out (tests)', async () => {
        const user = await makeUser();
        Auth.actingAs(user);
        webRoute('GET', 't/me', (req) => ({ id: req.user<User>()?.id ?? null }));
        webRoute('POST', 't/out', async () => {
            await Auth.logout();
            return 'out';
        });
        const browser = new Browser();
        expect(await bodyJson(await browser.get('/t/me'))).toEqual({ id: user.id });
        expect(Auth.lastUser<User>()?.id).toBe(user.id);
        await browser.post('/t/out');
        expect(await bodyJson(await browser.get('/t/me'))).toEqual({ id: null });
        expect(Auth.lastUser()).toBeNull();
    });

    it('once() and validate() don’t touch the session', async () => {
        const user = await makeUser({ email: 'once@example.com', password: 'pw-once-123' });
        webRoute('POST', 't/once', async (req) => ({
            valid: await Auth.validate({ email: 'once@example.com', password: 'pw-once-123' }),
            once: await Auth.once({ email: 'once@example.com', password: 'pw-once-123' }),
            id: Auth.id(),
            key: req.session().get(SESSION_LOGIN_KEY, null),
        }));
        expect(await bodyJson(await new Browser().post('/t/once'))).toEqual({ valid: true, once: true, id: user.id, key: null });
    });
});
