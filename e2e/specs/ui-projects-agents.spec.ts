/**
 * Projects, agents, code and workflows (ui-projects-agents).
 *
 * 1. workspace/Projects from the ported ProjectController (server render and hydration).
 * 2. Agents, AgentTaskShow, Workflows, WorkflowEditor and the code pages from fixtures
 *    (AgentTaskController isn't ported; the others were written against fixtures first):
 *    the Inertia visit to their URL is answered with the live app's shared props plus
 *    the props PHP sends (tests/fixtures/ui-projects-agents/*.json, written by
 *    port/oracle/probes/ProjectsAgentsProbeTest.php). Writes are caught, not sent.
 *
 * On the Laravel side (ORACLE_URL=... --project=laravel, PORTING_GUIDE §11, on a copy of
 * the e2e database) the same fixtures are put into the page the server sends: its
 * `<script data-page="app">` gets the fixture's component and props.
 *
 * 3. Workflows, a workflow and the code pages from their ported loaders, full page loads.
 *
 * Fails on console errors, page errors, hydration warnings and "Failed to resolve"
 * messages. Screenshots go to e2e/.results/screenshots/ui-projects-agents/<project>-<step>.png (port/screenshots/ui-projects-agents with ORACLE_URL).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type Request, type Route, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-projects-agents');
const fixtures = path.resolve(import.meta.dirname, '../../tests/fixtures/ui-projects-agents');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-projects-agents.state.json');

type InertiaPage = { component: string; props: Record<string, unknown>; url: string; version: string | null; [key: string]: unknown };

function fixture(name: string): InertiaPage {
    return JSON.parse(fs.readFileSync(path.join(fixtures, `${name}.json`), 'utf8')) as InertiaPage;
}

/** The props a page adds to the shared ones. */
function ownProps(page: InertiaPage): Record<string, unknown> {
    const shared = new Set((page.sharedProps as string[] | undefined) ?? []);

    return Object.fromEntries(Object.entries(page.props).filter(([key]) => !shared.has(key)));
}

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    // The layout's loading skeleton (a visit that took a while) fades out over the page.
    await expect(page.locator('main > .absolute.inset-0.z-10')).toHaveCount(0);
    // `next dev` puts its badge over the sidebar's avatar; the Laravel shots have none.
    await page.screenshot({ animations: 'disabled', path: path.join(shots, `${info.project.name}-${step}.png`), style: 'nextjs-portal{display:none}' });
}

async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

const liveUrl = '/acme/projects';
const isInertia = (request: Request): boolean => request.headers()['x-inertia'] === 'true';
const onLaravel = (info: TestInfo): boolean => info.project.name === 'laravel';

/** A live page object, for the shared props (asked for as an Inertia visit). */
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
 * Answers the Inertia visits to `pathname` with `fixtureName`'s page on top of the
 * live app's shared props (the live workspace kept). A partial reload (the page's
 * poll) gets the page last sent. Returns the requests that weren't GETs.
 */
/** The page object a serve() sent last: what a caught write is answered with (Laravel's redirect back). */
let lastSent: InertiaPage | null = null;

async function serve(page: Page, pathname: string, fixtureName: string): Promise<{ method: string; url: string; body: unknown }[]> {
    const source = fixture(fixtureName);
    const own = ownProps(source);
    let current: InertiaPage | null = null;
    const writes: { method: string; url: string; body: unknown }[] = [];

    await page.route(
        (url) => url.pathname === pathname,
        async (route) => {
            const request = route.request();
            if (request.method() !== 'GET') {
                writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() as unknown });
                const back = current ?? lastSent;
                if (back) return inertiaJson(route, back);

                return route.abort();
            }
            if (!isInertia(request)) {
                if (request.resourceType() !== 'document' || !onLaravel(test.info())) return route.continue();
                // The Laravel app: a live page's HTML with the fixture's page in its data-page script.
                const response = await route.fetch({ url: new URL(liveUrl, request.url()).toString() });
                const html = await response.text();
                const pattern = /(<script data-page="app" type="application\/json">)([\s\S]*?)(<\/script>)/;
                const found = pattern.exec(html);
                if (!found) return route.continue();
                const live = JSON.parse(found[2]) as InertiaPage;
                for (const key of ['deferredProps', 'mergeProps', 'deepMergeProps', 'prependProps', 'matchPropsOn', 'onceProps']) delete live[key];
                current = {
                    ...live,
                    component: source.component,
                    url: new URL(request.url()).pathname,
                    props: { ...live.props, ...own, workspace: live.props.workspace, errors: {} },
                };
                lastSent = current;
                const json = JSON.stringify(current).replace(/</g, '\\u003c');

                return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html.replace(pattern, (_m, open: string, _body: string, close: string) => `${open}${json}${close}`) });
            }
            if (request.headers()['x-inertia-partial-data'] && current) {
                return inertiaJson(route, { ...current, props: { ...current.props, errors: {} } });
            }
            const live = await livePage(route, new URL(liveUrl, request.url()).toString());
            current = {
                ...live,
                component: source.component,
                url: new URL(request.url()).pathname,
                props: { ...live.props, ...own, workspace: live.props.workspace, errors: {} },
            };
            lastSent = current;

            return inertiaJson(route, current);
        },
    );

    return writes;
}

