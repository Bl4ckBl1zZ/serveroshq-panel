import { describe, expect, it } from 'vitest';
import { classify, pageSecurityHeaders, clientIp, ensureSessionCookie, forwarded, IP_HEADER, SIGNATURE_HEADER, signForwarded, URL_HEADER, withCookie } from '@/server/http/entry';
import { decryptCookieValue } from '@/server/http/cookies';
import { Session } from '@/server/http/session';
import { dispatchWeb } from '@/server/http/kernel';
import { Request } from '@/server/http/Request';
import { webRoute } from './support';

const html = (extra: Record<string, string> = {}) => new Headers({ accept: 'text/html', ...extra });

describe('Next.js entry (proxy decisions)', () => {
    it('sends page GETs to the App Router and everything else to the dispatcher', () => {
        // /login renders auth/Login (pages.json)
        expect(classify('GET', 'https://serveros.test/login', html())).toBe('page');
        expect(classify('GET', 'https://serveros.test/login', html({ 'x-inertia': 'true' }))).toBe('dispatch');
        expect(classify('GET', 'https://serveros.test/login', new Headers({ accept: 'application/json' }))).toBe('dispatch');
        expect(classify('GET', 'https://serveros.test/login', new Headers({ rsc: '1' }))).toBe('page');
        // Next.js strips flight headers before the proxy: client navigations arrive with Accept */*.
        expect(classify('GET', 'https://serveros.test/login', new Headers({ accept: '*/*' }))).toBe('page');
        expect(classify('GET', 'https://serveros.test/login', new Headers({ accept: '*/*', 'x-requested-with': 'XMLHttpRequest' }))).toBe('dispatch');
        expect(classify('POST', 'https://serveros.test/login', html())).toBe('dispatch');
        expect(classify('GET', 'https://serveros.test/up', html())).toBe('dispatch');
        expect(classify('GET', 'https://serveros.test/no/such/page', html())).toBe('dispatch');
    });

    it('signs the forwarded URL and address; tampering is ignored', () => {
        const url = 'https://serveros.test/login?x=1';
        const headers = new Headers({ [URL_HEADER]: url, [IP_HEADER]: '203.0.113.9', [SIGNATURE_HEADER]: signForwarded(url, '203.0.113.9') });
        expect(forwarded(headers)).toEqual({ url, ip: '203.0.113.9' });
        headers.set(IP_HEADER, '10.0.0.1');
        expect(forwarded(headers)).toBeNull();
    });

    it('sets SecurityHeaders on page renders', () => {
        expect(pageSecurityHeaders('https://serveros.test/login')).toMatchObject({
            'content-security-policy': "frame-ancestors 'self'",
            'x-frame-options': 'SAMEORIGIN',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'strict-origin-when-cross-origin',
            'strict-transport-security': 'max-age=31536000',
        });
    });

    it('takes the right-most X-Forwarded-For address', () => {
        expect(clientIp(new Headers({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))).toBe('203.0.113.9');
        expect(clientIp(new Headers({ 'x-forwarded-for': '::ffff:127.0.0.1' }))).toBe('127.0.0.1');
    });

    it('creates an encrypted session cookie when there is none, and keeps a valid one', () => {
        const made = ensureSessionCookie(null);
        expect(made.created).toBe(true);
        expect(Session.isValidId(decryptCookieValue(made.name, made.value))).toBe(true);
        const kept = ensureSessionCookie(withCookie('a=b', made.name, made.value));
        expect(kept).toEqual({ ...made, created: false });
        expect(ensureSessionCookie(`${made.name}=garbage`).created).toBe(true);
    });

    it('dispatchWeb answers Laravel-style 404 and 405 and serialises cookies', async () => {
        webRoute('POST', 't/only-post', () => 'ok');
        const notFound = await dispatchWeb(new Request('https://serveros.test/t/nothing-here', { headers: { accept: 'application/json' } }));
        expect(notFound.status).toBe(404);
        const notAllowed = await dispatchWeb(new Request('https://serveros.test/t/only-post', { method: 'GET', headers: { accept: 'application/json' } }));
        expect(notAllowed.status).toBe(405);
        webRoute('GET', 't/web', () => 'ok');
        const res = await dispatchWeb(new Request('https://serveros.test/t/web'));
        expect(res.headers.getSetCookie().some((c) => c.startsWith('serveros-session=') && c.includes('secure') && c.includes('httponly'))).toBe(true);
    });
});
