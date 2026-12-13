/**
 * The services list and a service's page (ui-apps-services).
 *
 * The traffic test uses the seeded nginx service on web-01. The other
 * pages are rendered from fixtures: the Inertia visit to their URL is
 * answered with the shared props of the live app plus the props PHP sends for
 * them (tests/fixtures/ui-apps-services/*.json, written by
 * port/oracle/probes/AppsServicesProbeTest.php). Their loaders
 * (ServiceController@index, MachineServiceController@show) are ported now,
 * but the e2e seed has no machine with the fixtures' services, so the pages'
 * own JSON calls (log lines, the service action) are answered 501 by serve()
 * and watchConsole reports them as annotations. Seeding those services and
 * visiting the pages directly is still to do.
 *
 * Fails on console errors, page errors, hydration warnings and "Failed to
 * resolve" messages. Screenshots go to
 * e2e/.results/screenshots/ui-apps-services/<project>-<step>.png (port/screenshots/ui-apps-services with ORACLE_URL).
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Page, type Request, type Route, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-apps-services');
const fixtures = path.resolve(import.meta.dirname, '../../tests/fixtures/ui-apps-services');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-apps-services.state.json');

type InertiaPage = { component: string; props: Record<string, unknown>; url: string; version: string | null; [key: string]: unknown };

function fixture(name: string): InertiaPage {
    return JSON.parse(fs.readFileSync(path.join(fixtures, `apps-services-${name}.json`), 'utf8')) as InertiaPage;
}

/** The props a page adds to the shared ones. */
function ownProps(page: InertiaPage): Record<string, unknown> {
    const shared = new Set((page.sharedProps as string[] | undefined) ?? []);

    return Object.fromEntries(Object.entries(page.props).filter(([key]) => !shared.has(key)));
}

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    // `next dev` puts its badge over the sidebar's avatar; the Laravel shots have none.
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`), style: 'nextjs-portal{display:none}' });
}

async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

const MACHINE = 1;
const machineUrl = `/acme/machines/${MACHINE}`;
const isInertia = (request: Request): boolean => request.headers()['x-inertia'] === 'true';

/** The live MachineShow page object, for its shared props (asked for as an Inertia visit). */
async function livePage(route: Route, url: string): Promise<InertiaPage> {
    const headers = { ...route.request().headers() };
    delete headers['x-inertia-partial-data'];
    delete headers['x-inertia-partial-component'];
    delete headers['x-inertia-partial-except'];
    const response = await route.fetch({ url, method: 'GET', headers, postData: undefined });
    const live = (await response.json()) as InertiaPage;
    for (const key of ['deferredProps', 'mergeProps', 'deepMergeProps', 'prependProps', 'matchPropsOn', 'onceProps']) delete live[key];

    return live;
}

function inertiaJson(route: Route, page: InertiaPage): Promise<void> {
    return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'X-Inertia': 'true', Vary: 'X-Inertia' },
        body: JSON.stringify(page),
    });
}

/**
 * Answers the Inertia visits to `pathname` (and its tab sub-paths, with the
 * key's colon raw or encoded) with `fixtureName`'s page on top of the live
 * app's shared props. A partial reload (the page's poll, its deferred props)
 * gets the page last sent plus `partial`'s props.
 */
async function serve(page: Page, pathname: string, fixtureName: string, partial?: string): Promise<void> {
    const source = fixture(fixtureName);
    const own = ownProps(source);
    const partialProps = partial ? ownProps(fixture(partial)) : {};
    let current: InertiaPage | null = null;
    const deferredKeys = Object.values((source.deferredProps as Record<string, string[]> | undefined) ?? {}).flat();
    const matches = (raw: string) => {
        const decoded = decodeURIComponent(raw);

        return decoded === pathname || decoded.startsWith(`${pathname}/`);
    };

    await page.route(
        (url) => matches(url.pathname),
        async (route) => {
            const request = route.request();
            // The page's own JSON calls (log lines, the service action) are about the fixture's
            // service, which the live machine doesn't have: the real controller answers 404 for it.
            // Answer them like an unported route, which watchConsole reports as an annotation.
            if (!isInertia(request) && request.method() !== 'GET') {
                return route.fulfill({ status: 501, contentType: 'text/plain', body: 'Not served: the service only exists in the fixture' });
            }
            if (!isInertia(request) || request.method() !== 'GET') return route.continue();
            if (request.headers()['x-inertia-partial-data'] && current) {
                // Deferred props come once: answered (empty unless `partial` has them), not deferred again.
                const { deferredProps: _deferred, ...rest } = current;
                void _deferred;
                const deferred = Object.fromEntries(deferredKeys.map((key) => [key, []]));

                return inertiaJson(route, { ...rest, props: { ...current.props, ...deferred, ...partialProps, errors: {} } });
            }
            const live = await livePage(route, new URL(machineUrl, request.url()).toString());
            current = {
                ...live,
                component: source.component,
                url: new URL(request.url()).pathname,
                props: { ...live.props, ...own, errors: {} },
                ...(source.deferredProps ? { deferredProps: source.deferredProps } : {}),
            };

            return inertiaJson(route, current);
        },
    );
}

/** An Inertia visit from the page, once the app has hydrated. */
async function inertiaVisit(page: Page, url: string): Promise<void> {
    type Router = { visit(url: string): void };
    await page.waitForFunction(() => !!(window as unknown as { __inertiaRouter?: Router }).__inertiaRouter);
    await page.evaluate((to) => (window as unknown as { __inertiaRouter: Router }).__inertiaRouter.visit(to), url);
}

/** The page's tab bar (DashTabs, a nav in the page's main area). */
const tabBar = (page: Page) => page.locator('main nav').filter({ hasText: 'Logs' }).first();

test.describe.configure({ mode: 'serial' });

// One sign-in for the whole file (the login throttle allows five a minute).
test.use({ storageState: signedIn });

test.beforeAll(async ({ browser }, info) => {
    fs.mkdirSync(shots, { recursive: true });
    const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await signIn(page);
    await context.storageState({ path: signedIn });
    await context.close();
});

test.beforeEach(async ({ page }, info) => {
    test.skip(info.project.name === 'laravel', 'Fixture data of the PHP probe; the Laravel app serves these pages itself.');
    // Under `next dev`, an edit anywhere in the tree can make Fast Refresh reload or refresh the
    // page, and a full load of these URLs is the 501 text: pass the dev server's HMR messages on,
    // but not the updates and reloads.
    await page.routeWebSocket(/\/_next\/[\w-]*hmr/, (socket) => {
        const server = socket.connectToServer();
        server.onMessage((message) => {
            const text = typeof message === 'string' ? message : message.toString();
            if (/"(type|action)":"(turbopack-message|serverComponentChanges|reloadPage|clientChanges|serverOnlyChanges|addedPage|removedPage)"/.test(text)) return;
            socket.send(message);
        });
    });
});

test('the services list', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await serve(page, '/acme/services', 'index');

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, '/acme/services');
    await page.waitForURL('**/acme/services');

    const table = page.locator('main table').first();
    await expect(table.getByText('nginx', { exact: true }).first()).toBeVisible();
    await expect(table.getByText('postgres', { exact: true }).first()).toBeVisible();
    await shot(page, info, '01-services');

    expect(problems).toEqual([]);
});

test('a container: overview, tabs, actions and the rename dialog', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const base = `${machineUrl}/services/docker:aaa`;
    await serve(page, base, 'container');

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, base);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(tabBar(page).getByText('Overview', { exact: true })).toBeVisible();
    await expect(page.getByText('Domain', { exact: true }).first()).toBeVisible();
    await shot(page, info, '02-container-overview');

    // A tab click writes the tab into the path, with the key's colon as Laravel sends it.
    await tabBar(page).getByText('Logs', { exact: true }).click();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`${base}/logs`);
    await expect(page.getByPlaceholder('Filter lines')).toBeVisible();
    await shot(page, info, '03-container-logs');

    await tabBar(page).getByText('Details', { exact: true }).click();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`${base}/details`);
    await expect(page.getByText('Container config', { exact: true })).toBeVisible();
    await shot(page, info, '04-container-details');

    await page.getByRole('button', { name: 'More actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Edit name and icon' })).toBeVisible();
    await shot(page, info, '05-container-actions');
    await page.getByRole('menuitem', { name: 'Edit name and icon' }).click();
    await expect(page.getByRole('dialog').getByText('Edit service')).toBeVisible();
    await shot(page, info, '06-rename-dialog');
    await page.keyboard.press('Escape');

    expect(problems).toEqual([]);
});

test('a deep link to a tab opens that tab', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const base = `${machineUrl}/services/docker:aaa`;
    await serve(page, base, 'container');

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, `${base}/logs`);
    await expect(page.getByPlaceholder('Filter lines')).toBeVisible();
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(`${base}/logs`);

    expect(problems).toEqual([]);
});

test('a systemd service', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const base = `${machineUrl}/services/systemd:nginx.service`;
    await serve(page, base, 'systemd');

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, base);
    await expect(page.getByRole('heading', { level: 1, name: 'nginx' })).toBeVisible();
    await shot(page, info, '07-systemd-overview');

    expect(problems).toEqual([]);
});

test('the last hour of traffic refreshes more often and shows requests per minute', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const db = new Database(process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '../.results/e2e.sqlite'));
    const original = db.prepare('select id, daemon_version, traffic, traffic_sites from machines where id = ?').get(MACHINE);
    const site = 'nginx.traffic.test';
    const minute = Math.floor(Date.now() / 60_000) * 60;
    try {
        const sites = [{ site, server: 'nginx', names: ['traffic.test'], logs: ['/var/log/nginx/access.log'], timed: true }];
        db.prepare('update machines set daemon_version = ?, traffic = ?, traffic_sites = ? where id = ?')
            .run('0.1.1-pre.48', JSON.stringify({ enabled: true }), JSON.stringify({ sites }), MACHINE);
        const add = db.prepare('insert into traffic_rollups (machine_id, site, bucket, seconds, requests) values (?, ?, ?, 60, ?)');
        add.run(MACHINE, site, minute - 7200, 100);
        add.run(MACHINE, site, minute - 120, 12);

        await page.clock.install();
        await page.goto(`${machineUrl}/services/systemd:nginx.service/traffic?site=${site}`);
        const ranges = page.getByRole('group', { name: 'Time range' });
        const summary = page.getByRole('list', { name: 'Summary' });
        await expect(ranges.getByRole('button', { name: '24h' })).toHaveAttribute('aria-pressed', 'true');
        await expect(summary.getByText('112', { exact: true })).toBeVisible();
        await ranges.getByRole('button', { name: '1h' }).click();
        await expect(summary.getByText('in the last hour')).toBeVisible();
        await expect(summary.getByText('12', { exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Requests per minute' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Bandwidth per minute' })).toBeVisible();

        add.run(MACHINE, site, minute - 60, 3);
        await page.clock.fastForward(15_000);
        await expect(summary.getByText('15', { exact: true })).toBeVisible();
        await ranges.getByRole('button', { name: '24h' }).click();
        await expect(summary.getByText('115', { exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Requests per 15 minutes' })).toBeVisible();

        const polls: string[] = [];
        page.on('request', (request) => {
            if (request.url().includes('/traffic?range=')) polls.push(new URL(request.url()).search);
        });
        await page.clock.fastForward(30_000);
        expect(polls).toEqual([]);
        await page.clock.fastForward(30_000);
        await expect.poll(() => polls).toEqual(['?range=24h']);
        expect(problems).toEqual([]);
    } finally {
        db.prepare('delete from traffic_rollups where machine_id = ? and site = ?').run(MACHINE, site);
        db.prepare('update machines set daemon_version = @daemon_version, traffic = @traffic, traffic_sites = @traffic_sites where id = @id').run(original);
        db.close();
    }
});

test('an app whose first deploy failed: deploys and settings', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const base = `${machineUrl}/services/app:shop`;
    await serve(page, base, 'app', 'app-deferred');

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, base);
    await expect(page.getByRole('heading', { level: 1, name: 'shop' })).toBeVisible();
    await expect(page.getByText('Deploy failed').first()).toBeVisible();
    // A missing app has no overview: it opens on the deploys tab, written into the path.
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`${base}/deploys`);
    await shot(page, info, '08-app-deploys');

    await page.locator('main nav').filter({ hasText: 'Deploys' }).first().getByText('Settings', { exact: true }).click();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`${base}/settings`);
    await shot(page, info, '09-app-settings');

    expect(problems).toEqual([]);
});
