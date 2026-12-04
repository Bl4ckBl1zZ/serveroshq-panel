/**
 * The shared components (ui-shared) on the pages that use them today: the
 * machines table with its filter pills, and a machine's services tab (the
 * services table, its rows and filter pills, the "New group" dialog), in light
 * and dark mode. e2e/fixtures.ts gives web-01 a discovery scan with three
 * services. Fails on console errors, page errors, hydration warnings and
 * "Failed to resolve" messages. Screenshots go to
 * e2e/.results/screenshots/ui-shared/<project>-<step>.png (port/screenshots/ui-shared with ORACLE_URL).
 */
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-shared');

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`) });
}

async function signIn(page: Page): Promise<void> {
    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

async function setAppearance(page: Page, value: 'light' | 'dark'): Promise<void> {
    await page.goto('/settings/appearance');
    await page.getByRole('button', { name: value === 'dark' ? 'Dark' : 'Light', exact: true }).click();
}

test.describe.configure({ mode: 'serial' });

test('the services table filters, searches and opens the group dialog', async ({ page }, info) => {
    const problems = watchConsole(page, info);
    await signIn(page);

    await page.goto('/acme/machines');
    await expect(page.locator('table')).toBeVisible();
    await shot(page, info, '01-machines');

    await page.goto('/acme/machines/1/services');
    const table = page.getByRole('table', { name: 'Services' });
    const rows = table.getByText(/^(nginx|shop-db|certbot)$/);
    await expect(rows).toHaveCount(3);
    await shot(page, info, '02-services');

    // Filter pills: "Stopped" leaves only certbot.
    await page.getByRole('button', { name: /^Stopped/ }).click();
    await expect(table.getByText('certbot', { exact: true })).toBeVisible();
    await expect(table.getByText('nginx', { exact: true })).toHaveCount(0);
    await shot(page, info, '03-services-stopped');
    await page.getByRole('button', { name: /^All/ }).click();

    // Search narrows the rows.
    await page.getByPlaceholder('Search services').fill('shop');
    await expect(table.getByText('shop-db', { exact: true })).toBeVisible();
    await expect(table.getByText('certbot', { exact: true })).toHaveCount(0);
    await page.getByPlaceholder('Search services').fill('');

    // GroupDialog.
    await page.getByRole('button', { name: 'New group' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    await page.waitForTimeout(300);
    await shot(page, info, '04-new-group');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await setAppearance(page, 'dark');
    await page.goto('/acme/machines/1/services');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(rows).toHaveCount(3);
    await shot(page, info, '05-services-dark');
    await setAppearance(page, 'light');

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});
