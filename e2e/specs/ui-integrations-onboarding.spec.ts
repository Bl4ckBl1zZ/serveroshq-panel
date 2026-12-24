/**
 * The onboarding and help pages (ui-integrations-onboarding) whose loaders are
 * ported: Help, the setup guide and its MCP dialog, a shared theme, the welcome
 * of a new workspace, the integrations list and its connect dialog, the Slack
 * link page and the error page. IntegrationShow, workspaces/Index and
 * install/Install are ported as React pages but their controllers aren't yet
 * (see port/STUBS.md), so they aren't driven here.
 *
 * The spec adds its own rows to the e2e database (a theme share, a Slack
 * integration and a workspace that hasn't been through the welcome yet) and
 * removes them afterwards. E2E_DATABASE points at that file when the server
 * doesn't use e2e/serve.mjs's default.
 *
 * Fails on console errors, page errors, hydration warnings and "Failed to
 * resolve" messages. Screenshots go to
 * e2e/.results/screenshots/ui-integrations-onboarding/<project>-<step>.png (port/screenshots/ui-integrations-onboarding with ORACLE_URL).
 */
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-integrations-onboarding');
const database = process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '../.results/e2e.sqlite');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-integrations-onboarding.state.json');

const THEME_TOKEN = 'e2etheme01';
const WELCOME_SLUG = 'gamma';
const SLACK_LABEL = 'Acme Slack';
const SLACK_FINGERPRINT = 'e2e-slack';

const THEME_CSS = [
    'html:root {',
    '  --ds-accent: #3361ff;',
    '  --ds-canvas: #f6f6f6;',
    '  --ds-surface: #ffffff;',
    '}',
    'html.dark {',
    '  --ds-accent: #6b8cff;',
    '  --ds-canvas: #101010;',
    '  --ds-surface: #181818;',
    '}',
].join('\n');

const sqlTime = (date: Date): string => date.toISOString().slice(0, 19).replace('T', ' ');

/** test@example.com's MCP terms acceptance before the spec, put back afterwards. */
let mcpAcceptedBefore: string | null = null;

/** A theme share, a Slack integration on acme, and a workspace of test@example.com with no onboarded_at. */
function seed(): void {
    const db = new Database(database);
    try {
        const stamp = sqlTime(new Date());
        const owner = db.prepare('select id, mcp_terms_accepted_at from users where email = ?').get(MAIN_USER.email) as { id: number; mcp_terms_accepted_at: string | null };
        mcpAcceptedBefore = owner.mcp_terms_accepted_at;
        db.prepare('update users set mcp_terms_accepted_at = null where id = ?').run(owner.id);
        const acme = db.prepare("select id from workspaces where slug = 'acme'").get() as { id: number };
        db.prepare('insert or ignore into theme_shares (token, workspace_id, user_id, name, css, imports, created_at, updated_at) values (?, ?, ?, ?, ?, 0, ?, ?)').run(
            THEME_TOKEN,
            acme.id,
            owner.id,
            'Harbour',
            THEME_CSS,
            stamp,
            stamp,
        );
        db.prepare(
            "insert or ignore into integrations (workspace_id, provider, label, credentials, fingerprint, meta, status, created_by, created_at, updated_at) values (?, 'slack', ?, 'e2e', ?, ?, 'connected', ?, ?, ?)",
        ).run(acme.id, SLACK_LABEL, SLACK_FINGERPRINT, JSON.stringify({ team: 'Acme' }), owner.id, stamp, stamp);
        db.prepare('insert or ignore into workspaces (owner_id, name, slug, created_at, updated_at, trial_ends_at, onboarded_at) values (?, ?, ?, ?, ?, ?, null)').run(
            owner.id,
            'Gamma',
            WELCOME_SLUG,
            stamp,
            stamp,
            sqlTime(new Date(Date.now() + 14 * 86400_000)),
        );
        const gamma = db.prepare('select id from workspaces where slug = ?').get(WELCOME_SLUG) as { id: number };
        db.prepare('update workspaces set onboarded_at = null where id = ?').run(gamma.id);
        db.prepare("insert or ignore into user_workspace (workspace_id, user_id, role, created_at, updated_at) values (?, ?, 'owner', ?, ?)").run(gamma.id, owner.id, stamp, stamp);
    } finally {
        db.close();
    }
}

