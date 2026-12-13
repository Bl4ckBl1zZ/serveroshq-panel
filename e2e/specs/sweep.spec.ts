/**
 * The browser sweep: every page route of port/manifest/pages.json (e2e/sweep/pages.ts), every
 * tab and the main dialogs, as the user each page is for, in light and dark.
 *
 * On Next each visit fails on console errors, page errors, hydration warnings, "Failed to
 * resolve" messages and answers of 500 or more, and checks the page rendered the component the
 * manifest names. The write flows at the end create, edit and delete through the UI and check
 * the result.
 *
 * With SWEEP_ORACLE_URL (the Laravel app on a copy of the same database, PORTING_GUIDE §11)
 * each visit also loads the page from Laravel, right after Next, and writes a side-by-side
 * image (Next | Laravel | diff) to port/screenshots/sweep/<edition>/<slug>-<theme>.png, plus
 * the pixel diff and both apps' problems to port/screenshots/sweep/<edition>/results.json.
 *
 *   npm run build && npm run e2e -- specs/sweep.spec.ts
 *   E2E_PORT=3451 E2E_DATABASE=<next db> SWEEP_ORACLE_URL=http://localhost:3452 \
 *     SWEEP_ORACLE_DATABASE=<oracle db> npm run e2e -- specs/sweep.spec.ts
 *
 * SWEEP_EDITION=cloud runs the cloud visits (both servers started with SERVEROS_EDITION=cloud and
 * DASHBOARD_DOMAIN=localhost, or workspaces live on cloud.localhost). SWEEP_FRESH_URL and
 * SWEEP_FRESH_ORACLE_URL name a pair on an empty migrated database, for the installer. Both
 * servers in the sweep ran with SERVEROS_AGENTS=true, DAEMON_INSTALL_READY=true and GROQ_API_KEY
 * empty (no AI calls); the Laravel one with CACHE_STORE=array, QUEUE_CONNECTION=sync.
 * The rows come from e2e/observabilityData.ts and e2e/sweepData.ts, written into both
 * databases before the visits (SWEEP_SEED=0 skips that when the files are seeded already).
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { expect, test, type Browser, type BrowserContext, type Page, type Request, type Response } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { remove as removeObservability, seed as seedObservability } from '../observabilityData';
import { remove as removeSweep, SWEEP } from '../sweepData';
import { visits, type Edition, type SweepUser, type Visit } from '../sweep/pages';

const edition = (process.env.SWEEP_EDITION ?? 'self-hosted') as Edition;
const oracle = process.env.SWEEP_ORACLE_URL?.replace(/\/$/, '');
const nextDatabase = process.env.E2E_DATABASE ?? path.resolve(import.meta.dirname, '../.results/e2e.sqlite');
const oracleDatabase = process.env.SWEEP_ORACLE_DATABASE;
// Only a run against the oracle writes the comparison in port/; a Next-only run (npm run e2e)
// keeps its shots in e2e/.results, so it never overwrites the side-by-side images.
const out = oracle ? path.resolve(import.meta.dirname, '../../port/screenshots/sweep', edition) : path.resolve(import.meta.dirname, '../.results/sweep', edition);
const resultsFile = path.join(out, 'results.json');
const only = process.env.SWEEP_ONLY ? new RegExp(process.env.SWEEP_ONLY) : null;

type App = 'next' | 'laravel';
type Theme = 'light' | 'dark';

interface Shot {
    component: string | null;
    url: string;
    status: number | null;
    problems: string[];
    file: string;
    /** The page's visible text, one trimmed line each. */
    text: string[];
    dark: boolean;
}

interface Result {
    slug: string;
    url: string;
    as: SweepUser;
    component: string;
    next: Partial<Record<Theme | 'dialog', Omit<Shot, 'file' | 'text'>>>;
    laravel: Partial<Record<Theme | 'dialog', Omit<Shot, 'file' | 'text'>>>;
    diff: Partial<Record<Theme | 'dialog', number>>;
    /** Lines only one app shows (light theme): what differs in content, not in pixels. */
    onlyNext?: string[];
    onlyLaravel?: string[];
}

/** The tallest a shot gets (a long page is compared down to here). */
const MAX_HEIGHT = 4000;

const IGNORED = [/Download the React DevTools/i, /status of 409 \(Conflict\)/, /Download the Vue Devtools/i, /\[vite\]/];

const USERS: Record<Exclude<SweepUser, 'guest'>, { email: string; password: string }> = {
    owner: SWEEP.owner,
    admin: SWEEP.admin,
    member: SWEEP.member,
    staff: SWEEP.staff,
    unverified: SWEEP.unverified,
    joiner: SWEEP.joiner,
    google: SWEEP.google,
    invitee: SWEEP.invitee,
    newbie: SWEEP.newbie,
    twoFactor: SWEEP.twoFactor,
    sso: SWEEP.sso,
};

