import { beforeEach, describe, expect, it } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { decryptCookieValue } from '@/server/http/cookies';
import { Browser, bodyText, webRoute } from './support';

describe('csrf (PreventRequestForgery)', () => {
    beforeEach(() => {
        setConfig({ 'app.env': 'production' });
        webRoute('GET', 't/form', (req) => req.session().token());
        webRoute('POST', 't/submit', () => 'accepted');
    });

    async function withToken() {
        const browser = new Browser();
        const res = await browser.get('/t/form');
        return { browser, token: await bodyText(res), res };
    }

    it('refuses a POST without a token with 419', async () => {
        const { browser } = await withToken();
        const res = await browser.post('/t/submit');
        expect(res.status).toBe(419);
    });

    it('accepts _token, X-CSRF-TOKEN and the encrypted X-XSRF-TOKEN', async () => {
        const { browser, token } = await withToken();
        expect((await browser.post('/t/submit', { _token: token })).status).toBe(200);
        expect((await browser.post('/t/submit', {}, { headers: { 'x-csrf-token': token } })).status).toBe(200);
        expect((await browser.post('/t/submit', {}, { headers: { 'x-xsrf-token': browser.cookies['XSRF-TOKEN'] } })).status).toBe(200);
        expect((await browser.post('/t/submit', { _token: 'wrong' })).status).toBe(419);
    });

    it('accepts same-origin requests by Sec-Fetch-Site', async () => {
        const { browser } = await withToken();
        expect((await browser.post('/t/submit', {}, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
        expect((await browser.post('/t/submit', {}, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(419);
    });

    it('sets a readable XSRF-TOKEN cookie holding the session token', async () => {
        const { res, token } = await withToken();
        const cookie = res.cookies.find((c) => c.name === 'XSRF-TOKEN')!;
        expect(cookie.httpOnly).toBe(false);
        expect(decryptCookieValue('XSRF-TOKEN', cookie.value)).toBe(token);
    });

    it('skips routes that drop the middleware and unit tests', async () => {
        webRoute('POST', 't/hook', () => 'hooked', ['web'], { withoutMiddleware: ['Illuminate\\Foundation\\Http\\Middleware\\PreventRequestForgery'] });
        expect((await new Browser().post('/t/hook')).status).toBe(200);
        setConfig({ 'app.env': 'testing' });
        expect((await new Browser().post('/t/submit')).status).toBe(200);
    });
});