/** An Inertia visit from the page, once the app has hydrated. */
async function inertiaVisit(page: Page, url: string): Promise<void> {
    type Router = { visit(url: string): void };
    await page.waitForFunction(() => !!(window as unknown as { __inertiaRouter?: Router }).__inertiaRouter);
    await page.evaluate((to) => (window as unknown as { __inertiaRouter: Router }).__inertiaRouter.visit(to), url);
}

/** Opens a fixture page: an Inertia visit from a live page (Next), or the page itself (Laravel, see serve()). */
async function open(page: Page, url: string): Promise<void> {
    if (onLaravel(test.info())) {
        await page.goto(url);

        return;
    }
    if (!page.url().startsWith('http')) await page.goto(liveUrl);
    await inertiaVisit(page, url);
    await page.waitForURL(`**${url}`);
}

async function hydrated(page: Page): Promise<void> {
    await page.waitForFunction(() => !!(window as unknown as { __inertiaRouter?: unknown }).__inertiaRouter);
}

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

test.beforeEach(async ({ page }) => {
    // Under `next dev`, an edit anywhere in the tree can make Fast Refresh reload the page, and a
    // full load of a fixture URL is the 501 text: pass the HMR messages on, not the updates.
    await page.routeWebSocket(/\/_next\/[\w-]*hmr/, (socket) => {
        const server = socket.connectToServer();
        server.onMessage((message) => {
            const text = typeof message === 'string' ? message : message.toString();
            if (/"(type|action)":"(turbopack-message|serverComponentChanges|reloadPage|clientChanges|serverOnlyChanges|addedPage|removedPage)"/.test(text)) return;
            socket.send(message);
        });
    });
});