const contexts = new Map<string, BrowserContext>();

let modelRequests = 0;

function stamp(ms: number): string {
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Keeps the online machines online (a machine is offline 60 s after it was last seen). */
function touch(): void {
    for (const file of [nextDatabase, oracleDatabase]) {
        if (!file || !fs.existsSync(file)) continue;
        const db = new Database(file);
        try {
            db.pragma('busy_timeout = 5000');
            db.prepare('update machines set last_seen_at = ?, telemetry_ts = ? where id in (?, ?)').run(
                stamp(Date.now()),
                Math.floor(Date.now() / 1000) - 5,
                SWEEP.machines.online,
                SWEEP.machines.maintenance,
            );
        } finally {
            db.close();
        }
    }
}

/** The pair on an empty database, for the installer (it 404s once someone has signed up). */
const freshNext = process.env.SWEEP_FRESH_URL?.replace(/\/$/, '');
const freshOracle = process.env.SWEEP_FRESH_ORACLE_URL?.replace(/\/$/, '');

function baseOf(app: App, fresh = false): string {
    if (fresh) return (app === 'next' ? freshNext : freshOracle) as string;
    return app === 'next' ? `http://localhost:${process.env.E2E_PORT ?? '3399'}` : (oracle as string);
}

async function signIn(page: Page, user: { email: string; password: string }): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        await page.goto('/login');
        await page.locator('#email').fill(user.email);
        await page.locator('#password').fill(user.password);
        const answer = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/login');
        await page.locator('button[type="submit"]').click();
        const response = await answer;
        if (response.status() === 429 && attempt < 3) {
            const wait = Number(response.headers()['retry-after'] ?? '60');
            await page.waitForTimeout((Number.isFinite(wait) ? wait + 1 : 61) * 1000);
            continue;
        }
        break;
    }
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
}

/** A signed-in context per app and user (the two-factor user gets a fresh one each time). */
async function contextFor(browser: Browser, app: App, as: SweepUser, fresh = false): Promise<BrowserContext> {
    const key = `${app}:${as}:${fresh}`;
    const cached = contexts.get(key);
    if (cached && as !== 'twoFactor') return cached;
    await cached?.close();
    const context = await browser.newContext({ baseURL: baseOf(app, fresh), viewport: { width: 1440, height: 900 }, storageState: { cookies: [], origins: [] } });
    if (app === 'next' && as !== 'guest') {
        context.on('request', (request) => {
            if (new URL(request.url()).pathname.endsWith('/assistant/models')) modelRequests++;
        });
    }
    if (as !== 'guest') {
        const page = await context.newPage();
        await signIn(page, USERS[as]);
        await page.close();
    }
    contexts.set(key, context);
    return context;
}

/** Console and network problems on one page. */
function watch(page: Page): string[] {
    const problems: string[] = [];
    page.on('console', (msg) => {
        const text = msg.text();
        if (IGNORED.some((re) => re.test(text))) return;
        if (msg.type() === 'error' || /hydrat|Failed to resolve|unique "key"/i.test(text)) problems.push(`[${msg.type()}] ${text}${msg.location().url ? ` (${msg.location().url})` : ''}`);
    });
    page.on('pageerror', (err) => problems.push(`[pageerror] ${err.message}`));
    page.on('response', (response: Response) => {
        if (response.status() >= 500) problems.push(`[${response.status()}] ${response.request().method()} ${response.url()}`);
    });
    page.on('requestfailed', (request) => {
        const failure = request.failure()?.errorText ?? '';
        if (/ERR_ABORTED/.test(failure)) return; // a visit that replaced another
        problems.push(`[failed] ${request.method()} ${request.url()} ${failure}`);
    });
    return problems;
}

async function painted(page: Page): Promise<void> {
    await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
}

async function component(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        // Inertia keeps the current page in the history entry; the first page's script may be gone after hydration.
        const fromHistory = (window.history.state as { page?: { component?: string } } | null)?.page?.component;
        if (typeof fromHistory === 'string') return fromHistory;
        const script = document.querySelector('script[data-page]');
        try {
            return script?.textContent ? (JSON.parse(script.textContent) as { component: string }).component : null;
        } catch {
            return null;
        }
    });
}

async function pageText(page: Page): Promise<string[]> {
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    return text
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line !== '');
}

