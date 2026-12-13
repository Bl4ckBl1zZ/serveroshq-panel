/**
 * Laravel Pulse's dashboard at /admin/pulse (the React page that replaces the Livewire one):
 * staff sign in through two-factor and see every card with the rows e2e/pulseData.ts wrote,
 * switch the period and sort a card; someone who is not staff is refused.
 *
 * Writes the data into E2E_DATABASE (default e2e/.results/e2e.sqlite) first. Fails on console
 * errors, page errors and hydration warnings. Screenshots: e2e/.results/screenshots/pulse/<project>-<step>.png (port/screenshots/pulse with ORACLE_URL).
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shotsDir, watchConsole } from '../support';
import { PULSE_ADMIN, PULSE_MEMBER } from '../users';

const root = path.resolve(import.meta.dirname, '../..');
const shots = shotsDir('pulse');
const database = process.env.E2E_DATABASE ?? path.resolve(root, 'e2e/.results/e2e.sqlite');

/** RFC 6238 code for a base32 secret (SHA-1, 6 digits, 30 seconds). */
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

async function shot(page: Page, info: TestInfo, step: string): Promise<void> {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: path.join(shots, `${info.project.name}-${step}.png`), fullPage: true, style: 'nextjs-portal{display:none}' });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
    test.setTimeout(300_000);
    execFileSync(process.execPath, ['--import', 'tsx', 'e2e/pulseData.ts'], { cwd: root, env: { ...process.env, DB_DATABASE: database }, stdio: 'inherit' });
});

test('staff see the Pulse cards, switch the period and sort a card', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Needs the e2e pulse rows, which only the Next database has.');
    test.setTimeout(240_000);
    // Keep the avatar request local on offline runners.
    await page.route('https://gravatar.com/avatar/**', (route) => route.fulfill({ path: path.join(root, 'public/favicon-local.png') }));
    const problems = watchConsole(page, info);

    await page.goto('/login');
    await page.locator('#email').fill(PULSE_ADMIN.email);
    await page.locator('#password').fill(PULSE_ADMIN.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/two-factor-challenge');
    await page.locator('#otp').click();
    await page.keyboard.type(totp(PULSE_ADMIN.totpSecret));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((url) => !/two-factor-challenge|login/.test(url.pathname));

    await page.goto('/admin/pulse');
    await expect(page).toHaveTitle('Pulse · ServerOS admin');
    await expect(page.getByRole('heading', { name: 'Pulse', level: 1 })).toBeVisible();
    for (const card of ['Application Usage', 'Queues', 'Cache', 'Slow Queries', 'Exceptions', 'Slow Requests', 'Slow Jobs', 'Slow Outgoing Requests']) {
        await expect(page.getByRole('region', { name: card, exact: true })).toBeVisible();
    }
    const servers = page.getByRole('region', { name: 'Servers' });
    await expect(servers.getByText('e2e-web')).toBeVisible();
    await expect(servers.getByText('37%')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Exceptions' }).getByText('App\\Exceptions\\E2eBoom')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Slow Requests', exact: true }).getByText('/e2e/slower')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Slow Jobs' }).getByText('App\\Jobs\\E2eSlowJob')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Slow Outgoing Requests' }).getByText('https://api.example.com/e2e')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Application Usage' }).getByText('Pat Pulse')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Cache' }).getByText('flags')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Slow Requests', exact: true }).getByText('1000ms threshold, past hour')).toBeVisible();
    await shot(page, info, '01-dashboard');

    // The slowest first; sorted by count, the route seen twice leads.
    const firstRoute = () => page.getByRole('region', { name: 'Slow Requests', exact: true }).locator('tbody tr').first();
    await expect(firstRoute()).toContainText('/e2e/slower');
    await page.locator('#select-slow-requests-order-by').selectOption('count');
    await page.waitForURL(/slow-requests=count/);
    await expect(firstRoute()).toContainText('/e2e/slower');

    await page.getByRole('navigation', { name: 'Period' }).getByRole('link', { name: '24h' }).click();
    await page.waitForURL(/period=24_hours/);
    expect(new URL(page.url()).searchParams.get('slow-requests')).toBe('count');
    await expect(page.getByRole('region', { name: 'Exceptions' }).getByText('past 24 hours')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Period' }).getByRole('link', { name: '24h' })).toHaveAttribute('aria-current', 'page');
    await shot(page, info, '02-period-24h');

    // The cards refresh every 5 seconds with partial reloads.
    const poll = await page.waitForResponse((r) => new URL(r.url()).pathname === '/admin/pulse' && r.request().headers()['x-inertia-partial-data'] !== undefined, { timeout: 15_000 });
    expect(poll.status()).toBe(200);

    expect(problems).toEqual([]);
});

test('people who are not staff are refused', async ({ page }, info) => {
    test.skip(info.project.name !== 'next', 'Signs in as a user e2e/pulseData.ts wrote.');
    await page.goto('/login');
    await page.locator('#email').fill(PULSE_MEMBER.email);
    await page.locator('#password').fill(PULSE_MEMBER.password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !/login/.test(url.pathname));
    const response = await page.goto('/admin/pulse');
    expect(response?.status()).toBe(403);
});
