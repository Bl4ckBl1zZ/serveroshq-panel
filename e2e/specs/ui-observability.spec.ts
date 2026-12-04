/**
 * The observability pages (ui-observability): workspace Home, Monitors,
 * MonitorShow, Logs, Activity, Updates and ImportShow, and the public status
 * page with its embed.
 *
 * The e2e database has no monitors, log lines, activity, status page or
 * import, so the spec writes a few rows into it first (e2e/observabilityData.ts,
 * on E2E_DATABASE, default e2e/.results/e2e.sqlite) and takes them out after.
 *
 * Fails on console errors, page errors, hydration warnings and "Failed to
 * resolve" messages. Screenshots go to
 * e2e/.results/screenshots/ui-observability/<project>-<step>.png (port/screenshots/ui-observability with ORACLE_URL).
 *
 * Not covered: workspace/Backups and workspace/Fixes, which aren't ported yet
 * (port/STUBS.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { remove, seed, STATUS_SLUG } from '../observabilityData';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-observability');
const database = process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '../.results/e2e.sqlite');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-observability.state.json');

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    // `next dev` puts its badge over the sidebar's avatar; the Laravel shots have none.
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`), style: 'nextjs-portal{display:none}' });
}

/** Opens a page and waits until React has hydrated it (the client router answers clicks). */
async function open(page: Page, url: string): Promise<void> {
    await page.goto(url);
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.waitForLoadState('networkidle').catch(() => {});
}

/**
 * The console problems of this domain's pages. The shell's assistant asks for
 * /{workspace}/assistant/models on every page; that endpoint belongs to another
 * domain and fails on SQLite for now, so it is noted, not failed on.
 */
function ownProblems(problems: string[], info: TestInfo): string[] {
    return problems.filter((problem) => {
        if (!/\/assistant\/models\)?$/.test(problem)) return true;
        info.annotations.push({ type: 'other domain', description: problem });

        return false;
    });
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(420_000);
    seed(database);
    // browser.newContext() takes the describe's storageState too: start it empty.
    fs.writeFileSync(signedIn, JSON.stringify({ cookies: [], origins: [] }));
    const context = await browser.newContext();
    const page = await context.newPage();
    // The login throttle (five a minute, ten in five minutes) can be spent by the specs before
    // this one in a full run: on a 429, wait out its Retry-After and sign in again.
    for (let attempt = 0; ; attempt++) {
        await page.goto('/login');
        await page.waitForLoadState('networkidle').catch(() => {});
        await page.locator('#email').fill(MAIN_USER.email);
        await page.locator('#password').fill(MAIN_USER.password);
        const answer = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/login');
        await page.locator('button[type="submit"]').click();
        const response = await answer;
        if (response.status() === 429 && attempt < 3) {
            const wait = Number(response.headers()['retry-after'] ?? '60');
            await page.waitForTimeout((Number.isFinite(wait) ? wait + 1 : 61) * 1000);
            continue;
        }
        break;
    }
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 120_000 });
    await context.storageState({ path: signedIn });
    await context.close();
});

test.afterAll(() => remove(database));

test.describe('signed in', () => {
    test.use({ storageState: signedIn });

    test('home shows the overview, what needs a look and the cards', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme');
        await expect(page.getByRole('heading', { level: 1 })).toContainText(/Good (morning|afternoon|evening), /);
        await expect(page.getByText('obs-db is down')).toBeVisible();
        await expect(page.getByText('Top 5 by CPU')).toBeVisible();
        await shot(page, info, 'home');
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('monitors: table, filter pills and the row menu', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/monitors');
        const rows = page.locator('tbody tr');
        await expect(rows.filter({ hasText: 'obs-shop' })).toHaveCount(1);
        await expect(rows.filter({ hasText: 'obs-db' })).toHaveCount(1);
        await shot(page, info, 'monitors');

        await page.getByRole('radio', { name: /Down/ }).or(page.getByRole('button', { name: /^Down/ })).first().click();
        await expect(rows.filter({ hasText: 'obs-shop' })).toHaveCount(0);
        await expect(rows.filter({ hasText: 'obs-db' })).toHaveCount(1);

        // The row menu opens in place: its click doesn't reach the row, which opens the monitor.
        await page.getByRole('button', { name: 'More for obs-db' }).click();
        await expect(page.getByRole('menu')).toBeVisible();
        await expect(page).toHaveURL(/\/acme\/monitors$/);
        await shot(page, info, 'monitors-row-menu');
        await page.keyboard.press('Escape');
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('a monitor: chart, days and the more menu', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/monitors/9001');
        await expect(page.getByText('obs-shop').first()).toBeVisible();
        await shot(page, info, 'monitor-show');
        await page.getByRole('button', { name: 'More actions' }).click();
        await expect(page.getByRole('menu')).toBeVisible();
        await page.keyboard.press('Escape');
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('logs: the lines and the histogram', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/logs');
        await expect(page.getByText('GET /products 200 41ms').first()).toBeVisible();
        await shot(page, info, 'logs');
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('activity: the rows', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/activity');
        await expect(page.getByText('nginx').first()).toBeVisible();
        await shot(page, info, 'activity');
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('updates: the cards and the tabs', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/updates');
        await expect(page.getByRole('button', { name: 'By package' })).toBeVisible();
        await shot(page, info, 'updates');
        await page.getByRole('button', { name: 'By machine' }).click();
        await expect(page.locator('tbody tr').filter({ hasText: 'web-01' })).toHaveCount(1);
        await shot(page, info, 'updates-machines');
        await page.getByRole('button', { name: 'Rollouts', exact: true }).click();
        await expect(page.getByText('Updates installed on several machines at once, or a batch at a time.')).toBeVisible();
        expect(ownProblems(problems, info)).toEqual([]);
    });

    test('an import that could not be read', async ({ page }, info) => {
        const problems = watchConsole(page, info);
        await open(page, '/acme/imports/9001');
        await expect(page.locator('[data-test="import-failed"]')).toContainText('Dokploy said the API key is wrong.');
        await shot(page, info, 'import-failed');
        await page.getByRole('button', { name: 'Discard' }).click();
        await expect(page.getByRole('dialog')).toContainText('Discard this import?');
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(ownProblems(problems, info)).toEqual([]);
    });
});

test('the public status page and its embed', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await open(page, `/status/${STATUS_SLUG}`);
    await expect(page.getByRole('heading', { name: 'Worker status' })).toBeVisible();
    await shot(page, info, 'status');
    await open(page, `/status/${STATUS_SLUG}/embed`);
    await expect(page.locator('.embed .card')).toBeVisible();
    await shot(page, info, 'status-embed');
    await open(page, `/status/${STATUS_SLUG}/embed?view=bar`);
    await expect(page.locator('.embed .bar')).toBeVisible();
    expect(ownProblems(problems, info)).toEqual([]);
});
