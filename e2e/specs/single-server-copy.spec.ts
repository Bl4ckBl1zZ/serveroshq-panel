/**
 * The production build has one copy of the server code (src/server/runtime.ts): Next's bundles
 * hold none of it, `.server/` holds it once, and a page load, an Inertia visit, a JSON request
 * and a browser load of a URL no route matches all work. A second copy would fail as it loads
 * (src/server/context.ts), so any of these answering 500 would show it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { watchConsole } from '../support';

const root = path.resolve(import.meta.dirname, '../..');
const MARKER = 'serveros.context';

function filesWith(dir: string, marker: string): string[] {
    const found: string[] = [];
    const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, entry.name);
            if (entry.isDirectory()) walk(p);
            else if (/\.(m?js)$/.test(entry.name) && fs.readFileSync(p, 'utf8').includes(marker)) found.push(path.relative(root, p));
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return found;
}

test('Next’s bundles hold no server code, and the server build holds it once', () => {
    const dist = path.join(root, process.env.NEXT_DIST_DIR || '.next');
    expect(fs.existsSync(path.join(dist, 'BUILD_ID'))).toBe(true);
    expect(filesWith(path.join(dist, 'server'), MARKER)).toEqual([]);
    expect(filesWith(path.join(root, process.env.SERVEROS_SERVER_DIR || '.server'), MARKER)).toHaveLength(1);
});

test('pages, Inertia visits, JSON and unknown URLs all reach the one copy', async ({ page, request }, info) => {
    const problems = watchConsole(page, info);
    const login = await page.goto('/login');
    expect(login?.status()).toBe(200);
    await expect(page.getByRole('button', { name: /sign in|log in/i }).first()).toBeVisible();

    // An Inertia visit goes to the /dispatch route handler (200, or 409 for another asset version).
    const visit = await request.get('/login', { headers: { 'X-Inertia': 'true', 'X-Requested-With': 'XMLHttpRequest' } });
    expect([200, 409]).toContain(visit.status());

    // One segment would match `/{workspace}` and send a guest to /login, as Laravel does; three match nothing.
    const json = await request.get('/no/such/route-here', { headers: { Accept: 'application/json' } });
    expect(json.status()).toBe(404);

    const missing = await page.goto('/no/such/route-here');
    expect(missing?.status()).toBe(404);
    await expect(page.getByText('404').first()).toBeVisible();
    expect(problems.filter((p) => !/404|Failed to load resource/.test(p))).toEqual([]);
});
