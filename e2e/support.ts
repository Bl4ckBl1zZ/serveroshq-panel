/** Shared helpers for the e2e specs. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Appearance } from '../src/appearance';

/**
 * Where a spec keeps its screenshots: port/screenshots/<name> on a run against the Laravel app
 * (ORACLE_URL, the port's side-by-side record), e2e/.results/screenshots/<name> otherwise, so a
 * plain `npm run e2e` leaves the files in port/ as they are.
 */
export function shotsDir(name: string): string {
    return process.env.ORACLE_URL ? path.resolve(import.meta.dirname, '../port/screenshots', name) : path.resolve(import.meta.dirname, '.results/screenshots', name);
}

export const shots = shotsDir('slice');

/**
 * Fills the sign-in form, ready to submit: the email, then "Continue with email" to open the password
 * under it, and the password. It tries again until the password is open, since a click before the
 * page has hydrated submits the plain form and reloads it. (The Laravel app shows both fields at once.)
 */
export async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
    const closed = page.locator('[inert] #password');
    await expect(async () => {
        await page.locator('#email').fill(email);
        if (await closed.count()) await page.locator('button[type="submit"]').click();
        await expect(closed).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.locator('#password').fill(password);
}

/** Appearance is saved per account. Restore System before other specs emulate the OS theme. */
export async function setAppearance(page: Page, value: Appearance): Promise<void> {
    const next = test.info().project.name === 'next';
    await page.goto('/settings/appearance');
    if (next) {
        await page.waitForFunction(() => '__inertiaRouter' in window && window.history.state?.page?.component === 'settings/Appearance');
    }
    const labels = { light: 'Light', dark: 'Dark', system: 'System' };
    await page.getByRole('button', { name: labels[value], exact: true }).click();
    await page.waitForFunction((mode) => localStorage.getItem('appearance') === mode, value);
    if (next) {
        await page.waitForFunction((mode) => window.history.state?.page?.props?.auth?.user?.appearance === mode, value);
    }
}

/**
 * Console output that is not a defect in the port:
 * - React's DevTools hint;
 * - 409 from a sign-in or sign-out: Inertia's external redirect (X-Inertia-Location), which Laravel answers the same way;
 * - 501 from a route whose controller isn't ported yet (the dispatcher's contract); reported as an annotation instead.
 */
const IGNORED = [/Download the React DevTools/i, /status of 409 \(Conflict\)/];
const NOT_PORTED = /status of 501 \(Not Implemented\)/;

/**
 * The workspace shell asks /{workspace}/assistant/models on every full page load, and that route
 * is `throttle:30,1` per user (as in Laravel). The specs load pages faster than that as the same
 * user, so whether a 429 lands depended on timing. Each test starts with that route's counters
 * cleared in the e2e server's cache (CACHE_STORE=database), keyed as ThrottlePerRoute keys them:
 * sha1(user id)|sha1(route name).
 */
export function resetAssistantModelsThrottle(): void {
    const database = process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '.results/e2e.sqlite');
    if (!fs.existsSync(database)) return;
    const route = crypto.createHash('sha1').update('workspace.assistant.models').digest('hex');
    const db = new Database(database);
    try {
        db.pragma('busy_timeout = 5000');
        db.prepare('delete from cache where key like ?').run(`%|${route}%`);
    } finally {
        db.close();
    }
}

/** Collects console errors, page errors, hydration warnings and "Failed to resolve" messages. */
export function watchConsole(page: Page, info: TestInfo): string[] {
    resetAssistantModelsThrottle();
    const problems: string[] = [];
    page.on('console', (msg) => {
        const text = msg.text();
        if (IGNORED.some((re) => re.test(text))) return;
        if (NOT_PORTED.test(text)) {
            info.annotations.push({ type: 'not ported', description: `${msg.location().url || page.url()}: ${text}` });
            return;
        }
        if (msg.type() === 'error' || /hydrat|Failed to resolve|unique "key"/i.test(text)) problems.push(`[${msg.type()}] ${text}${msg.location().url ? ` (${msg.location().url})` : ''}`);
    });
    page.on('pageerror', (err) => problems.push(`[pageerror] ${err.message}`));
    return problems;
}

export async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`) });
}

/** Security sits behind password confirmation (RequirePasswordIfSet): confirm when asked, then wait for the page. */
export async function openSecurity(page: Page, password: string): Promise<void> {
    await page.goto('/settings/security');
    if (new URL(page.url()).pathname === '/user/confirm-password') {
        await page.locator('#password').fill(password);
        await page.locator('[data-test="confirm-password-button"]').click();
        await page.waitForURL('**/settings/security');
    }
    await page.getByText('Signed-in devices').waitFor();
}