async function visit(browser: Browser, app: App, v: Visit, theme: Theme, dialog: boolean): Promise<Shot & { png: Buffer }> {
    const context = await contextFor(browser, app, v.as, v.fresh);
    const page = await context.newPage();
    const problems = watch(page);
    // Include data and lazy chunks requested during hydration or by opening a dialog.
    const pending = new Set<Request>();
    page.on('request', (request) => {
        if (['xhr', 'fetch', 'script'].includes(request.resourceType())) pending.add(request);
    });
    page.on('requestfinished', (request) => pending.delete(request));
    page.on('requestfailed', (request) => pending.delete(request));
    const settle = async () => {
        if (app === 'next') await page.waitForFunction(() => window.history.state?.page?.component);
        else await page.waitForLoadState('networkidle', { timeout: 15_000 });
        await painted(page);
        while (pending.size) {
            await Promise.all([...pending].map(async (request) => (await request.response())?.finished()));
            await painted(page);
        }
        await expect(page.locator('main > .absolute.inset-0.z-10')).toHaveCount(0);
    };
    // The app shell scrolls inside a container, not the window: grow the viewport to that
    // container's content (up to MAX_HEIGHT), so the whole page is in the shot.
    const shoot = async () => {
        const extra = await page
            .evaluate(() => Math.max(0, ...[...document.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map((el) => el.scrollHeight - el.clientHeight)))
            .catch(() => 0);
        if (extra > 0) {
            await page.setViewportSize({ width: 1440, height: Math.min(MAX_HEIGHT, 900 + extra) });
            await painted(page);
        }
        const png = await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide', style: 'nextjs-portal{display:none}' });
        if (extra > 0) await page.setViewportSize({ width: 1440, height: 900 });
        return png;
    };
    try {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        if (v.session && app === 'next' && v.as !== 'guest') putInSession(USERS[v.as].email, v.session());
        let response = await page.goto(v.url, { waitUntil: 'load' });
        if (v.confirm && new URL(page.url()).pathname === '/user/confirm-password') {
            await page.locator('#password').fill(USERS[v.as as Exclude<SweepUser, 'guest'>].password);
            await page.getByRole('button', { name: 'Confirm password' }).click();
            await page.waitForURL((url) => url.pathname !== '/user/confirm-password');
            response = null;
        }
        await settle();
        const name = await component(page);
        if (dialog && v.dialog) {
            await page.getByRole('button', { name: v.dialog }).first().click({ timeout: 5000 });
            await page.getByRole('dialog').first().waitFor({ timeout: 5000 });
            await settle();
        }
        const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        const png = await shoot();
        return { component: name, url: page.url(), status: response?.status() ?? null, problems: [...problems], file: '', text: await pageText(page), dark, png };
    } catch (e) {
        problems.push(`[sweep] ${(e as Error).message.split('\n')[0]}`);
        const png = await shoot().catch(() => Buffer.alloc(0));
        return { component: await component(page).catch(() => null), url: page.url(), status: null, problems: [...problems], file: '', text: await pageText(page), dark: false, png };
    } finally {
        await page.close();
    }
}

/** Share of pixels that differ (0..1) over the full pages, and a Next | Laravel | diff image at half size. */
async function compare(a: Buffer, b: Buffer, file: string): Promise<number> {
    const [ma, mb] = await Promise.all([sharp(a).metadata(), sharp(b).metadata()]);
    const width = 1440;
    const height = Math.min(MAX_HEIGHT, Math.max(ma.height ?? 900, mb.height ?? 900));
    // Pad the shorter page with magenta, so extra length counts as a difference.
    const pad = (png: Buffer, h: number) =>
        sharp(png)
            .extract({ left: 0, top: 0, width, height: Math.min(h, height) })
            .extend({ bottom: height - Math.min(h, height), background: '#ff00ff' })
            .ensureAlpha()
            .raw()
            .toBuffer();
    const [ra, rb] = await Promise.all([pad(a, ma.height ?? 900), pad(b, mb.height ?? 900)]);
    const diff = Buffer.alloc(ra.length);
    let changed = 0;
    for (let i = 0; i < ra.length; i += 4) {
        const d = Math.abs(ra[i] - rb[i]) + Math.abs(ra[i + 1] - rb[i + 1]) + Math.abs(ra[i + 2] - rb[i + 2]);
        if (d > 48) {
            changed++;
            diff.set([255, 0, 64, 255], i);
        } else {
            const g = Math.round((ra[i] + ra[i + 1] + ra[i + 2]) / 3 / 4 + 190);
            diff.set([g, g, g, 255], i);
        }
    }
    const raw = { raw: { width, height, channels: 4 as const } };
    const side = await sharp({ create: { width: width * 3 + 40, height, channels: 4, background: '#888888' } })
        .composite([
            { input: ra, ...raw, left: 0, top: 0 },
            { input: rb, ...raw, left: width + 20, top: 0 },
            { input: diff, ...raw, left: width * 2 + 40, top: 0 },
        ])
        .png()
        .toBuffer();
    await sharp(side).resize(Math.round((width * 3 + 40) / 2)).png({ compressionLevel: 9, palette: true }).toFile(file);
    return changed / (width * height);
}

/** A line with the app's own address and clock readings taken out (they differ by port and second). */
function normal(line: string): string {
    return line
        .replace(/localhost:\d{4}/g, 'localhost:PORT')
        // The browser reaches Next directly (::1) and the oracle through Docker's bridge.
        .replace(/(^|[^\w:.])(::1|127\.0\.0\.1|172\.17\.0\.1)(?![\w.:])/g, '$1CLIENT_IP')
        .replace(/%3A\d{4}/g, '%3APORT')
        .replace(/\b\d{1,2}:\d{2}(:\d{2}(\.\d{3})?)?(\s?[AP]M)?\b/g, 'TIME')
        .replace(/\b\d+\s?(s|sec|secs|seconds?|m|min|mins|minutes?)\s+ago\b/g, 'AGO')
        .replace(/\bjust now\b/gi, 'AGO')
        // A running duration ("Down for 34 minutes") can tick over between the two visits.
        .replace(/\b\d+ (seconds?|minutes?|hours?)\b/g, 'N $1');
}

/** Lines in `a` that `b` doesn't have, once addresses and clock readings are normalised. */
function missing(a: string[], b: string[]): string[] {
    const other = new Set(b.map(normal));
    return [...new Set(a.map(normal).filter((line) => !other.has(line)))].slice(0, 25);
}

function saveResult(result: Result): void {
    fs.mkdirSync(out, { recursive: true });
    let all: Record<string, Result> = {};
    try {
        all = JSON.parse(fs.readFileSync(resultsFile, 'utf8')) as Record<string, Result>;
    } catch {
        // first result
    }
    all[result.slug] = result;
    fs.writeFileSync(resultsFile, JSON.stringify(all, null, 2) + '\n');
}

const databases = () => [nextDatabase, oracleDatabase].filter((file): file is string => !!file && fs.existsSync(file));
let seeded = false;

test.beforeAll(() => {
    if (process.env.SWEEP_SEED === '0' || seeded) return;
    seeded = true;
    const clock = String(Date.now());
    for (const file of databases()) {
        seedObservability(file, Number(clock));
        execFileSync(process.execPath, ['--import', 'tsx', 'e2e/sweepData.ts', file], { cwd: path.resolve(import.meta.dirname, '../..'), env: { ...process.env, DB_DATABASE: file, SWEEP_NOW: clock }, stdio: 'inherit' });
    }
});

test.afterAll(async () => {
    for (const context of contexts.values()) await context.close().catch(() => {});
    contexts.clear();
});

/** Every page component of the manifest has a visit (Dashboard has no route). */
test('every page of port/manifest/pages.json is visited', ({}, info) => {
    test.skip(info.project.name !== 'next', 'checked once');
    const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../port/manifest/pages.json'), 'utf8')) as { pages: { component: string }[] };
    const visited = new Set(visits().map((v) => v.component));
    const missingPages = manifest.pages.map((p) => p.component).filter((c) => c !== 'Dashboard' && !visited.has(c));
    expect(missingPages).toEqual([]);
});

/**
 * What the Next server runs with. The sweep's own servers (with an oracle) run with
 * SERVEROS_AGENTS=true and DAEMON_INSTALL_READY=true; e2e/serve.mjs inherits this process's env.
 */
const serverHas = {
    agents: !!oracle || process.env.SERVEROS_AGENTS === 'true',
    install: !!oracle || process.env.DAEMON_INSTALL_READY === 'true',
};

/** A visit as this server answers it: without the setting it needs, the answer Laravel gives then. */
function asServed(v: Visit): Visit {
    if (v.needs === 'agents' && !serverHas.agents) return { ...v, component: 'errors/Error', status: 404, text: undefined, dialog: undefined };
    if (v.needs === 'install' && !serverHas.install) return { ...v, allow: /machines\/connect/ };
    return v;
}

for (const visitAsListed of visits()) {
    const v = asServed(visitAsListed);
    if (v.editions && !v.editions.includes(edition)) continue;
    if (only && !only.test(v.slug)) continue;

    test(`${v.slug}: ${v.component} at ${v.url.replace('BASE', '')}`, async ({ browser }, info) => {
        test.skip(info.project.name !== 'next', 'the sweep drives both apps from the next project');
        test.skip(!!v.fresh && !freshNext, 'needs SWEEP_FRESH_URL: the installer only shows on an empty database');
        test.setTimeout(180_000);
        const result: Result = { slug: v.slug, url: v.url, as: v.as, component: v.component, next: {}, laravel: {}, diff: {} };
        const failures: string[] = [];
        const steps: (Theme | 'dialog')[] = v.dialog ? ['light', 'dark', 'dialog'] : ['light', 'dark'];

        for (const step of steps) {
            touch();
            const theme: Theme = step === 'dialog' ? 'light' : step;
            const shots: Partial<Record<App, Shot & { png: Buffer }>> = {};
            const withOracle = v.fresh ? !!freshOracle : !!oracle;
            for (const app of withOracle ? (['next', 'laravel'] as App[]) : (['next'] as App[])) {
                const own = { ...v, url: v.url.replace(/BASE/g, encodeURIComponent(baseOf(app))) };
                const shot = await visit(browser, app, own, theme, step === 'dialog');
                shots[app] = shot;
                const { png: _png, file: _file, text: _text, ...rest } = shot;
                result[app][step] = rest;
            }
            const next = shots.next as Shot & { png: Buffer };
            fs.mkdirSync(out, { recursive: true });
            if (shots.laravel && next.png.length && shots.laravel.png.length) {
                result.diff[step] = Math.round((await compare(next.png, shots.laravel.png, path.join(out, `${v.slug}-${step}.png`))) * 10000) / 100;
            } else if (next.png.length) {
                fs.writeFileSync(path.join(out, `${v.slug}-${step}-next.png`), next.png);
            }
            if (step === 'light' && shots.laravel) {
                result.onlyNext = missing(next.text, shots.laravel.text);
                result.onlyLaravel = missing(shots.laravel.text, next.text);
                if (result.onlyNext.length || result.onlyLaravel.length) {
                    failures.push(`light: the text differs from Laravel's. Only on Next: ${JSON.stringify(result.onlyNext)}. Only on Laravel: ${JSON.stringify(result.onlyLaravel)}`);
                }
            }
            if (step === 'light' && v.text && !next.text.some((line) => (typeof v.text === 'string' ? line.includes(v.text) : v.text!.test(line)))) {
                failures.push(`${step}: the page doesn't show ${String(v.text)}`);
            }
            if (step === 'dark' && !next.dark && !v.lightOnly) failures.push('dark: <html> has no "dark" class');
            if (step === 'dark' && shots.laravel && shots.laravel.dark !== next.dark) failures.push(`dark: Laravel dark=${shots.laravel.dark}, Next dark=${next.dark}`);
            // A page answered with its own error status logs that status once: expected.
            const own = (p: string) => (v.status !== undefined && p.includes(`status of ${v.status}`) && p.includes(v.url)) || (v.allow !== undefined && v.allow.test(p));
            if (next.problems.some((p) => !own(p))) failures.push(...next.problems.filter((p) => !own(p)).map((p) => `${step}: ${p}`));
            for (const problem of shots.laravel?.problems ?? []) {
                if (problem.startsWith('[sweep]')) failures.push(`${step}: Laravel ${problem}`);
            }
            if (shots.laravel && shots.laravel.status !== null && next.status !== null && shots.laravel.status !== next.status) failures.push(`${step}: answered ${next.status}, Laravel ${shots.laravel.status}`);
            if (v.status !== undefined && next.status !== null && next.status !== v.status) failures.push(`${step}: answered ${next.status}, expected ${v.status}`);
            if (next.component !== v.component) failures.push(`${step}: rendered ${next.component} at ${next.url}, expected ${v.component}`);
            if (shots.laravel && shots.laravel.component !== next.component) failures.push(`${step}: Laravel rendered ${shots.laravel.component}, Next ${next.component}`);
        }
        saveResult(result);
        expect(failures, failures.join('\n')).toEqual([]);
    });
}

/** One row of the Next database (the write flows check what they wrote). */
function row<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    const db = new Database(nextDatabase, { readonly: true });
    try {
        db.pragma('busy_timeout = 5000');
        return db.prepare(sql).get(...params) as T | undefined;
    } finally {
        db.close();
    }
}

