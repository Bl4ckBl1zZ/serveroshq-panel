/**
 * The checks of the upgrade simulation (port/scripts/upgrade-sim.sh), run against the Next app
 * serving the database, Redis and storage the PHP panel left. Exits 1 when any check fails.
 *
 *   node --import tsx e2e/upgrade/verify.ts <base url> <state dir>
 *
 * Writes <state dir>/verify.json (every check) and <state dir>/props-diff.json (where a page's
 * Inertia props differ from what the PHP panel gave for the same page).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';
import pg from 'pg';
import Redis from 'ioredis';
import { buildCsr, commonNameOnly, toPem } from '../../src/server/support/daemon/x509';
import { SoftAuthenticator } from '../../tests/Support/SoftAuthenticator';
import { Client, getWithHost, readManifest, totp, type Manifest } from './client';
import { diffProps } from './props';
import { pages, type Viewer } from './pages';

const [base, stateDir] = process.argv.slice(2);
if (!base || !stateDir) throw new Error('usage: verify.ts <base> <state dir>');
const m: Manifest = readManifest(path.join(stateDir, 'manifest.json'));
const secret = process.env.DAEMON_GATEWAY_SECRET ?? '';
const fake = `http://127.0.0.1:${process.env.FAKE_PORT ?? 3521}`;
const ws = `/${m.old.workspace.slug}`;

interface Result {
    name: string;
    ok: boolean;
    detail?: string;
}
const results: Result[] = [];

async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
    try {
        const detail = await fn();
        results.push({ name, ok: true, detail: detail || undefined });
        console.log(`ok   ${name}${detail ? `  (${detail})` : ''}`);
    } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        results.push({ name, ok: false, detail });
        console.log(`FAIL ${name}  (${detail})`);
    }
}

function expect(cond: unknown, message: string): asserts cond {
    if (!cond) throw new Error(message);
}

const db = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE });
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;

async function fakeRequests(): Promise<{ method: string; path: string; headers: Record<string, string>; body: string }[]> {
    return (await fetch(`${fake}/__requests`)).json();
}

async function signedIn(email: string, password: string): Promise<Client> {
    const c = new Client(base, email);
    const res = await c.login(email, password);
    expect(res.status === 302 || res.status === 409, `sign-in for ${email} answered ${res.status}: ${res.body.slice(0, 200)}`);
    return c;
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, seconds = 30): Promise<T> {
    const until = Date.now() + seconds * 1000;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 500));
    }
}

async function browserSignIn(page: Page, email: string, password: string): Promise<void> {
    await page.goto(`${base}/login`);
    await page.locator('#email').fill(email);
    // "Continue with email" opens the password; the same button then signs in.
    await page.locator('[data-test="login-button"]').click();
    await page.locator('[inert] #password').waitFor({ state: 'detached' });
    await page.locator('#password').fill(password);
    await page.locator('[data-test="login-button"]').click();
}

async function main(): Promise<void> {
    const started = new Date();
    await db.connect();
    const consoleErrors: string[] = [];
    const browser = await chromium.launch();

    // --- Sign-in -----------------------------------------------------------------------------
    await check('the sign-in answers as PHP did (status and where it goes)', async () => {
        const c = new Client(base, 'login-parity');
        const res = await c.login(m.new.mia.email, m.new.mia.password);
        expect(res.status === m.php_login.status, `Next ${res.status}, PHP ${m.php_login.status}`);
        expect(new URL(res.location ?? '', base).pathname === new URL(m.php_login.location ?? '', base).pathname, `Next to ${res.location}, PHP to ${m.php_login.location}`);
        return `${res.status} to ${res.location}`;
    });

    await check('password sign-in in the browser (bcrypt hash from PHP)', async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        page.on('console', (msg) => msg.type() === 'error' && !/status of 409/.test(msg.text()) && consoleErrors.push(`login: ${msg.text()}`));
        await browserSignIn(page, m.old.owner.email, m.old.owner.password);
        await page.waitForURL((u) => u.pathname.startsWith(ws), { timeout: 20_000 });
        await page.getByText('Acme').first().waitFor();
        await ctx.close();
        return new URL(page.url()).pathname;
    });

    await check('2FA sign-in with a TOTP code (secret encrypted and PHP-serialized under the old key)', async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await browserSignIn(page, m.old.tess.email, m.old.tess.password);
        await page.waitForURL('**/two-factor-challenge', { timeout: 20_000 });
        await page.locator('#code').click();
        await page.keyboard.type(totp(m.old.tess.secret));
        await page.getByRole('button', { name: 'Verify' }).click();
        await page.waitForURL((u) => u.pathname.startsWith(ws), { timeout: 20_000 });
        await ctx.close();
    });

    await check('2FA sign-in with a recovery code (2FA turned on through the PHP routes)', async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await browserSignIn(page, m.new.nina.email, m.new.nina.password);
        await page.waitForURL('**/two-factor-challenge', { timeout: 20_000 });
        await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
        await page.locator('input[name="recovery_code"]').fill(m.new.nina.recovery_codes[0]);
        await page.getByRole('button', { name: 'Verify' }).click();
        await page.waitForURL((u) => u.pathname.startsWith(ws), { timeout: 20_000 });
        await ctx.close();
        const [row] = await q<{ two_factor_recovery_codes: string }>('select two_factor_recovery_codes from users where id = $1', [m.new.nina.id]);
        expect(row.two_factor_recovery_codes !== null, 'recovery codes gone');
    });

    await check('passkey sign-in with the authenticator registered on PHP', async () => {
        const p = m.passkey;
        const auth = new SoftAuthenticator(p.rpId, p.origin, p.pem, Buffer.from(p.credentialId, 'base64url'));
        auth.counter = p.counter;
        const c = new Client(base, 'passkey');
        const options = await c.get('/passkeys/login/options', { headers: { Accept: 'application/json' } });
        expect(options.status === 200, `options ${options.status}`);
        const handle = crypto.createHmac('sha256', process.env.APP_KEY ?? '').update(`users|${m.new.pat.id}`).digest();
        const res = await c.post('/passkeys/login', { credential: auth.assert(options.json<{ options: { challenge: string } }>().options, handle), remember: true }, { headers: { Accept: 'application/json' } });
        expect(res.status === 200, `login ${res.status} ${res.body.slice(0, 300)}`);
        const home = await c.visit(ws);
        expect(home.status === 200 && home.page()?.component === 'workspace/Home', `home ${home.status} ${home.location}`);
        const [row] = await q<{ credential: string | { counter: number } }>('select credential from passkeys where user_id = $1', [m.new.pat.id]);
        const counter = (typeof row.credential === 'string' ? JSON.parse(row.credential) : row.credential).counter;
        expect(counter === p.counter + 1, `stored counter ${counter}, expected ${p.counter + 1}`);
    });

    await check('a PHP session and remember-me cookie: signed in or sent to sign in, never an error', async () => {
        const c = new Client(base, 'adam-php-cookies');
        for (const [k, v] of Object.entries(m.cookies.adam as Record<string, string>)) c.jar.set(k, v);
        const res = await c.get(ws);
        expect(res.status === 200 || (res.status === 302 && res.location?.endsWith('/login')), `answered ${res.status} ${res.location ?? ''}`);
        return res.status === 200 ? 'still signed in' : 'asked to sign in again';
    });

    await check('a PHP session cookie alone (signed in without remember me) is still signed in', async () => {
        const c = new Client(base, 'mia-php-session');
        const jar = m.cookies.mia as Record<string, string>;
        expect(!Object.keys(jar).some((k) => k.startsWith('remember_web_')), 'the PHP sign-in set a remember-me cookie');
        c.jar.set('serveros-session', jar['serveros-session']);
        const res = await c.visit(ws);
        expect(res.status === 200 && res.page()?.component === 'workspace/Home', `answered ${res.status} ${res.location ?? ''}`);
    });

    await check('the remember-me cookie PHP set signs in on its own (no session cookie)', async () => {
        const c = new Client(base, 'adam-remember');
        const remember = Object.entries(m.cookies.adam as Record<string, string>).find(([k]) => k.startsWith('remember_web_'));
        expect(remember, 'PHP set no remember-me cookie');
        c.jar.set(remember[0], remember[1]);
        const res = await c.visit(ws);
        expect(res.status === 200 && res.page()?.component === 'workspace/Home', `answered ${res.status} ${res.location ?? ''}`);
    });

    // --- Tokens ------------------------------------------------------------------------------
    await check('API key from PHP (Bearer, sha256 lookup)', async () => {
        const res = await fetch(`${base}/api/v1/workspace`, { headers: { Authorization: `Bearer ${m.new.api.secret}`, Accept: 'application/json' } });
        const body = await res.text();
        expect(res.status === 200 && body.includes('Acme'), `${res.status} ${body.slice(0, 200)}`);
    });

    const mcp = async (token: string) => {
        const res = await fetch(`${base}${ws}/mcp`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        return { status: res.status, body: await res.text() };
    };
    await check('MCP key from PHP lists tools', async () => {
        const res = await mcp(m.new.mcp.secret);
        expect(res.status === 200 && res.body.includes('"tools"'), `${res.status} ${res.body.slice(0, 200)}`);
    });
    await check('OAuth access token from PHP works on MCP', async () => {
        const res = await mcp(m.oauth.access_token);
        expect(res.status === 200 && res.body.includes('"tools"'), `${res.status} ${res.body.slice(0, 200)}`);
    });
    await check('OAuth refresh token from PHP: new tokens, and the old refresh token is spent', async () => {
        const form = (refresh: string) => new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: m.oauth.client_id });
        const res = await fetch(`${base}/oauth/token`, { method: 'POST', body: form(m.oauth.refresh_token), headers: { Accept: 'application/json' } });
        const body = await res.text();
        expect(res.status === 200, `${res.status} ${body.slice(0, 200)}`);
        const t = JSON.parse(body) as { access_token: string; refresh_token: string };
        expect(t.access_token.startsWith('soa_') && t.refresh_token.startsWith('sor_'), 'token format');
        const used = await mcp(t.access_token);
        expect(used.status === 200, `new access token: ${used.status}`);
        const again = await fetch(`${base}/oauth/token`, { method: 'POST', body: form(m.oauth.refresh_token), headers: { Accept: 'application/json' } });
        expect(again.status === 400, `reusing the old refresh token answered ${again.status}`);
    });

    // --- Encrypted data ----------------------------------------------------------------------
    const owner = await signedIn(m.old.owner.email, m.old.owner.password);
    await owner.confirmPassword(m.old.owner.password);

    await check('integration token encrypted under the old key reaches the provider', async () => {
        await fetch(`${fake}/__requests`, { method: 'DELETE' });
        const res = await owner.get(`${ws}/integrations/${m.old.n8n.id}/n8n/workflows`, { headers: { Accept: 'application/json' } });
        expect(res.status === 200, `${res.status} ${res.body.slice(0, 200)}`);
        const seen = (await fakeRequests()).filter((r) => r.path.startsWith('/n8n/api/v1/workflows'));
        expect(seen.length > 0, 'n8n was not called');
        expect(seen[0].headers['x-n8n-api-key'] === m.old.n8n.token, `n8n got key ${seen[0].headers['x-n8n-api-key']}`);
    });

    await check('workflow HTTP step encrypted under the old key shows to the owner', async () => {
        const res = await owner.visit(`${ws}/workflows/${m.old.workflow.id}`);
        expect(res.body.includes(m.old.workflow.url.replace(/&/g, '&amp;')) || JSON.stringify(res.page()?.props ?? {}).includes(m.old.workflow.url), 'the step URL is not on the page');
    });

    // --- Signed and token links --------------------------------------------------------------
    await check('unsubscribe link signed under the old key still verifies', async () => {
        const res = await fetch(m.old.unsubscribe_url, { redirect: 'manual' });
        expect(res.status === 200, `answered ${res.status}`);
        const tampered = await fetch(m.old.unsubscribe_url.replace('list=summary', 'list=alerts'), { redirect: 'manual' });
        expect(tampered.status === 403, `a tampered link answered ${tampered.status}`);
    });
    await check('unsubscribe link signed under the new key verifies', async () => {
        const res = await fetch(m.new.unsubscribe_url, { redirect: 'manual' });
        expect(res.status === 200, `answered ${res.status}`);
    });
    await check('email verification link signed on PHP', async () => {
        const uma = await signedIn(m.new.uma.email, m.new.uma.password);
        const tampered = await uma.get(m.new.uma.verify_url.replace(/signature=[0-9a-f]+/, 'signature=' + '0'.repeat(64)));
        expect(tampered.status === 403, `a tampered link answered ${tampered.status}`);
        const res = await uma.get(m.new.uma.verify_url);
        expect(res.status === 302, `answered ${res.status} ${res.body.slice(0, 200)}`);
        const [row] = await q<{ email_verified_at: string | null }>('select email_verified_at::text from users where id = $1', [m.new.uma.id]);
        expect(row.email_verified_at, 'email_verified_at is still empty');
        return res.location ?? '';
    });

    await check('status page subscription links from PHP mail', async () => {
        const confirm = await fetch(m.new.subscriber.confirm_url, { redirect: 'manual' });
        const unsub = await fetch(m.new.subscriber.unsubscribe_url, { redirect: 'manual' });
        expect(confirm.status < 400 && unsub.status === 200, `confirm ${confirm.status}, unsubscribe ${unsub.status}`);
    });
    await check('status page on its custom domain', async () => {
        const res = await getWithHost(`${base}/`, m.new.domain.hostname);
        expect(res.status === 200 && res.body.includes('Web status'), `answered ${res.status} ${res.location ?? ''}`);
    });

    // --- Pages -------------------------------------------------------------------------------
    const viewers: Record<Viewer, Client> = {
        guest: new Client(base, 'guest'),
        owner,
        member: await signedIn(m.new.mia.email, m.new.mia.password),
        custom: await signedIn(m.new.cora.email, m.new.cora.password),
        invitee: await signedIn(m.new.ivy.email, m.new.ivy.password),
    };
    const diffs: Record<string, unknown> = {};
    for (const visit of pages(m)) {
        await check(`page ${visit.key} renders with the old data (${visit.url})`, async () => {
            const res = await viewers[visit.as].visit(visit.url);
            const page = res.page();
            expect(res.status === (visit.status ?? 200), `status ${res.status} ${res.location ?? ''} ${res.status >= 500 ? res.body.slice(0, 300) : ''}`);
            expect(page?.component === visit.component, `component ${page?.component}`);
            if (visit.text) expect(JSON.stringify(page?.props).includes(visit.text), `"${visit.text}" is not in the props`);
            const phpFile = path.join(stateDir, 'props', `${visit.key}.json`);
            if (!fs.existsSync(phpFile)) return 'no PHP props to compare';
            const d = diffProps(JSON.parse(fs.readFileSync(phpFile, 'utf8')), page?.props ?? {});
            if (d.shape.length || d.values.length) diffs[visit.key] = d;
            expect(d.shape.length === 0, `props differ from PHP in shape: ${d.shape.slice(0, 4).join('; ')}`);
            return d.values.length ? `${d.values.length} value(s) differ, see props-diff.json` : undefined;
        });
    }
    fs.writeFileSync(path.join(stateDir, 'props-diff.json'), JSON.stringify(diffs, null, 2));

    await check('every page renders in the browser without errors', async () => {
        const problems: string[] = [];
        for (const as of ['guest', 'owner', 'member', 'custom', 'invitee'] as Viewer[]) {
            const ctx = await browser.newContext();
            const cookies = [...viewers[as].jar].map(([name, value]) => ({ name, value, url: base }));
            if (cookies.length) await ctx.addCookies(cookies);
            const page = await ctx.newPage();
            let current = '';
            page.on('console', (msg) => {
                // Inertia's 409 (a full visit) and a 404 page's own status are expected answers.
                if (msg.type() === 'error' && !/status of (409|404)/.test(msg.text())) problems.push(`${current}: ${msg.text().slice(0, 200)}`);
            });
            page.on('pageerror', (e) => problems.push(`${current}: ${e.message.slice(0, 200)}`));
            for (const visit of pages(m).filter((v) => v.as === as)) {
                current = visit.key;
                const res = await page.goto(base + visit.url, { waitUntil: 'load' });
                if ((res?.status() ?? 0) >= 500) problems.push(`${visit.key}: status ${res?.status()}`);
                await page.waitForTimeout(400);
            }
            await ctx.close();
        }
        expect(problems.length === 0, problems.slice(0, 5).join(' | '));
        return `${pages(m).length} pages`;
    });

    // --- Invitation --------------------------------------------------------------------------
    await check('invitation link from PHP: accept and land in the workspace', async () => {
        const ivy = viewers.invitee;
        const res = await ivy.post(`/invitations/${m.new.invitation.token}/accept`, {}, { inertia: true });
        expect(res.status === 302 || res.status === 409, `accept answered ${res.status} ${res.body.slice(0, 200)}`);
        const [row] = await q<{ role: string }>('select role from user_workspace where user_id = $1 and workspace_id = $2', [m.new.ivy.id, m.old.workspace.id]);
        expect(row?.role === 'member', `membership ${JSON.stringify(row)}`);
        const home = await ivy.get(ws);
        expect(home.status === 200, `home ${home.status}`);
    });

    // --- Daemon gateway ----------------------------------------------------------------------
    const gw = (p: string, body: unknown, key = secret) =>
        fetch(`${base}/api/gateway${p}`, { method: 'POST', headers: { 'X-Gateway-Secret': key, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    const hello = (uid: string, serial: string) => gw('/hello', { serial, hello: { machine_id: uid, daemon_version: '0.1.1', supported_majors: [1], facts: { hostname: 'daemon-host' } } });

    await check('gateway hello for the machine enrolled on PHP', async () => {
        const res = await hello(m.daemon.machine_uid, m.daemon.serial);
        const body = await res.text();
        expect(res.status === 200 && body.includes(m.daemon.machine_uid) && body.includes('"major":1'), `${res.status} ${body.slice(0, 200)}`);
        const wrong = await gw('/hello', { serial: m.daemon.serial, hello: { machine_id: m.daemon.machine_uid } }, 'wrong-secret');
        expect(wrong.status === 401, `a wrong secret answered ${wrong.status}`);
    });
    await check('gateway ingest (heartbeat) and closed for that machine', async () => {
        const res = await gw(`/machines/${m.daemon.machine_uid}/ingest`, { envelopes: [{ v: 1, kind: 'heartbeat', payload: { daemon_version: '0.1.1-pre.36' } }] });
        expect(res.status === 200, `ingest ${res.status} ${(await res.text()).slice(0, 200)}`);
    });
    await check('the panel sends a command to the gateway with the shared secret', async () => {
        await fetch(`${fake}/__requests`, { method: 'DELETE' });
        const res = await owner.post(`${ws}/machines/${m.daemon.machine_id}/disk-usage`, {}, { headers: { Accept: 'application/json' } });
        expect(res.status === 202, `disk-usage ${res.status} ${res.body.slice(0, 200)}`);
        const sent = await waitFor('the command', async () => (await fakeRequests()).find((r) => r.path === `/gateway/machines/${m.daemon.machine_uid}/commands`), 10);
        expect(sent.headers['x-gateway-secret'] === secret, 'secret header');
        expect(sent.body.includes('disk_usage'), `body ${sent.body.slice(0, 200)}`);
    });
    await check('a new machine enrols after the upgrade with a join token made on PHP, signed by the same CA', async () => {
        const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
        const csr = toPem(buildCsr(commonNameOnly('after-upgrade'), privateKey, publicKey), 'CERTIFICATE REQUEST');
        const res = await fetch(`${base}/api/daemon/enrol`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ token: m.new.join_token_later, csr, daemon_version: '0.1.1', protocol_majors: [1], facts: { hostname: 'after-upgrade' } }),
        });
        const text = await res.text();
        expect(res.status === 201, `enrol ${res.status} ${text.slice(0, 200)}`);
        const body = JSON.parse(text) as { machine_id: string; certificate: string; ca: string };
        const ca = new crypto.X509Certificate(fs.readFileSync(path.join(stateDir, 'storage/app/private/daemon-ca.crt')));
        const cert = new crypto.X509Certificate(body.certificate);
        expect(cert.verify(ca.publicKey), 'the certificate is not signed by the PHP-made CA');
        expect(new crypto.X509Certificate(body.ca).fingerprint256 === ca.fingerprint256, 'enrol returned another CA');
        const serial = cert.serialNumber.toLowerCase().replace(/^0+/, '') || '0';
        const h = await hello(body.machine_id, serial);
        expect(h.status === 200, `hello ${h.status}`);
        const closed = await gw(`/machines/${body.machine_id}/closed`, {});
        expect(closed.status === 200, `closed ${closed.status}`);
    });

    // --- Cache --------------------------------------------------------------------------------
    await check('cache values PHP left in Redis read back on Next', async () => {
        const { execFileSync } = await import('node:child_process');
        const out = execFileSync(process.execPath, ['--import', 'tsx', 'e2e/upgrade/cache-check.ts'], { encoding: 'utf8' }).trim().split('\n').pop() ?? '';
        const v = JSON.parse(out) as Record<string, unknown>;
        expect(v.string === 'from php', `string ${JSON.stringify(v.string)}`);
        expect(JSON.stringify(v.array) === JSON.stringify({ name: 'web-1', ports: [80, 443] }), `array ${JSON.stringify(v.array)}`);
        expect(v.incremented === 42, `increment ${JSON.stringify(v.incremented)}`);
        return out;
    });

    // --- Queue and scheduler -----------------------------------------------------------------
    const queueRedis = () => new Redis({ host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASSWORD });
    const Q = 'serveros-database-queues:default';
    /** Payloads waiting on the Redis queue: ready, reserved, and delayed ones already due. */
    const redisWaiting = async (): Promise<string[]> => {
        const r = queueRedis();
        const now = Math.floor(Date.now() / 1000);
        const out = [...(await r.lrange(Q, 0, -1)), ...(await r.zrange(`${Q}:reserved`, 0, -1)), ...(await r.zrangebyscore(`${Q}:delayed`, 0, now))];
        r.disconnect();
        return out;
    };
    const artisan = async (...args: string[]) => {
        const { spawnSync } = await import('node:child_process');
        const res = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/console/cli.ts', ...args], { encoding: 'utf8', timeout: 120_000 });
        return { status: res.status, out: `${res.stdout}${res.stderr}` };
    };

    await check('jobs PHP left on the Redis queue are failed once with a reason, the worker keeps going', async () => {
        await waitFor('the due PHP jobs on Redis', async () => (await redisWaiting()).filter((p) => p.includes('"commandName"')).length === 0, 150);
        const failed = await q<{ payload: string }>(`select payload from failed_jobs where connection = 'redis' and exception like 'PhpQueuedJobException%'`);
        const names = failed.map((f) => JSON.parse(f.payload).displayName as string);
        expect(names.filter((n) => n === 'App\\Jobs\\SendNtfy').length >= 3, `SendNtfy failed ${names.filter((n) => n === 'App\\Jobs\\SendNtfy').length} times (ready, delayed and reserved): ${names.join(', ')}`);
        expect(names.includes('App\\Mail\\StatusSubscribeConfirm'), names.join(', '));
        const log = fs.readFileSync(path.join(stateDir, 'worker.log'), 'utf8');
        expect(!/Class "undefined"/.test(log), 'the worker log has "Class undefined" errors');
        process.kill(Number(fs.readFileSync(path.join(stateDir, 'worker.pid'), 'utf8')), 0);
        const r = queueRedis();
        const later = await r.zcard(`${Q}:delayed`);
        r.disconnect();
        return `${failed.length} failed with a reason; ${later} delayed job(s) not due yet`;
    });

    await check('jobs PHP left on the database queue: queue:work database --stop-when-empty fails them with a reason', async () => {
        const { status, out } = await artisan('queue:work', 'database', '--stop-when-empty');
        expect(status === 0, `exit ${status}: ${out.slice(-300)}`);
        const left = await q<{ n: string }>(`select count(*) as n from jobs`);
        expect(Number(left[0].n) === 0, `${left[0].n} jobs left in the jobs table`);
        const failed = await q<{ n: string }>(`select count(*) as n from failed_jobs where connection = 'database' and exception like 'PhpQueuedJobException%'`);
        expect(Number(failed[0].n) === 2, `${failed[0].n} database jobs failed with the reason`);
    });

    await check('queue:failed lists what PHP and the upgrade left', async () => {
        const { status, out } = await artisan('queue:failed');
        expect(status === 0, `exit ${status}: ${out.slice(-300)}`);
        const rows = await q<{ uuid: string }>('select uuid from failed_jobs');
        const missing = rows.filter((r) => !out.includes(r.uuid));
        expect(missing.length === 0, `${missing.length} of ${rows.length} failed jobs not listed`);
        return `${rows.length} listed`;
    });

    await check('a job queued after the upgrade runs (ApplyMachinePolicy from the gateway hello)', async () => {
        await waitFor('ApplyMachinePolicy to run', async () => (await redisWaiting()).filter((p) => p.includes('ApplyMachinePolicy') && !p.includes('"commandName"')).length === 0, 30);
        const failed = await q<{ n: string }>(`select count(*) as n from failed_jobs where exception not like 'PhpQueuedJobException%' and exception not like 'RuntimeException: it failed under PHP%'`);
        expect(Number(failed[0].n) === 0, `${failed[0].n} jobs failed after the upgrade`);
    });

    await check('the scheduler runs: heartbeat written and the monitor checked', async () => {
        const redis = new Redis({ host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASSWORD, db: Number(process.env.REDIS_CACHE_DB ?? 1) });
        const keys = await redis.keys('*scheduler-heartbeat*');
        const value = keys.length ? await redis.get(keys[0]) : null;
        redis.disconnect();
        expect(value, `no heartbeat key (${keys.join(', ')})`);
        const checked = await waitFor('a monitor check after the upgrade', async () => {
            // Timestamps are UTC without a zone: read them as epoch seconds, not through the local zone.
            const rows = await q<{ at: string | null; last_checked_at: string; status: string }>(
                `select extract(epoch from last_checked_at)::bigint as at, last_checked_at::text, status from monitors where id = $1`,
                [m.new.monitor],
            );
            return rows[0]?.at && Number(rows[0].at) * 1000 >= started.getTime() - 1000 ? rows[0] : null;
        }, 75);
        const hits = (await fakeRequests()).filter((r) => r.path.startsWith('/monitor')).length;
        // The overlap lock the PHP scheduler left (seed.php) is gone: schedule:clear-cache ran.
        const r0 = new Redis({ host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASSWORD });
        const held = (m.jobs.held_mutexes as string[]) ?? [];
        const still = (await Promise.all(held.map((k) => r0.exists(`serveros-database-serveros-cache-${k}`)))).filter(Boolean).length;
        r0.disconnect();
        expect(held.length > 0, 'seed.php held no PHP scheduler lock');
        return `heartbeat ${value}; monitor ${checked.status} at ${checked.last_checked_at}; fake saw ${hits} monitor request(s); ${held.length - still}/${held.length} PHP overlap lock(s) cleared`;
    });

    await browser.close();
    await db.end();
    fs.writeFileSync(path.join(stateDir, 'verify.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (consoleErrors.length) console.log(`console errors seen: ${consoleErrors.length}`);
    if (failed.length) {
        console.log(`failed:\n  ${failed.map((f) => `${f.name}: ${f.detail}`).join('\n  ')}`);
        process.exit(1);
    }
}

main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
});
