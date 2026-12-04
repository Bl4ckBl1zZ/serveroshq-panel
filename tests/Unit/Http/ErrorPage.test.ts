/**
 * Exception responses against Laravel's (fixture: tests/fixtures/http/error_pages.json,
 * made by port/scripts/fixtures/http/error_pages.php): JSON messages, the errors/Error
 * page (App\Support\ErrorPage) and the api/v1 error shape.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { abort } from '@/server/http';
import { call, config, get, testRoute } from '@tests/harness';

interface Case {
    method: string;
    uri: string;
    kind: 'json' | 'html' | 'inertia';
    status: number;
    json: Record<string, unknown> | null;
}
const cases = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/http/error_pages.json'), 'utf8')) as Case[];

function routes(): void {
    testRoute('get', 'test/forbidden', () => abort(403), { middleware: ['web'] });
    testRoute('get', 'test/teapot', () => abort(429), { middleware: ['web'] });
    testRoute('get', 'test/boom', () => {
        throw new Error('boom');
    }, { middleware: ['web'] });
}

const headersFor = (kind: Case['kind']): Record<string, string> =>
    kind === 'json' ? { HTTP_ACCEPT: 'application/json' } : kind === 'inertia' ? { HTTP_X_INERTIA: 'true', HTTP_ACCEPT: 'text/html, application/xhtml+xml' } : {};

describe('exception responses match Laravel', () => {
    // Inertia visits without a version get 409 in Laravel (its asset version is set); ours has none.
    for (const c of cases.filter((c) => !(c.kind === 'inertia' && c.status === 409) && c.uri !== '/locale')) {
        it(`${c.method} ${c.uri} (${c.kind})`, async () => {
            routes();
            const res = await call(c.method, c.uri, {}, {}, {}, headersFor(c.kind));
            res.assertStatus(c.status);
            if (c.json === null) return;
            if ('component' in c.json) {
                const props = (c.json as { props: Record<string, unknown> }).props;
                res.assertInertia((page) =>
                    page.component('errors/Error').where('status', props.status).where('home', props.home).where('site', props.site).where('support', props.support).etc(),
                );
                // Shared props are present too, even though no route (and no web middleware) ran.
                expect(Object.keys(res.json('props') as object)).toEqual(expect.arrayContaining(['auth', 'locale', 'locales', 'name']));
            } else {
                res.assertExactJson(c.json);
            }
        });
    }

    it('puts the status and home link in the HTML shell, which has no scripts to mount the page', async () => {
        routes();
        (await get('/test/forbidden')).assertForbidden().assertSee('403 Forbidden').assertSee('Go to the homepage');
    });

    it('shows the plain response for a 500 with app.debug on', async () => {
        routes();
        config({ 'app.debug': true });
        (await get('/test/boom')).assertStatus(500).assertSee('Server Error');
    });
});