/** Console problems from this domain's pages (the Ask AI panel's /assistant requests belong to another port). */
function own(problems: string[]): string[] {
    return problems.filter((p) => !/\/assistant\//.test(p));
}

test('projects: the empty list from the ported loader', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await page.goto(liveUrl);
    await expect(page.getByRole('heading', { name: 'Put an app and its services together' })).toBeVisible();
    if (!onLaravel(info)) await hydrated(page);
    await shot(page, info, '01-projects-empty');

    // "New project" opens the dialog.
    await page.getByRole('button', { name: 'New project' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    await shot(page, info, '02-projects-new');
    await page.keyboard.press('Escape');

    expect(own(problems)).toEqual([]);
});

test('projects: the table, a filter and a project', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const shopUrl = fixture('project-show').url;
    await serve(page, '/acme/projects', 'projects');
    await serve(page, shopUrl, 'project-show');

    await open(page, '/acme/projects');

    const table = page.locator('main table').first();
    await expect(table.getByText('Shop', { exact: true })).toBeVisible();
    await expect(table.getByText('Blog', { exact: true })).toBeVisible();
    await shot(page, info, '03-projects');

    await table.getByText('Shop', { exact: true }).click();
    await page.waitForURL(`**${shopUrl}`);
    await expect(page.getByText('web', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('db', { exact: true }).first()).toBeVisible();
    await shot(page, info, '04-project-show');

    expect(own(problems)).toEqual([]);
});

test('agents: the tasks, a starter and the composer', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const writes = await serve(page, '/acme/agents', 'agents');
    const fixes = await serve(page, '/acme/fixes', 'agents');

    await open(page, '/acme/agents');

    await expect(page.getByRole('region', { name: 'New task' })).toBeVisible();
    const tasks = page.getByRole('region', { name: 'Tasks', exact: true });
    await expect(tasks.getByText('Fix the coupon total at checkout.')).toBeVisible();
    await shot(page, info, '10-agents');

    // The pills filter the tasks.
    await tasks.getByRole('button', { name: /^Done/ }).click();
    await expect(tasks.getByText('Nothing matches.')).toBeVisible();
    await tasks.getByRole('button', { name: /^All/ }).click();
    await expect(tasks.getByText('Fix the coupon total at checkout.')).toBeVisible();

    // A starter fills the prompt, ready to finish.
    await page.getByRole('button', { name: 'Add tests' }).click();
    await expect(page.locator('#agent-prompt')).toHaveValue('Add tests for ');
    await expect(page.locator('#agent-prompt')).toBeFocused();

    // The machine chip names the box with an agent container.
    await expect(page.getByRole('button', { name: /web-1/ }).first()).toBeVisible();

    // Server mode, then send: one POST to fixes with the machine.
    await page.getByRole('button', { name: /Server/ }).first().click();
    await page.locator('#agent-prompt').fill('Disk fills up');
    await page.locator('#agent-prompt').press('Enter');
    // The server agent goes to Fixes with the machine and the note; nothing is posted to /agents.
    await expect.poll(() => fixes.length).toBe(1);
    expect(fixes[0]).toMatchObject({ method: 'POST', body: { machine: 1, note: 'Disk fills up' } });
    expect(writes).toEqual([]);
    await shot(page, info, '11-agents-server');

    expect(own(problems)).toEqual([]);
});

test('an agent task', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await serve(page, '/acme/agents/1', 'agent-task');

    await open(page, '/acme/agents/1');

    await expect(page.getByRole('heading', { name: 'Fix the coupon total at checkout.' })).toBeVisible();
    // The first agent that's working is the one shown.
    await expect(page.getByRole('region', { name: 'Agent 1' })).toBeVisible();
    await expect(page.getByText('2 agents are working')).toBeVisible();
    await shot(page, info, '20-agent-task');

    // The agent menu switches threads.
    await page.getByRole('button', { name: 'Agents on this task' }).click();
    await page.getByRole('menuitem', { name: /Agent 2/ }).click();
    await expect(page.getByRole('region', { name: 'Agent 2' })).toBeVisible();
    await expect(page).toHaveURL(/agent=2/);

    expect(own(problems)).toEqual([]);
});

test('workflows: the empty page offers templates', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const writes = await serve(page, '/acme/workflows', 'workflows-empty');

    await open(page, '/acme/workflows');

    await expect(page.getByRole('heading', { name: 'Automate what you do by hand' })).toBeVisible();
    await page.getByRole('button', { name: 'Developers', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Developers', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await shot(page, info, '30-workflows-empty');

    // Picking a template posts it.
    await page.locator('main ul button').first().click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toMatchObject({ template: expect.any(String) });

    expect(own(problems)).toEqual([]);
});

test('workflows: the table', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await serve(page, '/acme/workflows', 'workflows');

    await open(page, '/acme/workflows');

    const table = page.locator('main table').first();
    await expect(table.getByText('Restart shop')).toBeVisible();
    await expect(table.getByText('Active')).toBeVisible();
    await shot(page, info, '31-workflows');

    // The search filters the rows.
    await page.getByPlaceholder('Search workflows').fill('nothing like it');
    await expect(page.getByText('Nothing matches.')).toBeVisible();

    expect(own(problems)).toEqual([]);
});

