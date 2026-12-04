/**
 * The proxy (src/proxy.ts) hands Next an absolute Location. ResolveWorkspacePath answers
 * `/monitors` with `new RedirectResponse('/acme/monitors')`, relative like Symfony keeps it;
 * Next's middleware adapter parses a Location with no base, so a relative one was a 500
 * ("Invalid URL") for every signed-in GET to a page without its workspace prefix.
 */
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from '@/proxy';
import { inertia } from '@/server/http/inertia';
import { abort, HttpResponse, RedirectResponse } from '@/server/http/responses';
import { BASE, webRoute } from './support';

const html = { accept: 'text/html' };

describe('the proxy and kernel redirects', () => {
    it('makes a relative Location absolute against the request', async () => {
        webRoute('GET', 't/relative', () => new RedirectResponse('/acme/monitors?tab=all', 302), ['web'], { page: 'test/Page' });
        const res = await proxy(new NextRequest(`${BASE}/t/relative`, { headers: html }));
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe(`${BASE}/acme/monitors?tab=all`);
    });

    it('leaves an absolute Location as it is', async () => {
        webRoute('GET', 't/absolute', () => new RedirectResponse('https://elsewhere.test/x', 302), ['web'], { page: 'test/Page' });
        const res = await proxy(new NextRequest(`${BASE}/t/absolute`, { headers: html }));
        expect(res.headers.get('location')).toBe('https://elsewhere.test/x');
    });

    it('still renders a page', async () => {
        webRoute('GET', 't/shown', () => inertia('test/Page'), ['web'], { page: 'test/Page' });
        const res = await proxy(new NextRequest(`${BASE}/t/shown`, { headers: html }));
        expect(res.headers.get('location')).toBeNull();
        expect(res.status).toBe(200);
    });
});

describe('a browser loading a route that is not a page', () => {
    it('gets Laravel’s errors/Error page for a refusal, drawn by the page render', async () => {
        webRoute('GET', 't/download-refused', () => abort(403), ['web']);
        const res = await proxy(new NextRequest(`${BASE}/t/download-refused`, { headers: html }));
        expect(res.status).toBe(403);
        // The page is parked for the App Router render (x-middleware-request-x-serveros-page).
        expect(res.headers.get('x-middleware-request-x-serveros-page')).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('gets the kernel’s own answer for a download, as the route handler would give it', async () => {
        webRoute('GET', 't/download', () => new HttpResponse('file body', 200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="a.txt"' }), ['web']);
        const res = await proxy(new NextRequest(`${BASE}/t/download`, { headers: html }));
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="a.txt"');
        expect(await res.text()).toBe('file body');
    });

    it('an Inertia visit or a JSON request still goes to the route handler', async () => {
        webRoute('GET', 't/json-only', () => abort(403), ['web']);
        const res = await proxy(new NextRequest(`${BASE}/t/json-only`, { headers: { accept: 'application/json' } }));
        expect(res.headers.get('x-middleware-rewrite')).toContain('/dispatch/t/json-only');
    });
});
