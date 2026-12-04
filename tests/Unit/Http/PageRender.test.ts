import { describe, expect, it } from 'vitest';
import { inertia } from '@/server/http/inertia';
import { isUnmatchedNavigation, runPage, setCookieHeaders, stashPage, takePage } from '@/server/http/pageRender';
import { Request } from '@/server/http/Request';
import { back } from '@/server/http/redirect';
import { abort } from '@/server/http/responses';
import { BASE, webRoute } from './support';

const html = { accept: 'text/html' };

describe('page renders in the proxy (pageRender)', () => {
    it('returns the Inertia page with the cookies the kernel set, so the proxy can send them', async () => {
        webRoute('GET', 't/page', () => inertia('test/Page', { own: 1 }), ['web'], { page: 'test/Page' });
        const result = await runPage(new Request(`${BASE}/t/page`, { method: 'GET', headers: html }));
        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.outcome.page.component).toBe('test/Page');
        expect(result.outcome.page.props.own).toBe(1);
        expect(result.outcome.status).toBe(200);
        expect(result.outcome.csrfToken).toBeTruthy();
        const cookies = setCookieHeaders(result.outcome.response, true);
        expect(cookies.some((c) => c.startsWith('XSRF-TOKEN=') && c.includes('secure'))).toBe(true);
        expect(cookies.some((c) => c.startsWith('serveros-session=') && c.includes('httponly'))).toBe(true);
    });

    it('renders errors/Error with the status for a page that fails, and hands back redirects as responses', async () => {
        webRoute('GET', 't/forbidden', () => abort(403), ['web'], { page: 'test/Page' });
        const denied = await runPage(new Request(`${BASE}/t/forbidden`, { method: 'GET', headers: html }));
        expect(denied.kind).toBe('page');
        if (denied.kind === 'page') {
            expect(denied.outcome.page.component).toBe('errors/Error');
            expect(denied.outcome.status).toBe(403);
            expect(denied.outcome.page.props.status).toBe(403);
        }

        webRoute('GET', 't/away', () => back(), ['web'], { page: 'test/Page' });
        const moved = await runPage(new Request(`${BASE}/t/away`, { method: 'GET', headers: html }));
        expect(moved.kind).toBe('response');
        if (moved.kind === 'response') expect(moved.response.isRedirect()).toBe(true);
    });

    it('parks a page for one render', async () => {
        webRoute('GET', 't/park', () => inertia('test/Page'), ['web'], { page: 'test/Page' });
        const result = await runPage(new Request(`${BASE}/t/park`, { method: 'GET', headers: html }));
        if (result.kind !== 'page') throw new Error('expected a page');
        const id = stashPage(result.outcome);
        expect(takePage(id)?.page.component).toBe('test/Page');
        expect(takePage(id)).toBeNull();
        expect(takePage('nope')).toBeNull();
        expect(takePage(null)).toBeNull();
    });

    it('sends browser navigations to unknown URLs to the error page, not Inertia visits or JSON', () => {
        expect(isUnmatchedNavigation('GET', `${BASE}/no/such/page`, new Headers(html))).toBe(true);
        expect(isUnmatchedNavigation('GET', `${BASE}/no/such/page`, new Headers({ accept: '*/*' }))).toBe(true);
        expect(isUnmatchedNavigation('GET', `${BASE}/no/such/page`, new Headers({ accept: 'application/json' }))).toBe(false);
        expect(isUnmatchedNavigation('GET', `${BASE}/no/such/page`, new Headers({ ...html, 'x-inertia': 'true' }))).toBe(false);
        expect(isUnmatchedNavigation('POST', `${BASE}/no/such/page`, new Headers(html))).toBe(false);
        expect(isUnmatchedNavigation('GET', `${BASE}/login`, new Headers(html))).toBe(false);
    });
});