/** Puts values in a signed-in user's session on Next (the `sessions` row's payload is base64 JSON, see src/server/http/sessionHandlers.ts). */
function putInSession(email: string, values: Record<string, unknown>): void {
    const db = new Database(nextDatabase);
    try {
        db.pragma('busy_timeout = 5000');
        const session = db
            .prepare('select sessions.id, sessions.payload from sessions join users on users.id = sessions.user_id where users.email = ? order by sessions.last_activity desc limit 1')
            .get(email) as { id: string; payload: string } | undefined;
        if (!session) throw new Error(`${email} has no session to put values in`);
        const data = JSON.parse(Buffer.from(session.payload, 'base64').toString('utf8')) as Record<string, unknown>;
        db.prepare('update sessions set payload = ? where id = ?').run(Buffer.from(JSON.stringify({ ...data, ...values }), 'utf8').toString('base64'), session.id);
    } finally {
        db.close();
    }
}

/** Runs one write on the Next database (a flow that needs a row set up first). */
function write(sql: string, ...params: unknown[]): void {
    const db = new Database(nextDatabase);
    try {
        db.pragma('busy_timeout = 5000');
        db.prepare(sql).run(...params);
    } finally {
        db.close();
    }
}

/** A signed-in owner page on Next that fails the flow on console errors and 5xx answers. */
async function ownerPage(browser: Browser): Promise<{ page: Page; problems: string[] }> {
    const context = await contextFor(browser, 'next', 'owner');
    const page = await context.newPage();
    return { page, problems: watch(page) };
}

