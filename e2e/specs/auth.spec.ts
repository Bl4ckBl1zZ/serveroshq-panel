/**
 * The sign-in pages in a browser: the email first and the password under it, their messages, what a
 * password manager fills in while the password is still closed, and the two-factor step with its
 * recovery code. Signs in as security@example.com (e2e/fixtures.ts), so the login throttle of the
 * user the other specs share is left alone.
 */
import { expect, test } from '@playwright/test';
import { watchConsole } from '../support';
import { SECURITY_USER } from '../users';

test('sign in: the email first, then the password, then the code', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Checks the React port of it.');
    const problems = watchConsole(page, info);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/login', { waitUntil: 'networkidle' });

    const email = page.locator('#email');
    const password = page.locator('#password');
    const submit = page.locator('[data-test="login-button"]');
    const closed = page.locator('[inert] #password');

    // Drawn on the navy, whatever the theme.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to ServerOS');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    await expect(closed).toHaveCount(1);
    await expect(submit).toHaveText('Continue with email');
    await submit.click();
    await expect(page.locator('#email-error')).toHaveText('We need your email address.');
    await email.fill('sam');
    await expect(page.locator('#email-error')).toHaveCount(0);
    await submit.click();
    await expect(page.locator('#email-error')).toHaveText('That doesn’t look like an email address.');
    await expect(email).toBeFocused();

    // Enter opens the password and moves to it.
    await email.fill(SECURITY_USER.email);
    await email.press('Enter');
    await expect(closed).toHaveCount(0);
    await expect(password).toBeFocused();
    await expect(submit).toHaveText('Sign in');
    await submit.click();
    await expect(page.locator('#password-error')).toHaveText('Enter your password.');

    await password.fill('not-the-password');
    await password.press('Enter');
    await expect(page.locator('#email-error')).toHaveText('That email and password don’t match an account.');
    await expect(password).toBeFocused();

    // A password manager fills both fields while the password is closed: it keeps what it filled.
    await page.reload({ waitUntil: 'networkidle' });
    await expect(closed).toHaveCount(1);
    await page.evaluate(
        ([mail, secret]) => {
            for (const [id, value] of [['email', mail], ['password', secret]]) {
                const field = document.getElementById(id) as HTMLInputElement;
                field.value = value;
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.dispatchEvent(new Event('change', { bubbles: true }));
            }
        },
        [SECURITY_USER.email, SECURITY_USER.password],
    );
    await submit.click();
    await expect(submit).toHaveText('Sign in');
    await expect(password).toHaveValue(SECURITY_USER.password);
    await submit.click();
    await page.waitForURL('**/two-factor-challenge');

    // A pasted code is cut down to its six digits.
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText('Enter your code');
    const code = page.locator('#code');
    await code.evaluate((field: HTMLInputElement) => {
        field.focus();
        document.execCommand('insertText', false, '000 000');
    });
    await expect(code).toHaveValue('000000');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.locator('#code-error')).toBeVisible();
    await expect(code).toHaveValue('');

    await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
    await expect(heading).toHaveText('Use a recovery code');
    await expect(page.locator('#recovery_code')).toBeFocused();
    await page.getByRole('button', { name: 'Use your authenticator app instead' }).click();
    await expect(heading).toHaveText('Enter your code');
    await expect(page.locator('#code-error')).toHaveCount(0);

    expect(problems, problems.join('\n')).toEqual([]);
});

test('sign up: name and email, then the password, and back', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Checks the React port of it.');
    const problems = watchConsole(page, info);
    await page.goto('/register', { waitUntil: 'networkidle' });
    const next = page.getByRole('button', { name: 'Continue with email' });
    await next.click();
    await expect(page.getByText('Tell us your name.')).toBeVisible();
    await page.locator('#name').fill('Sam Sample');
    await page.locator('#email').fill('sam@example.com');
    await page.locator('#email').press('Enter');
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.locator('#name')).toBeHidden();
    await page.getByRole('button', { name: 'Back to name and email' }).click();
    await expect(page.locator('#name')).toHaveValue('Sam Sample');
    expect(problems, problems.join('\n')).toEqual([]);
});
