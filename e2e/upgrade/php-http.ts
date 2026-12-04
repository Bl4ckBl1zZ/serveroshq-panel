/**
 * The PHP panel's side of the upgrade simulation, over HTTP (port/scripts/upgrade-sim.sh runs it
 * while the Laravel app serves on the sim's origin): what a real install's users and machines
 * do through the routes, recorded in the manifest for the checks after the upgrade.
 *
 *   node --import tsx e2e/upgrade/php-http.ts <base url> <manifest.json> <props dir>
 *
 *   - Pat registers a passkey (the software authenticator; its key goes in the manifest).
 *   - Nina turns on 2FA through Fortify's routes (secret and recovery codes recorded).
 *   - An MCP app registers, Olivia approves it, the app takes an access and a refresh token.
 *   - A machine enrols with a CSR (POST /api/daemon/enrol) and the gateway says hello.
 *   - Adam signs in with "remember me": his cookies are kept to replay against Next.
 *   - Every page of pages.ts is rendered and its Inertia props saved to <props dir>.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { buildCsr, commonNameOnly, toPem } from '../../src/server/support/daemon/x509';
import { SoftAuthenticator } from '../../tests/Support/SoftAuthenticator';
import { Client, getWithHost, readManifest, totp, writeManifest, type Manifest } from './client';
import { pages, type Viewer } from './pages';

const [base, manifestFile, propsDir] = process.argv.slice(2);
if (!base || !manifestFile || !propsDir) throw new Error('usage: php-http.ts <base> <manifest> <props dir>');
const m: Manifest = readManifest(manifestFile);
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failures.push(what);
};

async function signedIn(email: string, password: string, extra: Record<string, unknown> = {}): Promise<Client> {
    const c = new Client(base, email);
    const res = await c.login(email, password, extra);
    if (res.status !== 302 && res.status !== 409) throw new Error(`PHP sign-in for ${email} answered ${res.status}: ${res.body.slice(0, 300)}`);
    return c;
}

async function passkey(): Promise<void> {
    const url = new URL(base);
    const auth = new SoftAuthenticator(url.hostname, base);
    const pat = await signedIn(m.new.pat.email, m.new.pat.password);
    await pat.confirmPassword(m.new.pat.password);
    const options = await pat.get('/user/passkeys/options', { headers: { Accept: 'application/json' } });
    check(options.status === 200, `PHP passkey options (${options.status})`);
    const credential = auth.register(options.json<{ options: { challenge: string } }>().options);
    const store = await pat.post('/user/passkeys', { name: 'Laptop', credential }, { headers: { Accept: 'application/json' } });
    check(store.status >= 200 && store.status < 300, `PHP stores the passkey (${store.status} ${store.body.slice(0, 200)})`);
    // Sign in with it once on PHP, so the stored counter moves on.
    const guest = new Client(base, 'pat-passkey');
    const login = await guest.get('/passkeys/login/options', { headers: { Accept: 'application/json' } });
    const handle = crypto.createHmac('sha256', process.env.APP_KEY ?? '').update(`users|${m.new.pat.id}`).digest();
    const assertion = auth.assert(login.json<{ options: { challenge: string } }>().options, handle);
    const res = await guest.post('/passkeys/login', { credential: assertion, remember: true }, { headers: { Accept: 'application/json' } });
    check(res.status === 200 || res.status === 302, `PHP passkey sign-in (${res.status} ${res.body.slice(0, 200)})`);
    m.passkey = {
        pem: auth.key.export({ format: 'pem', type: 'pkcs8' }).toString(),
        credentialId: auth.credentialId.toString('base64url'),
        counter: auth.counter,
        rpId: auth.rpId,
        origin: auth.origin,
    };
}

async function twoFactor(): Promise<void> {
    const nina = await signedIn(m.new.nina.email, m.new.nina.password);
    await nina.confirmPassword(m.new.nina.password);
    const json = { headers: { Accept: 'application/json' } };
    const enable = await nina.post('/user/two-factor-authentication', {}, json);
    check(enable.status === 200, `PHP enables 2FA (${enable.status})`);
    const secret = (await nina.get('/user/two-factor-secret-key', json)).json<{ secretKey: string }>().secretKey;
    const confirm = await nina.post('/user/confirmed-two-factor-authentication', { code: totp(secret) }, json);
    check(confirm.status === 200, `PHP confirms 2FA (${confirm.status} ${confirm.body.slice(0, 200)})`);
    const codes = (await nina.get('/user/two-factor-recovery-codes', json)).json<string[]>();
    check(Array.isArray(codes) && codes.length === 8, 'PHP lists 8 recovery codes');
    m.new.nina.secret = secret;
    m.new.nina.recovery_codes = codes;
    m.new.nina.last_totp_at = Date.now();
}

async function oauth(): Promise<void> {
    const redirect = 'http://127.0.0.1:33418/callback';
    const app = new Client(base, 'mcp-app');
    const reg = await app.post('/oauth/register', { client_name: 'Upgrade sim app', redirect_uris: [redirect], token_endpoint_auth_method: 'none' });
    check(reg.status === 201 || reg.status === 200, `PHP registers an OAuth client (${reg.status} ${reg.body.slice(0, 200)})`);
    const clientId = reg.json<{ client_id: string }>().client_id;
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const owner = await signedIn(m.old.owner.email, m.old.owner.password);
    const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'sim',
        resource: `${base}/${m.old.workspace.slug}/mcp`,
    });
    const show = await owner.get(`/oauth/authorize?${q}`);
    const page = show.page();
    check(page?.component === 'auth/OAuthAuthorize', `PHP shows the consent page (${show.status} ${page?.component})`);
    const approve = await owner.post(
        '/oauth/authorize',
        { request: page?.props.request, decision: 'approve', workspace: m.old.workspace.id, write: true, commands: false },
        { inertia: true },
    );
    const back = new URL(approve.location ?? 'http://none/');
    const code = back.searchParams.get('code');
    check(!!code, `PHP approves and redirects with a code (${approve.status} ${approve.location})`);
    const token = await app.request('POST', '/oauth/token', {
        form: { grant_type: 'authorization_code', code: code ?? '', code_verifier: verifier, client_id: clientId, redirect_uri: redirect },
        headers: { Accept: 'application/json' },
    });
    check(token.status === 200, `PHP issues OAuth tokens (${token.status} ${token.body.slice(0, 200)})`);
    const t = token.json<{ access_token: string; refresh_token: string }>();
    m.oauth = { client_id: clientId, redirect, access_token: t.access_token, refresh_token: t.refresh_token };
}

async function daemon(): Promise<void> {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const csr = toPem(buildCsr(commonNameOnly('daemon-host'), privateKey, publicKey), 'CERTIFICATE REQUEST');
    const c = new Client(base, 'daemon');
    const enrol = await c.post('/api/daemon/enrol', {
        token: m.new.join_token,
        csr,
        daemon_version: '0.1.1',
        protocol_majors: [1],
        facts: { hostname: 'daemon-host', os: 'ubuntu', os_version: '24.04', arch: 'x86_64', cpu_cores: 2, memory_bytes: 4294967296 },
    });
    check(enrol.status === 201, `PHP enrols a machine (${enrol.status} ${enrol.body.slice(0, 200)})`);
    const body = enrol.json<{ machine_id: string; certificate: string }>();
    const serial = new crypto.X509Certificate(body.certificate).serialNumber.toLowerCase().replace(/^0+/, '') || '0';
    const hello = await c.post(
        '/api/gateway/hello',
        { serial, hello: { machine_id: body.machine_id, daemon_version: '0.1.1', supported_majors: [1], facts: { hostname: 'daemon-host' } } },
        { headers: { 'X-Gateway-Secret': process.env.DAEMON_GATEWAY_SECRET ?? '' } },
    );
    check(hello.status === 200, `PHP accepts the gateway hello (${hello.status} ${hello.body.slice(0, 200)})`);
    const ingest = await c.post(
        `/api/gateway/machines/${body.machine_id}/ingest`,
        { envelopes: [{ v: 1, kind: 'heartbeat', payload: { daemon_version: '0.1.1' } }] },
        { headers: { 'X-Gateway-Secret': process.env.DAEMON_GATEWAY_SECRET ?? '' } },
    );
    check(ingest.status === 200, `PHP accepts a heartbeat (${ingest.status} ${ingest.body.slice(0, 200)})`);
    m.daemon = { machine_uid: body.machine_id, serial, certificate: body.certificate, key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
}

async function loginShape(): Promise<void> {
    const c = new Client(base, 'login-shape');
    const res = await c.login(m.new.mia.email, m.new.mia.password);
    m.php_login = { status: res.status, location: res.location };
    const home = await c.get(`/${m.old.workspace.slug}`);
    check(home.status === 200, `PHP signs Mia in without remember me (${home.status})`);
    m.cookies = { ...(m.cookies ?? {}), mia: Object.fromEntries(c.jar) };
}

async function rememberMe(): Promise<void> {
    const adam = await signedIn(m.new.admin.email, m.new.admin.password, { remember: true });
    const home = await adam.get(`/${m.old.workspace.slug}`);
    check(home.status === 200, `PHP signs Adam in with remember me (${home.status})`);
    m.cookies = { ...(m.cookies ?? {}), adam: Object.fromEntries(adam.jar) };
}

async function capture(): Promise<void> {
    fs.mkdirSync(propsDir, { recursive: true });
    const viewers: Record<Viewer, Client> = {
        guest: new Client(base, 'guest'),
        owner: await signedIn(m.old.owner.email, m.old.owner.password),
        member: await signedIn(m.new.mia.email, m.new.mia.password),
        custom: await signedIn(m.new.cora.email, m.new.cora.password),
        invitee: await signedIn(m.new.ivy.email, m.new.ivy.password),
    };
    await viewers.owner.confirmPassword(m.old.owner.password);
    // The id of the machine enrolled above, for its page.
    if (m.daemon && !m.daemon.machine_id) {
        const db = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: 'serveros', password: 'serveros', database: 'serveros' });
        await db.connect();
        const row = await db.query<{ id: number }>('select id from machines where uid = $1', [m.daemon.machine_uid]);
        await db.end();
        m.daemon.machine_id = Number(row.rows[0]?.id);
    }
    for (const visit of pages(m)) {
        const res = await viewers[visit.as].get(visit.url);
        const page = res.page();
        const ok = res.status === (visit.status ?? 200) && page?.component === visit.component;
        check(ok, `PHP renders ${visit.key} (${res.status} ${page?.component ?? res.location ?? ''})`);
        if (page) fs.writeFileSync(path.join(propsDir, `${visit.key}.json`), JSON.stringify(page.props, null, 2));
    }
}

async function links(): Promise<void> {
    const domain = await getWithHost(`${base}/`, m.new.domain.hostname);
    check(domain.status === 200 && domain.body.includes('Web status'), `PHP serves the status page on its own domain (${domain.status} ${domain.location ?? ''})`);
    for (const url of [m.old.unsubscribe_url, m.new.unsubscribe_url]) {
        const res = await fetch(url, { redirect: 'manual' });
        check(res.status === 200, `PHP verifies the signed link ${url.slice(0, 60)} (${res.status})`);
    }
}

async function main(): Promise<void> {
    await links();
    await passkey();
    await twoFactor();
    await oauth();
    await daemon();
    await rememberMe();
    await loginShape();
    writeManifest(manifestFile, m);
    await capture();
    writeManifest(manifestFile, m);
    if (failures.length) {
        console.error(`\n${failures.length} PHP-side step(s) failed:\n  ${failures.join('\n  ')}`);
        process.exit(1);
    }
}

main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
});