test('workflow editor: canvas, inspector, add, drag, undo, list view', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const writes = await serve(page, '/acme/workflows/1', 'workflow-editor');

    await page.goto(liveUrl);
    await page.evaluate(() => localStorage.removeItem('serveros:workflow-view'));
    await open(page, '/acme/workflows/1');

    const canvas = page.getByRole('application', { name: 'Workflow canvas' });
    // A slow CI runner can take a while to hydrate the editor.
    await expect(canvas).toBeVisible({ timeout: 15_000 });
    const cards = canvas.locator('[data-node]');
    await expect(cards).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Last run' })).toBeVisible();
    await shot(page, info, '40-workflow-editor');

    // Open a step: the inspector shows its settings.
    await canvas.locator('[data-node="alert"]').dblclick();
    const inspector = page.locator('.wf-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector.getByText('Subject')).toBeVisible();
    await shot(page, info, '41-workflow-inspector');
    await inspector.getByRole('button', { name: 'Close step panel' }).click();
    await expect(inspector).toHaveCount(0);

    // Add a step from the picker: a fourth node, and the save button wakes up.
    const picker = page.getByRole('complementary', { name: 'What happens next?' });
    await picker.getByRole('button', { name: /Wait/ }).click();
    await picker.getByRole('button', { name: /Wait a few minutes|Wait/ }).last().click();
    await expect(cards).toHaveCount(4);
    await expect(page.getByText('Unsaved changes')).toBeVisible();
    await page.locator('.wf-inspector').getByRole('button', { name: 'Close step panel' }).click();
    // The panel is gone before the drag, so nothing closing over the canvas takes the pointer.
    await expect(inspector).toHaveCount(0);

    // Drag a node, then undo twice: back to the three saved steps where they were.
    const restart = canvas.locator('[data-node="restart"]');
    const before = await restart.evaluate((el) => (el as HTMLElement).style.translate);
    // Adding a step pans the canvas to it: wait for the node to stop moving, then press where the node itself is on top.
    const grip = await restart.evaluate(async (el) => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        let last = '';
        for (let still = 0, tries = 0; still < 5 && tries < 300; tries++) {
            await frame();
            const now = JSON.stringify(el.getBoundingClientRect());
            still = now === last ? still + 1 : 0;
            last = now;
        }
        const r = el.getBoundingClientRect();
        for (const fy of [0.3, 0.5, 0.7, 0.15, 0.85]) {
            for (const fx of [0.3, 0.5, 0.7, 0.15, 0.85]) {
                const x = r.left + r.width * fx;
                const y = r.top + r.height * fy;
                const hit = document.elementFromPoint(x, y);
                if (hit && el.contains(hit) && !hit.closest('button, input, a, [data-port]')) return { x, y };
            }
        }
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { x: -1, y: -1, covered: hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 80)}` : 'nothing' };
    });
    expect(grip.x, `the restart node is covered by ${'covered' in grip ? grip.covered : ''}`).toBeGreaterThanOrEqual(0);
    await page.mouse.move(grip.x, grip.y, { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(grip.x + 100, grip.y + 50, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => restart.evaluate((el) => (el as HTMLElement).style.translate)).not.toBe(before);
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await page.keyboard.press('Control+z');
    await expect.poll(() => restart.evaluate((el) => (el as HTMLElement).style.translate)).toBe(before);
    await page.keyboard.press('Control+z');
    await expect(cards).toHaveCount(3);
    await shot(page, info, '42-workflow-undone');

    // The list view shows the same steps.
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Show as a list' }).click();
    await expect(page.getByRole('button', { name: /When/ }).first()).toBeVisible();
    await expect(page.getByText('Restart a service').first()).toBeVisible();
    await expect(page.getByText('Not connected, so these never run.', { exact: false })).toBeVisible();
    await shot(page, info, '43-workflow-list');
    await page.evaluate(() => localStorage.removeItem('serveros:workflow-view'));

    // No action in this journey should send the graph.
    expect(writes).toEqual([]);

    expect(own(problems)).toEqual([]);
});

test('code: the files, setting it up, and reviewing changes', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await serve(page, '/acme/code', 'code');
    await serve(page, '/acme/code/setup', 'code-setup');
    await serve(page, '/acme/code/changes', 'code-changes');

    await open(page, '/acme/code');
    await expect(page.locator('main')).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    await shot(page, info, '50-code');

    await open(page, '/acme/code/setup');
    await page.waitForLoadState('networkidle').catch(() => {});
    await shot(page, info, '51-code-setup');

    await open(page, '/acme/code/changes');
    await page.waitForLoadState('networkidle').catch(() => {});
    await shot(page, info, '52-code-changes');

    expect(own(problems)).toEqual([]);
});

// Workflows, WorkflowEditor and the code pages have their loaders now: load each from the
// server (server render and hydration) rather than by a client visit. Next only, since it
// writes a workflow to the e2e database.
test('live loaders: workflows, a workflow and code load from the server', async ({ page }, info) => {
    test.skip(onLaravel(info), 'writes to the database');
    const problems = watchConsole(page, info);

    await page.goto('/acme/workflows');
    await expect(page.locator('main')).toBeVisible();
    const template = page.locator('main ul button').first();
    if (await template.isVisible()) {
        await template.click();
        await page.waitForURL(/\/acme\/workflows\/\d+/);
    } else {
        await page.locator('main table a').first().click();
        await page.waitForURL(/\/acme\/workflows\/\d+/);
    }

    // The editor itself, loaded from the server.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();

    for (const url of ['/acme/code', '/acme/code/setup', '/acme/code/changes']) {
        await page.goto(url);
        await expect(page.locator('main')).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
    }

    expect(own(problems)).toEqual([]);
});