/** Takes the spec's rows out again, so the specs after it see the seeded data only. */
function unseed(): void {
    const db = new Database(database);
    try {
        db.pragma('foreign_keys = ON');
        db.prepare('update users set mcp_terms_accepted_at = ? where email = ?').run(mcpAcceptedBefore, MAIN_USER.email);
        db.prepare('delete from theme_shares where token = ?').run(THEME_TOKEN);
        db.prepare("delete from integrations where provider = 'slack' and fingerprint = ?").run(SLACK_FINGERPRINT);
        const gamma = db.prepare('select id from workspaces where slug = ?').get(WELCOME_SLUG) as { id: number } | undefined;
        if (gamma) {
            db.prepare('delete from user_workspace where workspace_id = ?').run(gamma.id);
            db.prepare('delete from workspace_visits where workspace_id = ?').run(gamma.id);
            db.prepare('delete from workspaces where id = ?').run(gamma.id);
        }
    } finally {
        db.close();
    }
}

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    // `next dev` puts its badge over the sidebar's avatar; the Laravel shots have none.
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`), style: 'nextjs-portal{display:none}' });
}

/** Waits for a dialog's open animation, so the screenshot shows it settled. */
async function settle(dialog: Locator): Promise<void> {
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
}

async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

test.describe.configure({ mode: 'serial' });

// One sign-in for the whole file (the login throttle allows five a minute).
test.use({ storageState: signedIn });

test.beforeAll(async ({ browser }, info) => {
    seed();
    const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await signIn(page);
    await context.storageState({ path: signedIn });
    await context.close();
});

test.afterAll(() => {
    unseed();
});

test('help and the setup guide render, and the MCP dialog opens', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await page.goto('/acme/help');
    await expect(page.getByRole('heading', { name: 'Help' })).toBeVisible();
    await shot(page, info, '01-help');

    await page.goto('/acme/setup');
    await expect(page.getByRole('heading', { name: 'Setup guide' })).toBeVisible();
    await shot(page, info, '02-setup-guide');

    // McpDialog: the terms step, then accept and move on to the setup step.
    await page.getByRole('button', { name: /MCP/ }).first().click();
    const dialog = page.getByRole('dialog');
    await settle(dialog);
    await expect(dialog.getByText('It acts as you')).toBeVisible();
    await shot(page, info, '09-mcp-terms');
    await dialog.getByText('I understand MCP is experimental').click();
    await dialog.getByRole('button', { name: 'Accept and continue' }).click();
    await expect(dialog.getByText('Server URL')).toBeVisible();
    await settle(dialog);
    await shot(page, info, '10-mcp-setup');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    expect(problems).toEqual([]);
});

test('the integrations list, its connect dialog and the Slack link page render', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await page.goto('/acme/integrations');
    await expect(page.getByText(SLACK_LABEL).first()).toBeVisible();
    await shot(page, info, '07-integrations');

    // ConnectDialog for a token provider.
    await page.getByRole('button', { name: 'Connect Cloudflare', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await settle(dialog);
    await expect(dialog.getByText('Connect Cloudflare')).toBeVisible();
    await shot(page, info, '11-connect-cloudflare');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    const db = new Database(database, { readonly: true });
    const slack = db.prepare('select id from integrations where fingerprint = ?').get(SLACK_FINGERPRINT) as { id: number };
    db.close();

    // A token nobody issued: the page says the link ran out.
    await page.goto(`/acme/integrations/${slack.id}/slack/link/${'e2e0'.repeat(10)}`);
    await expect(page.getByText('This link has run out')).toBeVisible();
    await shot(page, info, '08-slack-link-expired');

    expect(problems).toEqual([]);
});

test('a shared theme shows its preview', async ({ browser, page }, info) => {
    const problems = watchConsole(page, info);

    // Signed out: the page offers to sign in.
    const guest = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: info.project.use.viewport, storageState: { cookies: [], origins: [] } });
    const guestPage = await guest.newPage();
    const guestProblems = watchConsole(guestPage, info);
    await guestPage.goto(`/themes/${THEME_TOKEN}`);
    await expect(guestPage.getByText('Harbour').first()).toBeVisible();
    await shot(guestPage, info, '03-theme-signed-out');
    await guest.close();
    expect(guestProblems).toEqual([]);

    await page.goto(`/themes/${THEME_TOKEN}`);
    await expect(page.getByText('Harbour').first()).toBeVisible();
    await shot(page, info, '04-theme-signed-in');

    expect(problems).toEqual([]);
});

test('a new workspace starts with the welcome', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    // An onboarded workspace goes home instead.
    await page.goto('/acme/welcome');
    await expect(page).not.toHaveURL(/\/acme\/welcome/);

    await page.goto(`/${WELCOME_SLUG}/welcome`);
    await expect(page).toHaveURL(new RegExp(`/${WELCOME_SLUG}/welcome`));
    const next = page.getByRole('button', { name: 'Continue' });
    await expect(page.getByText('Step 1 of 3')).toBeVisible();
    // Drawn on the navy, whatever the dashboard's theme.
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shot(page, info, '05-welcome');

    // It says what's still to answer, one at a time.
    await next.click();
    await expect(page.locator('main').getByRole('alert')).toHaveText('Choose what you’re running.');
    await page.getByText('My own apps and sites').click();
    await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /My own apps and sites/ })).toBeChecked();
    await next.click();
    await expect(page.locator('main').getByRole('alert')).toHaveText('Choose how many servers.');
    await page.getByText('2–5', { exact: true }).click();
    await next.click();
    await expect(page.locator('main').getByRole('alert')).toHaveText('Choose who’ll use it.');
    await page.getByText('Just me', { exact: true }).click();
    await shot(page, info, '12-welcome-answered');
    await next.click();

    // The e2e server can't make install commands (DAEMON_INSTALL_READY), so the page is told it can
    // and a stubbed daemon connects.
    await page.route(`**/${WELCOME_SLUG}/welcome/control`, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, props: { ...body.props, canConnect: true } } });
    });
    let status = { state: 'waiting', machineName: null as string | null, services: 0, discovery: true };
    await page.route(/\/machines\/connect$/, (route) =>
        route.fulfill({
            json: { command: "curl -fsSL https://panel.example/install.sh | sudo sh -s -- --token='e2e-token'", enrolmentId: 1, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
        }),
    );
    await page.route(/\/machines\/connect\/1(\/|$)/, (route) => route.fulfill({ json: status }));

    await expect(page.getByRole('heading', { name: 'What should ServerOS do?' })).toBeVisible();
    await expect(page.getByText('Step 2 of 3')).toBeVisible();
    await page.getByRole('switch', { name: /Error reports/ }).click();
    await shot(page, info, '13-welcome-control');
    await next.click();

    // The last step follows the first server as it connects and its services are found.
    await expect(page.getByRole('heading', { name: 'Connect your first server' })).toBeVisible();
    await expect(page.getByText('Step 3 of 3')).toBeVisible();
    await expect(page.getByText(/Works once · 1[45]:\d\d left/)).toBeVisible();
    await expect(page.getByText('Waiting for your server')).toBeVisible();
    await expect(page.getByRole('button', { name: 'I’ll do this later' })).toBeVisible();
    await shot(page, info, '14-welcome-connect');
    status = { ...status, state: 'connected', machineName: 'web-01' };
    await expect(page.getByText('web-01 is connected')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Finding what’s running')).toBeVisible();
    status = { ...status, state: 'discovered', services: 6 };
    await expect(page.getByText('Found 6 services')).toBeVisible({ timeout: 10_000 });
    await shot(page, info, '15-welcome-connected');

    await page.getByRole('button', { name: 'Open dashboard' }).click();
    await expect(page).toHaveURL(new RegExp(`/${WELCOME_SLUG}$`));

    expect(problems).toEqual([]);
});

test('a missing page shows the error page', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    const response = await page.goto('/acme/no-such-page-here');
    expect(response?.status()).toBe(404);
    await expect(page.getByText('404').first()).toBeVisible();
    await shot(page, info, '06-not-found');

    // The 404 document itself is logged as a failed resource; nothing else may be.
    expect(problems.filter((line) => !/status of 404/.test(line))).toEqual([]);
});
