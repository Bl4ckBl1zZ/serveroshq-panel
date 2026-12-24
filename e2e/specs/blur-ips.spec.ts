/**
 * Settings › Profile › Blur IP addresses, on the real pages: turning it on blurs an IP in a
 * field and in text without a hydration warning, the server's HTML is covered until the
 * addresses are found, Back to a page from before keeps it on, and turning it off clears it.
 */
import { expect, test, type Page } from '@playwright/test';
import { watchConsole } from '../support';
import { MAIN_USER } from '../users';

const blurred = (page: Page) =>
    page.evaluate(() => [...(CSS.highlights.get('blurred-ip') ?? [])].map((range) => (range.startContainer as Text).data.slice(range.startOffset, range.endOffset)));

test('blurring IP addresses: on, reloaded, back, off', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Checks the React port of it.');
    const problems = watchConsole(page, info);
    const html = page.locator('html');

    await page.goto('/login');
    await page.locator('#email').fill(MAIN_USER.email);
    await page.locator('#password').fill(MAIN_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname !== '/login');

    // A name with an address in it: in the profile's field, and in text on the dashboard (the account menu).
    await page.goto('/acme/settings/profile');
    const name = page.locator('#name');
    const was = await name.inputValue();
    const toggle = page.getByRole('switch', { name: 'Blur IP addresses' });
    await expect(toggle).toBeVisible();
    const save = async (value: string) => {
        await name.fill(value);
        const saved = page.waitForResponse((r) => new URL(r.url()).pathname === '/settings/profile' && r.request().method() !== 'GET');
        await name.press('Enter');
        expect((await saved).status()).toBeLessThan(400);
    };
    await save('Box 203.0.113.7');

    try {
        await expect(html).not.toHaveAttribute('data-blur-ips');
        const put = page.waitForResponse((r) => new URL(r.url()).pathname === '/settings/profile/blur-ips');
        await toggle.click();
        await expect(html).toHaveAttribute('data-blur-ips', '');
        await expect(name).toHaveAttribute('data-blur-ip', '');
        expect((await put).status()).toBeLessThan(400);

        // Back to what this tab kept from before it was on, and forward again.
        await page.evaluate(() => (window as unknown as { __inertiaRouter: { visit(url: string): void } }).__inertiaRouter.visit('/acme/settings/tags'));
        await page.waitForURL('**/acme/settings/tags');
        await page.goBack();
        await expect(name).toBeVisible();
        await expect(html).toHaveAttribute('data-blur-ips', '');

        // A full load: covered in the server's HTML, then found.
        const response = await page.reload();
        expect(await response!.text()).toContain('data-blur-ips="waiting"');
        await expect(html).toHaveAttribute('data-blur-ips', '');
        await expect(name).toHaveAttribute('data-blur-ip', '');
        await expect(toggle).toHaveAttribute('aria-checked', 'true');

        await page.goto('/acme');
        await expect(html).toHaveAttribute('data-blur-ips', '');
        expect(await blurred(page)).toContain('203.0.113.7');

        await page.goto('/acme/settings/profile');
        await expect(html).toHaveAttribute('data-blur-ips', '');

        await toggle.click();
        await expect(html).not.toHaveAttribute('data-blur-ips');
        await expect(name).not.toHaveAttribute('data-blur-ip');
        expect(await blurred(page)).toEqual([]);
        await page.waitForLoadState('networkidle');
    } finally {
        await save(was);
    }
    expect(problems).toEqual([]);
});