// Inputs are editable in the server HTML before React can record changes.
// A reload can keep the previous history entry. Also wait for this document's boot.
async function openForWrite(page: Page, url?: string): Promise<void> {
    if (url) await page.goto(url);
    else await page.reload();
    await page.waitForFunction(() => '__inertiaRouter' in window && window.history.state?.page?.component);
    await painted(page);
}

test.describe('write flows on Next', () => {
    test.beforeEach(({}, info) => {
        test.skip(info.project.name !== 'next', 'Next only: the writes make the two databases differ');
        test.skip(!!only, 'SWEEP_ONLY picks visits');
    });

    test('write: tags are created, renamed and deleted', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/settings/tags');
        await page.getByRole('button', { name: 'New tag' }).first().click();
        await page.locator('#tag-name').fill('sweep-written');
        await page.getByRole('button', { name: 'Create tag' }).click();
        await expect(page.locator('table').getByText('sweep-written')).toBeVisible();
        expect(row("select name from tags where name = 'sweep-written'")).toBeTruthy();

        await page.getByRole('button', { name: 'Actions for sweep-written' }).click();
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        await page.locator('#tag-name').fill('sweep-renamed');
        await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
        await expect(page.locator('table').getByText('sweep-renamed')).toBeVisible();

        await page.getByRole('button', { name: 'Actions for sweep-renamed' }).click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(page.locator('table').getByText('sweep-renamed')).toHaveCount(0);
        expect(row("select id from tags where name in ('sweep-written', 'sweep-renamed')")).toBeUndefined();
        expect(problems).toEqual([]);
    });

    test('write: a project is created, then deleted', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/projects');
        await page.getByRole('button', { name: 'New project' }).first().click();
        await page.getByRole('textbox', { name: 'Project name' }).fill('Sweep written');
        await page.getByRole('button', { name: 'Create project' }).click();
        await page.waitForURL(/\/acme\/projects\/[a-z0-9]+/);
        await expect(page.getByText('Sweep written').first()).toBeVisible();
        const project = row<{ id: number; uid: string }>("select id, uid from projects where name = 'Sweep written'");
        expect(project).toBeTruthy();

        await openForWrite(page, '/acme/projects');
        const line = page.locator('tr', { hasText: 'Sweep written' });
        await line.getByRole('checkbox').first().check();
        await page.getByRole('button', { name: 'Delete' }).first().click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(page.locator('tr', { hasText: 'Sweep written' })).toHaveCount(0);
        expect(row('select id from projects where id = ?', project!.id)).toBeUndefined();
        expect(problems).toEqual([]);
    });

    test('write: an API key is made, then revoked', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/settings/api');
        await page.getByRole('button', { name: 'New API key' }).first().click();
        await page.locator('#api-key-name').fill('Sweep written key');
        await page.getByRole('dialog').getByRole('button', { name: /^(Create|Make)/ }).click();
        await expect.poll(() => row("select id from mcp_tokens where name = 'Sweep written key' and revoked_at is null")).toBeTruthy();
        const key = row<{ id: number }>("select id from mcp_tokens where name = 'Sweep written key' and revoked_at is null");
        await page.keyboard.press('Escape');

        await page.locator('tr, li', { hasText: 'Sweep written key' }).getByRole('button', { name: 'Revoke' }).click();
        const confirm = page.getByRole('dialog').getByRole('button', { name: /Revoke/ });
        if (await confirm.isVisible().catch(() => false)) await confirm.click();
        await expect.poll(() => row<{ revoked_at: string | null }>('select revoked_at from mcp_tokens where id = ?', key!.id)?.revoked_at ?? 'gone').not.toBeNull();
        expect(problems).toEqual([]);
    });

    test('write: an invitation is sent, then revoked', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/settings/members');
        await page.locator('#invite-email').fill('sweep-written@example.com');
        await page.getByRole('button', { name: 'Send invite' }).click();
        await expect(page.locator('#invites').getByText('sweep-written@example.com')).toBeVisible();
        expect(row("select id from workspace_invitations where email = 'sweep-written@example.com'")).toBeTruthy();

        await page.locator('#invites').locator('tr, li', { hasText: 'sweep-written@example.com' }).getByRole('button', { name: 'Revoke' }).click();
        const confirm = page.getByRole('dialog').getByRole('button', { name: /Revoke/ });
        if (await confirm.isVisible().catch(() => false)) await confirm.click();
        await expect(page.locator('#invites').getByText('sweep-written@example.com')).toHaveCount(0);
        expect(row("select id from workspace_invitations where email = 'sweep-written@example.com'")).toBeUndefined();
        expect(problems).toEqual([]);
    });

    test('write: a machine policy is created, then deleted', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/settings/machine-policies');
        await page.getByRole('button', { name: 'New policy' }).first().click();
        const name = `Sweep policy ${Date.now()}`;
        await page.locator('#policy-name').fill(name);
        await page.getByRole('button', { name: 'Create policy' }).click();
        await expect(page.getByText(name).first()).toBeVisible();
        const policy = row<{ id: number }>('select id from machine_policies where name = ?', name);
        expect(policy).toBeTruthy();

        // The newest policy is the last one in the list. Delete asks again in the dialog, then Delete policy deletes it.
        await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete policy', exact: true }).click();
        await expect.poll(() => row('select id from machine_policies where id = ?', policy!.id)).toBeUndefined();
        await expect(page.getByText(name)).toHaveCount(0);
        expect(problems).toEqual([]);
    });

    test('write: a monitor is added, then deleted', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/monitors');
        await page.getByRole('button', { name: 'New monitor' }).first().click();
        await page.locator('#monitor-name').fill('Sweep monitor');
        await page.locator('#monitor-url').fill('https://example.com/health');
        await page.getByRole('dialog').getByRole('button', { name: 'Add monitor' }).click();
        await expect(page.getByText('Sweep monitor').first()).toBeVisible();
        const monitor = row<{ id: number }>("select id from monitors where name = 'Sweep monitor'");
        expect(monitor).toBeTruthy();

        await openForWrite(page, `/acme/monitors/${monitor!.id}`);
        await page.getByRole('button', { name: 'More actions' }).first().click();
        await page.getByRole('menuitem', { name: 'Delete monitor' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete monitor' }).click();
        await page.waitForURL(/\/acme\/monitors$/);
        expect(row('select id from monitors where id = ?', monitor!.id)).toBeUndefined();
        expect(problems).toEqual([]);
    });

    test('write: the profile name is changed and kept', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/settings/profile');
        await page.locator('#name').fill('Test Sweeper');
        await page.getByRole('button', { name: 'Save' }).first().click();
        await expect.poll(() => row<{ name: string }>('select name from users where id = 1')?.name).toBe('Test Sweeper');
        await openForWrite(page);
        await expect(page.locator('#name')).toHaveValue('Test Sweeper');
        await page.locator('#name').fill('Test User');
        await page.getByRole('button', { name: 'Save' }).first().click();
        await expect.poll(() => row<{ name: string }>('select name from users where id = 1')?.name).toBe('Test User');
        expect(problems).toEqual([]);
    });

    test('write: a machine is renamed, then named back', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        const id = SWEEP.machines.pending;
        // The name field is server-rendered. The collected data only arrives after the settings form mounts.
        const collected = page.getByRole('region', { name: 'Collected data' }).getByText(/\d+ found services?$/);
        await openForWrite(page, `/acme/machines/${id}/settings`);
        await expect(collected).toBeVisible();
        await page.locator('#machine-name').fill('dev-renamed');
        await page.locator('#machine-name').blur();
        await expect.poll(() => row<{ name: string }>('select name from machines where id = ?', id)?.name).toBe('dev-renamed');
        await openForWrite(page);
        await expect(collected).toBeVisible();
        await expect(page.locator('#machine-name')).toHaveValue('dev-renamed');
        await page.locator('#machine-name').fill('dev-01');
        await page.locator('#machine-name').blur();
        await expect.poll(() => row<{ name: string }>('select name from machines where id = ?', id)?.name).toBe('dev-01');
        expect(problems).toEqual([]);
    });

    test('write: the workspace is renamed, then named back', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/settings/general');
        // Waits for the answer itself: one save took 6 s once, with both sweeps on the machine.
        const save = async (name: string) => {
            await page.locator('#workspace-name').fill(name);
            const answer = page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/acme/settings/general', { timeout: 30_000 });
            await page.locator('button[form="workspace-form"]').click();
            const response = await answer;
            expect(response.request().postDataJSON()).toMatchObject({ name });
            expect(response.status()).toBeLessThan(400);
        };
        await save('Acme Sweep');
        expect(row<{ name: string }>('select name from workspaces where id = 1')?.name).toBe('Acme Sweep');
        await openForWrite(page);
        await expect(page.locator('#workspace-name')).toHaveValue('Acme Sweep');
        await save('Acme');
        expect(row<{ name: string }>('select name from workspaces where id = 1')?.name).toBe('Acme');
        expect(problems).toEqual([]);
    });

    test('write: the status page title is saved (refused without a license on self-hosted)', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        // The observability seed lists machine monitors on the fleet page, which the form refuses
        // (it takes workspace monitors only; Laravel refuses them too), so the flow clears them first.
        const monitors = row<{ monitors: string | null }>('select monitors from workspace_status_pages where workspace_id = 1')?.monitors ?? null;
        write('update workspace_status_pages set monitors = ? where workspace_id = 1', '[]');
        await openForWrite(page, '/acme/settings/status-page');
        const before = row<{ title: string | null }>('select title from workspace_status_pages where workspace_id = 1')?.title ?? null;
        const save = page.locator('#fleet-status-page').getByRole('button', { name: 'Save' });
        await page.locator('#fleet-title').fill('Acme status, swept');
        await save.click();
        if (edition === 'self-hosted') {
            // Self-hosted without a license refuses an enabled fleet page, as Laravel does.
            await expect(page.getByText('One status page for every machine needs a ServerOS license.')).toBeVisible();
            expect(row<{ title: string | null }>('select title from workspace_status_pages where workspace_id = 1')?.title ?? null).toBe(before);
            write('update workspace_status_pages set monitors = ? where workspace_id = 1', monitors);
            expect(problems).toEqual([]);
            return;
        }
        await expect.poll(() => row<{ title: string | null }>('select title from workspace_status_pages where workspace_id = 1')?.title).toBe('Acme status, swept');
        await expect(save).toBeDisabled(); // saved: the form is clean again
        await page.locator('#fleet-title').fill(before ?? '');
        await save.click();
        await expect.poll(() => row<{ title: string | null }>('select title from workspace_status_pages where workspace_id = 1')?.title ?? null).toBe(before || null);
        write('update workspace_status_pages set monitors = ? where workspace_id = 1', monitors);
        // On cloud the badge and embed previews load from https://localhost/status, where no server runs.
        expect(problems.filter((p) => !/https:\/\/localhost\/status\//.test(p))).toEqual([]);
    });

    test('write: a workflow is made from scratch, then deleted', async ({ browser }) => {
        const { page, problems } = await ownerPage(browser);
        await openForWrite(page, '/acme/workflows');
        await page.getByRole('button', { name: 'New workflow' }).first().click();
        await page.getByRole('dialog').getByRole('button', { name: /Start from scratch/ }).click();
        await page.waitForURL(/\/acme\/workflows\/\d+/);
        const id = Number(new URL(page.url()).pathname.split('/').pop());
        expect(row('select id from workflows where id = ?', id)).toBeTruthy();

        await page.getByRole('button', { name: 'More' }).first().click();
        await page.getByRole('menuitem', { name: 'Delete workflow' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete workflow' }).click();
        await page.waitForURL(/\/acme\/workflows$/);
        expect(row('select id from workflows where id = ?', id)).toBeUndefined();
        expect(problems).toEqual([]);
    });

    test('write: an account page whose token the provider turns down marks the account failing', async ({ browser }) => {
        const { page } = await ownerPage(browser);
        const id = SWEEP.integration.hetzner;
        const url = `/acme/integrations/${id}`;
        // Earlier screenshot visits can leave this field populated. Require a fresh deferred sync.
        write('update integrations set last_error = null where id = ?', id);
        const sync = page.waitForResponse((response) =>
            new URL(response.url()).pathname === url && !!response.request().headers()['x-inertia-partial-data']?.split(',').includes('servers'),
        );
        await openForWrite(page, url);
        const response = await sync;
        expect(response.status()).toBe(200);
        expect((await response.json()).props.servers.error).toBeTruthy();
        // CloudServers::failed always records the error, whether Hetzner answered 401 or wasn't reachable.
        await expect.poll(() => row<{ last_error: string | null }>('select last_error from integrations where id = ?', id)?.last_error ?? null, { timeout: 20_000 }).not.toBeNull();
    });

    test('write: signing in keeps the language picked while signed out', async ({ browser }) => {
        const context = await browser.newContext({ baseURL: baseOf('next'), storageState: { cookies: [], origins: [] } });
        await context.addCookies([{ name: 'locale', value: 'de', url: baseOf('next') }]);
        const page = await context.newPage();
        await signIn(page, { email: 'sweep-support@example.com', password: 'password' });
        expect(row<{ locale: string | null }>('select locale from users where id = 7007')?.locale).toBe('de');
        // The sign-in is on the account's activity (settings/Security), as Laravel records it.
        expect(row("select id from account_events where user_id = 7007 and event = 'signin'")).toBeTruthy();
        await context.close();
    });
});

test('the sweep leaves the assistant rate limit untouched', ({}, info) => {
    test.skip(info.project.name !== 'next' || !!oracle, 'only the shared e2e server is used by the specs after this one');
    expect(modelRequests).toBe(0);
});

/** Takes the sweep's rows out of the e2e database again, so specs run after it see the usual data (SWEEP_KEEP=1 keeps them). */

test('clean up the sweep rows', ({}, info) => {
    test.skip(info.project.name !== 'next' || process.env.SWEEP_KEEP === '1' || process.env.SWEEP_SEED === '0', 'kept');
    removeSweep(nextDatabase);
    removeObservability(nextDatabase);
    if (oracleDatabase) {
        removeSweep(oracleDatabase);
        removeObservability(oracleDatabase);
    }
});
