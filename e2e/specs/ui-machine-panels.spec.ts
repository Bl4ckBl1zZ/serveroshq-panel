/**
 * The machine page's tabs and panels (ui-machine-panels).
 *
 * 1. MachineShow's tabs (overview, readme, services, updates, backups,
 *    firewall, access, terminal) against the ported MachineController.
 * 2. workspace/MachineSettings and workspace/SshAccessApproval with data the
 *    e2e database lacks (log rules, a status page with services, a cloud
 *    server, a tailnet, a tunnel, another member's request): the Inertia visit
 *    to their URL is answered with the shared props of the live app plus the
 *    props PHP sends for them (tests/fixtures/ui-machine-panels/*.json,
 *    written by port/oracle/probes/MachinePanelsProbeTest.php). Writes they
 *    make (the autosave PATCH and PUT, approve, the tailnet commands) are caught
 *    and checked, not sent.
 * 3. The same two pages loaded straight from the ported loaders with the e2e
 *    database's web-01 (server render and hydration), next to the Laravel
 *    app's pages. The spec adds an SSH request (id 99) to the e2e database
 *    (E2E_DATABASE, default e2e/.results/e2e.sqlite) and takes it out again. To
 *    shoot the oracle side, serve the Laravel app on a copy of the e2e database
 *    (port/PORTING_GUIDE.md §11) with the same row (SSH_REQUEST below), then
 *    run with ORACLE_URL=... --project=laravel.
 *
 * Fails on console errors, page errors, hydration warnings and "Failed to
 * resolve" messages. Screenshots go to
 * e2e/.results/screenshots/ui-machine-panels/<project>-<step>.png (port/screenshots/ui-machine-panels with ORACLE_URL).
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Page, type Request, type Route, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import type { MachineCloudServer } from '../../src/ui/components/integrations/integrations';
import type { MachineTailnet } from '../../src/ui/components/integrations/tailscale';
import type { TunnelSettingsProps } from '../../src/ui/components/machines/TunnelSettings';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-machine-panels');
const fixtures = path.resolve(import.meta.dirname, '../../tests/fixtures/ui-machine-panels');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-machine-panels.state.json');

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

/** The live MachineShow page object, for its shared props (asked for as an Inertia visit). */
async function livePage(route: Route, url: string): Promise<InertiaPage> {
    const headers = { ...route.request().headers() };
    delete headers['x-inertia-partial-data'];
    delete headers['x-inertia-partial-component'];
    delete headers['x-inertia-partial-except'];
    const response = await route.fetch({ url, method: 'GET', headers, postData: undefined });
    // Only the shared props and the page's flags: MachineShow's deferred `templates` and its
    // merge rules aren't this page's (left in, the client asks for `templates` again and again).
    const live = (await response.json()) as InertiaPage;
    delete live.deferredProps;
    delete live.mergeProps;
    delete live.deepMergeProps;
    delete live.prependProps;
    delete live.matchPropsOn;
    delete live.onceProps;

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

const isInertia = (request: Request): boolean => request.headers()['x-inertia'] === 'true';

const MACHINE = 1;
const machineUrl = `/acme/machines/${MACHINE}`;

/**
 * Answers the Inertia visits to `pathname` (and its sub-paths) with `fixture`'s
 * page on top of the live app's shared props; a partial reload gets `partial`'s
 * props. Returns a getter for the page last sent.
 */
async function serve(
    page: Page,
    pathname: string,
    fixtureName: string,
    { partial, patch }: { partial?: string; patch?: (props: Record<string, unknown>) => Record<string, unknown> } = {},
): Promise<() => InertiaPage | null> {
    const own = ownProps(fixture(fixtureName));
    const partialProps = partial ? ownProps(fixture(partial)) : {};
    let current: InertiaPage | null = null;

    await page.route(
        (url) => url.pathname === pathname || url.pathname.startsWith(`${pathname}/`),
        async (route) => {
            const request = route.request();
            if (!isInertia(request) || request.method() !== 'GET') return route.continue();
            if (request.headers()['x-inertia-partial-data'] && current) {
                return inertiaJson(route, { ...current, props: { ...current.props, ...partialProps, errors: {} } });
            }
            const live = await livePage(route, new URL(machineUrl, request.url()).toString());
            const props = { ...live.props, ...own, workspace: live.props.workspace, errors: {} };
            current = {
                ...live,
                component: fixture(fixtureName).component,
                url: new URL(request.url()).pathname,
                props: patch ? patch(props) : props,
            };

            return inertiaJson(route, current);
        },
    );

    return () => current;
}

/** An Inertia visit from the page, once the app has hydrated (there is no link to an SSH request). */
async function inertiaVisit(page: Page, url: string): Promise<void> {
    type Router = { visit(url: string): void };
    await page.waitForFunction(() => !!(window as unknown as { __inertiaRouter?: Router }).__inertiaRouter);
    await page.evaluate((to) => (window as unknown as { __inertiaRouter: Router }).__inertiaRouter.visit(to), url);
}

/** The machine's tab bar (DashTabs, a nav in the page's main area). */
const tabBar = (page: Page) => page.locator('main nav').filter({ hasText: 'Overview' }).first();

const onLaravel = (info: TestInfo): boolean => info.project.name === 'laravel';

const database = process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '../.results/e2e.sqlite');

