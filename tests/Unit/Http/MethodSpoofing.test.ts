import { beforeEach, describe, expect, it } from 'vitest';
import { Request } from '@/server/http/Request';
import { Browser, BASE, bodyText, webRoute } from './support';

function form(url: string, fields: Record<string, string>, method = 'POST') {
    return new globalThis.Request(url, {
        method,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
    });
}

describe('method spoofing (_method on a POST)', () => {
    it('reads _method from the body, then the query string, then the override header', async () => {
        expect((await Request.fromWeb(form(`${BASE}/t`, { _method: 'patch' }))).method).toBe('PATCH');
        expect((await Request.fromWeb(form(`${BASE}/t?_method=DELETE`, {}))).method).toBe('DELETE');
        expect((await Request.fromWeb(form(`${BASE}/t?_method=DELETE`, { _method: 'PUT' }))).method).toBe('PUT');
        expect(new Request(`${BASE}/t?_method=PUT`, { method: 'POST', headers: { 'x-http-method-override': 'PATCH' } }).method).toBe('PATCH');
        const json = new globalThis.Request(`${BASE}/t`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"_method":"put"}' });
        const req = await Request.fromWeb(json);
        expect(req.method).toBe('PUT');
        expect(req.realMethod).toBe('POST');
    });

    it('only overrides a POST, never to GET/HEAD, and ignores names that are not letters', async () => {
        expect(new Request(`${BASE}/t?_method=DELETE`, { method: 'GET' }).method).toBe('GET');
        expect(new Request(`${BASE}/t?_method=GET`, { method: 'POST' }).method).toBe('POST');
        expect(new Request(`${BASE}/t?_method=HEAD`, { method: 'POST' }).method).toBe('POST');
        expect(new Request(`${BASE}/t?_method=PA-TCH`, { method: 'POST' }).method).toBe('POST');
        expect(new Request(`${BASE}/t`, { method: 'POST' }).method).toBe('POST');
    });

    describe('through the kernel', () => {
        beforeEach(() => {
            webRoute('PATCH', 't/spoof', () => 'patched', []);
            webRoute('DELETE', 't/spoof', () => 'deleted', []);
        });

        it('routes a POST with _method to the PATCH and DELETE routes instead of a 405', async () => {
            const browser = new Browser();
            const patched = await browser.post('/t/spoof?_method=PATCH');
            expect(patched.status).toBe(200);
            expect(await bodyText(patched)).toBe('patched');
            const deleted = await browser.post('/t/spoof', { _method: 'DELETE' });
            expect(await bodyText(deleted)).toBe('deleted');
            expect((await browser.post('/t/spoof')).status).toBe(405);
        });
    });
});
