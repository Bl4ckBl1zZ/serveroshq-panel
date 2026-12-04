/**
 * The settings forms that write: profile save, password change, two-factor
 * off, passkey remove and "sign out everywhere else". Runs as
 * security@example.com (e2e/fixtures.ts), who signs in through the
 * two-factor challenge. Next only: the oracle's database has no such user.
 */
import crypto from 'node:crypto';
import { expect, test, type Page, type Response } from '@playwright/test';
import { openSecurity, shot, watchConsole } from '../support';
import { SECURITY_USER } from '../users';

const NEW_PASSWORD = 'Plain-Text-Battery-42';

/** RFC 6238 code for a base32 secret (SHA-1, 6 digits, 30 seconds), as Google2FA checks it. */
function totp(secret: string, at = Date.now()): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const c of secret.replace(/=+$/, '')) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
    const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
    const hmac = crypto.createHmac('sha1', key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0xf;
    return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The write a form sends (a spoofed POST or a real PUT/PATCH/DELETE), not the GET Inertia follows the redirect with. */
function writeTo(page: Page, pathname: string): Promise<Response> {
    return page.waitForResponse((r) => new URL(r.url()).pathname === pathname && r.request().method() !== 'GET');
}

test.describe.configure({ mode: 'serial' });

test('settings writes: profile, sessions, passkey, two-factor, password', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Needs the e2e fixtures user, which only the Next database has.');
    const problems = watchConsole(page, info);

    // Sign in through the two-factor challenge.
    await page.goto('/login');
    await page.locator('#email').fill(SECURITY_USER.email);
    await page.locator('#password').fill(SECURITY_USER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/two-factor-challenge');
    await page.locator('#otp').click();
    await page.keyboard.type(totp(SECURITY_USER.totpSecret));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((url) => !/two-factor-challenge|login/.test(url.pathname));

    // Profile: the form posts /settings/profile?_method=PATCH.
    await page.goto('/settings/profile');
    await page.locator('#name').fill('Sam Changed');
    const profile = writeTo(page, '/settings/profile');
    await page.locator('[data-test="update-profile-button"]').click();
    expect((await profile).status()).toBeLessThan(400);
    await page.reload();
    await expect(page.locator('#name')).toHaveValue('Sam Changed');
    await shot(page, info, '20-profile-saved');

    await openSecurity(page, SECURITY_USER.password);

    // Sign out everywhere else: the seeded iPhone session goes.
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(1);
    const others = writeTo(page, '/settings/sessions');
    await page.getByRole('button', { name: 'Sign out everywhere else' }).click();
    expect((await others).status()).toBeLessThan(400);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    await expect(page.getByText('This device')).toBeVisible();

    // Remove the passkey.
    await expect(page.getByText(SECURITY_USER.passkey, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: `Remove ${SECURITY_USER.passkey}`, exact: true }).click();
    await shot(page, info, '21-passkey-remove');
    await page.getByRole('button', { name: 'Remove passkey' }).click();
    await expect(page.getByText(SECURITY_USER.passkey, { exact: true })).toHaveCount(0);

    // Two-factor off, with the recovery code (the TOTP code was just used to sign in).
    await page.getByPlaceholder('Code from your app or a recovery code').fill(SECURITY_USER.recoveryCode);
    const twoFactor = writeTo(page, '/user/two-factor-authentication');
    await page.getByRole('button', { name: 'Turn off' }).click();
    expect((await twoFactor).status()).toBeLessThan(400);
    await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();

    // Password change: the form posts /settings/password?_method=PUT.
    await page.locator('#current_password').fill(SECURITY_USER.password);
    await page.locator('#password').fill(NEW_PASSWORD);
    await page.locator('#password_confirmation').fill(NEW_PASSWORD);
    const password = writeTo(page, '/settings/password');
    await page.getByRole('button', { name: 'Save changes' }).click();
    expect((await password).status()).toBeLessThan(400);
    await expect(page.locator('#current_password')).toHaveValue('');
    await shot(page, info, '22-security-saved');

    // The new password signs in, with no code asked for now.
    await page.context().clearCookies();
    await page.goto('/login');
    await page.locator('#email').fill(SECURITY_USER.email);
    await page.locator('#password').fill(NEW_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
    expect(new URL(page.url()).pathname).not.toContain('two-factor-challenge');

    expect(problems).toEqual([]);
});
