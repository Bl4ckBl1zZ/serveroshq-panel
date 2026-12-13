/**
 * The workspace settings pages (ui-settings) whose loaders are ported: tags
 * (the new tag dialog and a real create), API keys (opening the new key
 * dialog), and members, theme, security, appearance and the community license
 * (rendered, key parts visible), in light and dark mode. Fails on console errors, page
 * errors, hydration warnings and "Failed to resolve" messages. Screenshots go
 * to e2e/.results/screenshots/ui-settings/<project>-<step>.png (port/screenshots/ui-settings with ORACLE_URL).
 *
 * General, Profile, Domains, Log storage, Machine policies, Status page,
 * GitHub app and MCP are ported and registered too, but their controllers
 * answer 501 until their domains port them (port/STUBS.md).
 */
import path from 'node:path';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { MAIN_USER } from '../users';

const shots = shotsDir('ui-settings');
const signedIn = path.resolve(import.meta.dirname, '../.results/ui-settings.state.json');

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`), fullPage: true });
}

async function settled(dialog: Locator): Promise<void> {
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
}

async function signIn(page: Page): Promise<void> {
    // The login throttle (five a minute) can still be spent by the specs before this one in a
    // full run: on a 429, wait out its Retry-After and sign in again.
    for (let attempt = 0; ; attempt++) {
        await page.goto('/login');
        await page.locator('#email').fill(MAIN_USER.email);
        await page.locator('#password').fill(MAIN_USER.password);
        const answer = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/login');
        await page.locator('button[type="submit"]').click();
        const response = await answer;
        if (response.status() === 429 && attempt < 2) {
            const wait = Number(response.headers()['retry-after'] ?? '60');
            await page.waitForTimeout((Number.isFinite(wait) ? wait + 1 : 61) * 1000);
            continue;
        }
        await page.waitForURL((url) => !url.pathname.startsWith('/login'));
        return;
    }
}

/** Some settings pages sit behind password confirmation: confirm when asked. */
async function open(page: Page, slug: string): Promise<void> {
    await page.goto(`/acme/settings/${slug}`);
    if (new URL(page.url()).pathname === '/user/confirm-password') {
        await page.locator('#password').fill(MAIN_USER.password);
        await page.getByRole('button', { name: 'Confirm password' }).click();
        await page.waitForURL(`**/acme/settings/${slug}`);
    }
}

async function setAppearance(page: Page, value: 'light' | 'dark'): Promise<void> {
    await page.goto('/settings/appearance');
    // The server-rendered buttons can be visible while their click handlers are still downloading.
    if (test.info().project.name === 'next') {
        await page.waitForFunction(() => '__inertiaRouter' in window && window.history.state?.page?.component === 'settings/Appearance');
    }
    await page.getByRole('button', { name: value === 'dark' ? 'Dark' : 'Light', exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('appearance'))).toBe(value);
}

test.describe.configure({ mode: 'serial' });

// One sign-in for the whole file: the login throttle allows five a minute, and the
// other specs in the run sign in too.
test.use({ storageState: signedIn });

test.beforeAll(async ({ browser }, info) => {
    info.setTimeout(200_000); // room for one wait on the login throttle
    const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await signIn(page);
    await context.storageState({ path: signedIn });
    await context.close();
});

test('tags: the new tag dialog makes a tag', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await open(page, 'tags');
    await expect(page.getByRole('heading', { name: 'Tags' }).first()).toBeVisible();
    await shot(page, info, '01-tags');

    await page.getByRole('button', { name: 'New tag' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await settled(dialog);
    // A fresh name each run, so a rerun against the same database doesn't hit "taken".
    const name = `team:e2e-${Date.now().toString(36)}`;
    await dialog.locator('#tag-name').fill(name);
    await expect(dialog.getByText('Scoped: something can have one team tag at most.')).toBeVisible();
    await dialog.getByRole('radio').nth(2).click();
    await dialog.locator('#tag-description').fill('Made by the settings spec');
    await shot(page, info, '02-tags-new');
    await dialog.getByRole('button', { name: 'Create tag' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('table').getByText(name).first()).toBeVisible();
    await shot(page, info, '03-tags-created');

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});

test('api: keys table and the new key dialog', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await open(page, 'api');
    await expect(page.getByText('REST API').first()).toBeVisible();
    await expect(page.getByLabel('Base URL')).toBeVisible();
    await shot(page, info, '04-api');

    await page.getByRole('button', { name: /New API key/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await settled(dialog);
    await expect(dialog.getByRole('radiogroup', { name: 'What the key may do' })).toBeVisible();
    await shot(page, info, '05-api-new-key');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});

test('members, theme, security, appearance and license render', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await open(page, 'members');
    await expect(page.getByText('Invite people', { exact: true })).toBeVisible();
    await expect(page.getByText('Email address', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send invite' })).toBeVisible();
    await shot(page, info, '06-members');

    await open(page, 'theme');
    await expect(page.getByRole('group', { name: 'Templates' })).toBeVisible();
    await shot(page, info, '07-theme');

    await open(page, 'security');
    await expect(page.getByText('Workspace security', { exact: true })).toBeVisible();
    await shot(page, info, '08-security');

    await open(page, 'appearance');
    await expect(page.locator('#appearance')).toBeVisible();
    await shot(page, info, '09-appearance');

    await open(page, 'license');
    await expect(page.getByText('Paid features', { exact: true })).toBeVisible();
    await shot(page, info, '10-license');

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});

test('settings pages in dark mode', async ({ page }, info) => {
    const problems = watchConsole(page, info);

    await setAppearance(page, 'dark');
    for (const [step, slug] of [
        ['11-tags-dark', 'tags'],
        ['12-api-dark', 'api'],
        ['13-members-dark', 'members'],
        ['14-theme-dark', 'theme'],
    ] as const) {
        await open(page, slug);
        await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        await shot(page, info, step);
    }
    await setAppearance(page, 'light');

    if (info.project.name === 'next') expect(problems, problems.join('\n')).toEqual([]);
});