/** An SSH request from security@example.com on web-01 (the oracle's copy needs the same row). */
const SSH_REQUEST = `insert or ignore into machine_ssh_access (id, workspace_id, machine_id, user_id, email, name, external, login,
    public_key, key_type, fingerprint, key_comment, state, note, requested_at, created_at, updated_at)
  values (99, 1, 1, 2, 'security@example.com', 'Sam Security', 0, 'serveros',
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp maya@laptop',
    'ssh-ed25519', 'SHA256:/0yqGWgTMB6OHeRdsuaadhD9R0nY0bhZ6qo/LJkfJXU', 'maya@laptop', 'requested',
    'Checking the queue', datetime('now','-2 hours'), datetime('now'), datetime('now'))`;

function onDatabase(sql: string): void {
    const db = new Database(database);
    try {
        db.exec(sql);
    } finally {
        db.close();
    }
}

/** Waits until the Inertia app has hydrated, so a click is a visit, not a full page load. */
async function hydrated(page: Page): Promise<void> {
    if (onLaravel(test.info())) return; // the Vue app doesn't expose its router
    await page.waitForFunction(() => !!(window as unknown as { __inertiaRouter?: unknown }).__inertiaRouter);
}

test.describe.configure({ mode: 'serial' });

// One sign-in for the whole file (the login throttle allows five a minute).
test.use({ storageState: signedIn });

/**
 * The request's page names the person by their account's current name. settings.spec.ts renames
 * security@example.com earlier in a full run, so the fixture's name is put back for this file
 * (the oracle's copy has it) and the renamed one restored after.
 */
let askerName: string | null = null;

function setAskerName(name: string): void {
    const db = new Database(database);
    try {
        db.prepare("update users set name = ? where email = 'security@example.com'").run(name);
    } finally {
        db.close();
    }
}

function readAskerName(): string | null {
    const db = new Database(database, { readonly: true });
    try {
        return (db.prepare("select name from users where email = 'security@example.com'").get() as { name: string } | undefined)?.name ?? null;
    } finally {
        db.close();
    }
}

test.beforeAll(async ({ browser }, info) => {
    fs.mkdirSync(shots, { recursive: true });
    if (!onLaravel(info)) {
        onDatabase(SSH_REQUEST);
        askerName = readAskerName();
        if (askerName !== null && askerName !== 'Sam Security') setAskerName('Sam Security');
    }
    const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await signIn(page);
    await context.storageState({ path: signedIn });
    await context.close();
});

