/**
 * The ported slice, end to end: sign in, the machines table, a machine,
 * settings, dark mode, sign out. Fails on console errors, page errors,
 * hydration warnings and "Failed to resolve" messages. Saves a screenshot
 * per step to e2e/.results/screenshots/slice/<project>-<step>.png (port/screenshots/slice with ORACLE_URL).
 */
import { expect, test, type Page } from '@playwright/test';
import { openSecurity, setAppearance, shot, watchConsole } from '../support';
import { MAIN_USER } from '../users';

async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

test.describe.configure({ mode: 'serial' });

test('sign in, machines, a machine, settings, dark mode, sign out', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await page.goto('/login');
    await expect(page.locator('#email')).toBeVisible();
    await shot(page, info, '01-login');

    await signIn(page);

    await page.goto('/acme/machines');
    const table = page.locator('table');
    await expect(table).toBeVisible();
    for (const name of ['web-01', 'web-02', 'db-01', 'worker-01']) await expect(table.getByText(name, { exact: true })).toBeVisible();
    await shot(page, info, '02-machines');

    await table.getByText('web-01', { exact: true }).click();
    await page.waitForURL(/\/acme\/machines\/\d+/);
    await expect(page.getByText('web-01').first()).toBeVisible();
    await shot(page, info, '03-machine');

    await page.goto('/settings/profile');
    await expect(page.locator('#name')).toHaveValue('Test User');
    await shot(page, info, '04-settings-profile');

    await openSecurity(page, MAIN_USER.password);
    await shot(page, info, '05-settings-security');

    await setAppearance(page, 'dark');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shot(page, info, '06-settings-appearance-dark');
    await page.goto('/acme/machines');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shot(page, info, '07-machines-dark');
    await page.goto('/acme/machines/1');
    await shot(page, info, '08-machine-dark');
    await setAppearance(page, 'light');
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await setAppearance(page, 'system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    await page.goto('/acme/machines');
    // Let the lazily loaded assistant panel fetch its models before the session ends.
    await page.waitForLoadState('networkidle');
    await page.locator('[data-test="workspace-user-menu"]:visible, [data-test="sidebar-menu-button"]:visible').first().click();
    await page.locator('[data-test="logout-button"]').click();
    await page.waitForURL((url) => url.pathname === '/' || url.pathname.startsWith('/login'));
    await page.goto('/acme/machines');
    await expect(page).toHaveURL(/\/login/);
    await shot(page, info, '09-signed-out');

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});

test('every machine tab opens without console problems', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await signIn(page);
    await page.goto('/acme/machines/1');
    const tabs = ['Readme', 'Services', 'Updates', 'Backups', 'Firewall', 'Access', 'Terminal', 'Overview'];
    for (const [i, name] of tabs.entries()) {
        const tab = page.locator('button.group').filter({ has: page.getByText(name, { exact: true }) }).first();
        await tab.click();
        await expect(tab).toHaveAttribute('aria-current', 'page');
        await shot(page, info, `${String(11 + i).padStart(2, '0')}-machine-${name.toLowerCase()}`);
    }
    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});

test('unknown pages render the ported error page with a 404', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Next only');
    const problems = watchConsole(page, info);
    const res = await page.goto('/no/such/page');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page doesn’t exist');
    await shot(page, info, '10-not-found');
    // The browser logs the document's own 404; anything else is a problem.
    const others = problems.filter((p) => !(p.includes('status of 404 (Not Found)') && p.endsWith('/no/such/page)')));
    expect(others, others.join('\n')).toEqual([]);
});

test('page loads set the XSRF-TOKEN cookie', async ({ page, context }, info) => {
    test.skip(info.project.name !== 'next', 'Next only');
    await page.goto('/login');
    const cookies = await context.cookies();
    expect(cookies.map((c) => c.name)).toEqual(expect.arrayContaining(['XSRF-TOKEN', 'serveros-session']));
});