test.afterAll(({}, info) => {
    if (onLaravel(info)) return;
    onDatabase('delete from machine_ssh_access where id = 99');
    if (askerName !== null && askerName !== 'Sam Security') setAskerName(askerName);
});

test('the machine page tabs render', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    const tabs: [string, RegExp][] = [
        ['overview', /Overview/],
        ['readme', /Readme/],
        ['services', /Services/],
        ['system-updates', /Updates/],
        ['backups', /Backups/],
        ['firewall', /Firewall/],
        ['access', /Access/],
        ['terminal', /Terminal/],
    ];
    for (const [index, [tab, name]] of tabs.entries()) {
        await page.goto(`${machineUrl}/${tab}`);
        await expect(page.getByRole('heading', { name: 'web-01' }).first()).toBeVisible();
        await expect(tabBar(page).getByText(name).first()).toBeVisible();
        await shot(page, info, `${String(index + 1).padStart(2, '0')}-tab-${tab}`);
    }

    expect(problems).toEqual([]);
});

test('machine settings: general, autosave and the status page', async ({ page }, info) => {
    test.skip(onLaravel(info), 'Fixture data of the PHP probe; the Laravel side is shot in the e2e-data test below.');
    const problems = watchConsole(page, info);
    const patches: Record<string, unknown>[] = [];
    const puts: Record<string, unknown>[] = [];
    let finishSave!: () => void;
    const delayed = new Promise<void>((resolve) => { finishSave = resolve; });
    const current = await serve(page, `${machineUrl}/settings`, 'machine-settings', {
        partial: 'machine-settings-partial',
        patch: (props) => ({ ...props, machine: { ...(props.machine as Record<string, unknown>), id: MACHINE } }),
    });
    // MachineDetails' autosave (PATCH /machines/{id}): caught, answered with the page.
    await page.route(
        (url) => url.pathname === machineUrl,
        async (route) => {
            const request = route.request();
            if (request.method() !== 'POST' && request.method() !== 'PATCH') return route.continue();
            patches.push(request.postDataJSON() as Record<string, unknown>);
            if (patches.length === 4) await delayed;

            return inertiaJson(route, current()!);
        },
    );

    await page.goto(`${machineUrl}/overview`);
    await hydrated(page);
    await tabBar(page).getByText('Settings', { exact: true }).click();
    await page.waitForURL(`**${machineUrl}/settings`);

    await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where it runs' })).toBeVisible();
    await expect(page.locator('#machine-name')).toHaveValue('web-1');
    await expect(page.getByRole('heading', { name: 'Logs that stay on web-1' })).toBeVisible();
    await expect(page.getByText('password=\\S+')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Traffic' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Daemon' })).toBeVisible();
    // The partial reload on mount filled the collected data in.
    await expect(page.getByText('3 found services')).toBeVisible();
    await shot(page, info, '10-settings-general');

    // The name saves when the field loses focus: one PATCH with the new name.
    await page.locator('#machine-name').fill('web-1-renamed');
    await page.locator('#machine-name').press('Enter');
    await expect.poll(() => patches.length).toBe(1);
    expect(patches[0]).toMatchObject({ name: 'web-1-renamed', environment: 'production', provider: '', region: '' });
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

    // A blur with nothing changed sends nothing.
    await page.locator('#machine-region').focus();
    await page.locator('#machine-region').blur();
    await expect(page.locator('#machine-region')).not.toBeFocused();
    await page.getByRole('button', { name: 'Environment' }).click();
    await expect(page.getByRole('menuitem', { name: 'Staging' })).toBeVisible();
    expect(patches).toHaveLength(1);

    // Picking another environment saves at once.
    await page.getByRole('menuitem', { name: 'Staging' }).click();
    await expect.poll(() => patches.length).toBe(2);
    expect(patches[1]).toMatchObject({ name: 'web-1-renamed', environment: 'staging' });

    // "Type a name…" swaps the provider menu for a field that keeps the focus; Enter saves it.
    await page.getByRole('button', { name: 'Provider' }).click();
    await page.getByRole('menuitem', { name: 'Type a name…' }).click();
    const providerField = page.getByRole('textbox', { name: 'Provider' });
    await expect(providerField).toBeFocused();
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    await expect(providerField).toBeFocused();
    await providerField.fill('Hetzner Cloud');
    await providerField.press('Enter');
    await expect.poll(() => patches.length).toBe(3);
    expect(patches[2]).toMatchObject({ provider: 'Hetzner Cloud' });
    await expect(providerField).toHaveCount(0);

    // A change while a save is on its way waits for it, then goes in one more save.
    await page.locator('#machine-name').fill('web-1-b');
    await page.locator('#machine-name').press('Enter');
    await expect.poll(() => patches.length).toBe(4);
    await page.getByRole('button', { name: 'Environment' }).click();
    await page.getByRole('menuitem', { name: 'Development' }).click();
    await expect(page.getByRole('button', { name: 'Environment' })).toHaveText('Development');
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    expect(patches).toHaveLength(4);
    const queuedSave = page.waitForResponse((response) =>
        new URL(response.url()).pathname === machineUrl &&
        ['POST', 'PATCH'].includes(response.request().method()) &&
        response.request().postDataJSON().environment === 'development',
    );
    finishSave();
    await expect.poll(() => patches.length, { timeout: 5000 }).toBe(5);
    expect(patches[4]).toMatchObject({ name: 'web-1-b', environment: 'development' });
    expect(await (await queuedSave).finished()).toBeNull();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    expect(patches).toHaveLength(5);

    // The remove dialog asks for the name.
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Remove web-1?')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Remove machine' })).toBeDisabled();
    await dialog.locator('#remove-machine').fill('web-1');
    await expect(dialog.getByRole('button', { name: 'Remove machine' })).toBeEnabled();
    await shot(page, info, '11-settings-remove');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The status page settings, in the same page (the URL's last segment).
    await page.getByRole('button', { name: /^Off/ }).click();
    await expect(page).toHaveURL(new RegExp(`${machineUrl}/settings/status$`));
    await expect(page.getByRole('heading', { name: 'Services on the page' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Monitors on the page' })).toBeVisible();
    await shot(page, info, '12-settings-status');

    // Turning it on saves at once: one PUT, the monitors sent with the services.
    await page.route(
        (url) => url.pathname === `${machineUrl}/status-page`,
        async (route) => {
            puts.push(route.request().postDataJSON() as Record<string, unknown>);

            return inertiaJson(route, current()!);
        },
    );
    await page.getByRole('switch', { name: 'Status page on' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toMatchObject({ enabled: true, slug: 'web-1', notice_kind: 'info' });
    expect(puts[0]).not.toHaveProperty('monitors');
    expect((puts[0].services as unknown[]).length).toBe(3);
    await page.getByRole('button', { name: 'All settings' }).click();
    await expect(page).toHaveURL(new RegExp(`${machineUrl}/settings$`));
    await expect(page.getByRole('heading', { name: 'Where it runs' })).toBeVisible();

    // Keep counting through the remove dialog, status update and return navigation.
    expect(patches).toHaveLength(5);
    expect(puts).toHaveLength(1);
    expect(problems).toEqual([]);
});

test('machine settings: the cloud server, Tailscale and tunnel trays', async ({ page }, info) => {
    test.skip(onLaravel(info), 'Needs a connected cloud account, tailnet and tunnel the e2e data has none of.');
    const problems = watchConsole(page, info);
    const cloudServer: MachineCloudServer = {
        integration: { id: 5, provider: 'hetzner', name: 'Hetzner', label: 'Acme Hetzner', status: 'connected' },
        server: {
            id: '123',
            name: 'web-1',
            status: 'running',
            type: 'cx32',
            typeLabel: 'CX32',
            cores: 4,
            memoryGb: 8,
            diskGb: 80,
            location: 'fsn1',
            city: 'Falkenstein',
            country: 'DE',
            ipv4: '203.0.113.20',
            ipv6: null,
            architecture: 'x86',
            createdAt: null,
        },
        syncedAt: null,
        can: ['servers', 'resize', 'snapshots', 'power', 'delete_servers'],
        rules: { powerOff: true, disk: 'optional', down: false, gracefulRestart: true, snapshotsPerServer: true, sizing: 'types' },
        operation: null,
    };
    const tailnet: MachineTailnet = {
        accounts: [{ id: 7, label: 'Acme tailnet', tags: ['tag:server'], failing: false }],
        device: null,
        change: null,
        blocked: 'The daemon on web-1 can’t install packages.',
        installed: null,
        hostname: 'web-1',
    };
    const tunnel: TunnelSettingsProps = {
        supported: true,
        since: 'v0.1.1-pre.30',
        current: { provider: 'cloudflare', tunnel_id: 'abc', state: 'connected', plain_http: true, since: '2026-12-01T10:00:00Z' },
        target: 'abc.cfargotunnel.com',
        changing: null,
    };
    await serve(page, `${machineUrl}/settings`, 'machine-settings', {
        partial: 'machine-settings-partial',
        patch: (props) => ({ ...props, machine: { ...(props.machine as Record<string, unknown>), id: MACHINE }, cloudServer, tailnet, tunnel }),
    });
    let asked = 0;
    await page.route(
        (url) => url.pathname === `${machineUrl}/tailnet/commands`,
        (route) => {
            asked++;

            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ commands: ['curl -fsSL https://tailscale.com/install.sh | sh', 'sudo tailscale up --auth-key=tskey-e2e'], expiresAt: null }) });
        },
    );

    await page.goto(`${machineUrl}/overview`);
    await hydrated(page);
    await tabBar(page).getByText('Settings', { exact: true }).click();
    await page.waitForURL(`**${machineUrl}/settings`);

    await expect(page.getByRole('heading', { name: 'Hetzner server' })).toBeVisible();
    await expect(page.getByText('web-1 · Running')).toBeVisible();
    await expect(page.getByText('CX32 · 4 vCPU · 8 GB · 80 GB')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cloudflare Tunnel' })).toBeVisible();
    await expect(page.getByText('abc.cfargotunnel.com')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tailscale' })).toBeVisible();
    await expect(page.getByText('ServerOS can’t install it right now')).toBeVisible();
    await page.getByRole('heading', { name: 'Hetzner server' }).scrollIntoViewIfNeeded();
    await shot(page, info, '17-settings-trays');

    // The tunnel's token form opens and closes.
    await page.getByRole('button', { name: 'Use another token' }).click();
    await expect(page.getByPlaceholder('eyJhIjoi… or the whole install command')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByPlaceholder('eyJhIjoi… or the whole install command')).toHaveCount(0);

    // Tailscale can't install itself here: the commands to run by hand.
    await page.getByRole('button', { name: 'Show the commands' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Add web-1 to the tailnet yourself')).toBeVisible();
    await expect(dialog.getByText('sudo tailscale up --auth-key=tskey-e2e')).toBeVisible();
    await expect(dialog.getByText('The daemon on web-1 can’t install packages.')).toBeVisible();
    expect(asked).toBe(1);
    await shot(page, info, '18-settings-tailnet-commands');
    await dialog.locator('.dash-button', { hasText: 'Close' }).click();
    await expect(dialog).toHaveCount(0);

    expect(problems).toEqual([]);
});

test('machine settings of web-01, next to the Laravel page', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await page.goto(`${machineUrl}/settings`);
    await hydrated(page);
    await expect(page.getByRole('heading', { name: 'Where it runs' })).toBeVisible();
    await expect(page.getByText('3 found services')).toBeVisible();
    await shot(page, info, '13-settings-web-01');

    await page.getByRole('button', { name: /^Off/ }).click();
    await expect(page.getByRole('heading', { name: 'Services on the page' })).toBeVisible();
    await shot(page, info, '14-settings-web-01-status');

    // The status tab has its own address, rendered by the server too.
    await page.goto(`${machineUrl}/settings/status`);
    await hydrated(page);
    await expect(page.getByRole('heading', { name: 'Services on the page' })).toBeVisible();

    // Dark mode (the appearance follows the system unless the user picked one).
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByRole('button', { name: 'All settings' }).click();
    await expect(page.getByRole('heading', { name: 'Where it runs' })).toBeVisible();
    await shot(page, info, '15-settings-web-01-dark');

    expect(problems).toEqual([]);
});

test('ssh access approval: the owner approves a request', async ({ page }, info) => {
    test.skip(onLaravel(info), 'Approving queues a daemon job; the Laravel side is shot in the e2e-data test below.');
    const problems = watchConsole(page, info);
    const approvalUrl = `${machineUrl}/access/97`;
    let approved = 0;
    const current = await serve(page, approvalUrl, 'ssh-access-approval', {
        patch: (props) => ({
            ...props,
            machine: { ...(props.machine as Record<string, unknown>), id: MACHINE, name: 'web-01' },
            access: { ...(props.access as Record<string, unknown>), id: 97 },
            accessUrl: `${machineUrl}/access`,
        }),
    });
    await page.route(
        (url) => url.pathname === `${approvalUrl}/approve`,
        async (route) => {
            approved++;
            const shown = current()!;
            const access = (shown.props as { access: Record<string, unknown> }).access;

            return inertiaJson(route, { ...shown, props: { ...shown.props, access: { ...access, state: 'adding', decidedBy: 'Test User', decidedAt: new Date().toISOString() } } });
        },
    );

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, approvalUrl);
    await expect(page.getByRole('heading', { name: 'Approve this SSH access?' })).toBeVisible();
    await expect(page.getByText('SHA256:/0yqGWgTMB6OHeRdsu')).toBeVisible();
    await expect(page.getByText('Maya Patel (maya@acme.dev)')).toBeVisible();
    await expect(page.getByText('Checking the queue')).toBeVisible();
    await shot(page, info, '20-ssh-approval');

    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('heading', { name: 'This request was approved' })).toBeVisible();
    await expect(page.getByText('Test User approved it. ServerOS is adding the key.')).toBeVisible();
    expect(approved).toBe(1);
    await shot(page, info, '21-ssh-approved');

    expect(problems).toEqual([]);
});

test('ssh access approval of a request on web-01, next to the Laravel page', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    const approvalUrl = `${machineUrl}/access/99`;
    await page.goto(approvalUrl);
    await hydrated(page);
    await expect(page.getByRole('heading', { name: 'Approve this SSH access?' })).toBeVisible();
    await expect(page.getByText('Sam Security (security@example.com)')).toBeVisible();
    await shot(page, info, '22-ssh-approval-web-01');

    expect(problems).toEqual([]);
});

test('ssh access approval: the person who asked waits', async ({ page }, info) => {
    test.skip(onLaravel(info), 'Fixture data of the PHP probe.');
    const problems = watchConsole(page, info);
    const approvalUrl = `${machineUrl}/access/98`;
    await serve(page, approvalUrl, 'ssh-access-approval-member', {
        patch: (props) => ({
            ...props,
            machine: { ...(props.machine as Record<string, unknown>), id: MACHINE, name: 'web-01' },
            access: { ...(props.access as Record<string, unknown>), id: 98 },
            accessUrl: `${machineUrl}/access`,
        }),
    });

    await page.goto(`${machineUrl}/overview`);
    await inertiaVisit(page, approvalUrl);
    await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    await expect(page.getByText('This is your request.')).toBeVisible();
    await expect(page.getByText('An owner or admin of Acme decides. You get an email either way.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await shot(page, info, '23-ssh-waiting');

    expect(problems).toEqual([]);
});
