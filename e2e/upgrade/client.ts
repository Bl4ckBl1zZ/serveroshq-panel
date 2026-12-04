/**
 * A small browser-like HTTP client for the upgrade simulation (port/scripts/upgrade-sim.sh):
 * a cookie jar, Laravel's XSRF-TOKEN header, manual redirects, and the Inertia page object of
 * an HTML answer. It talks to the PHP panel before the upgrade and to Next after it, the same way.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export interface Answer {
    status: number;
    headers: Headers;
    body: string;
    location: string | null;
    json<T = unknown>(): T;
    /** The Inertia page object (`data-page`) of an HTML answer, or the JSON of an Inertia answer. */
    page(): InertiaPage | null;
}

export interface InertiaPage {
    component: string;
    props: Record<string, unknown>;
    url: string;
    version: string | null;
}

function decodeHtml(s: string): string {
    return s
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

export function pageOf(body: string): InertiaPage | null {
    const script = /<script[^>]*data-page="app"[^>]*>([\s\S]*?)<\/script>/.exec(body);
    if (script) return JSON.parse(script[1]) as InertiaPage;
    const attr = /data-page="([^"]*)"/.exec(body);
    if (attr) return JSON.parse(decodeHtml(attr[1])) as InertiaPage;
    try {
        const json = JSON.parse(body) as InertiaPage;
        return json && typeof json === 'object' && 'component' in json ? json : null;
    } catch {
        return null;
    }
}

export class Client {
    jar = new Map<string, string>();

    constructor(
        public base: string,
        public name = 'client',
    ) {}

    cookie(name: string): string | undefined {
        return this.jar.get(name);
    }

    private store(headers: Headers): void {
        for (const line of headers.getSetCookie()) {
            const [pair, ...attrs] = line.split(';');
            const eq = pair.indexOf('=');
            const name = pair.slice(0, eq).trim();
            const value = pair.slice(eq + 1).trim();
            const expired = attrs.some((a) => /^\s*max-age=(0|-)/i.test(a)) || attrs.some((a) => /^\s*expires=.*1970/i.test(a));
            if (expired || value === '' || value === 'deleted') this.jar.delete(name);
            else this.jar.set(name, value);
        }
    }

    async request(
        method: string,
        url: string,
        opts: { json?: unknown; form?: Record<string, string>; headers?: Record<string, string>; inertia?: boolean; follow?: boolean } = {},
    ): Promise<Answer> {
        const target = url.startsWith('http') ? url : this.base + url;
        const headers: Record<string, string> = { Accept: 'text/html,application/json', Origin: this.base, Referer: this.base + '/', ...opts.headers };
        if (this.jar.size) headers.Cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
        const xsrf = this.jar.get('XSRF-TOKEN');
        if (xsrf && method !== 'GET') headers['X-XSRF-TOKEN'] = decodeURIComponent(xsrf);
        let body: string | undefined;
        if (opts.json !== undefined) {
            body = JSON.stringify(opts.json);
            headers['Content-Type'] = 'application/json';
            headers.Accept = headers.Accept === 'text/html,application/json' ? 'application/json' : headers.Accept;
        } else if (opts.form) {
            body = new URLSearchParams(opts.form).toString();
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
        if (opts.inertia) {
            headers['X-Inertia'] = 'true';
            headers['X-Requested-With'] = 'XMLHttpRequest';
            headers.Accept = 'text/html, application/xhtml+xml';
        }
        const res = await fetch(target, { method, headers, body, redirect: 'manual' });
        this.store(res.headers);
        const text = await res.text();
        const location = res.headers.get('location') ?? res.headers.get('x-inertia-location');
        const answer: Answer = {
            status: res.status,
            headers: res.headers,
            body: text,
            location,
            json: <T>() => JSON.parse(text) as T,
            page: () => pageOf(text),
        };
        if (opts.follow && location && res.status >= 300 && res.status < 400) {
            return this.request('GET', new URL(location, target).toString(), { follow: true, headers: opts.headers });
        }
        return answer;
    }

    get(url: string, opts: Parameters<Client['request']>[2] = {}) {
        return this.request('GET', url, opts);
    }

    inertiaVersion: string | null = null;

    /** An Inertia visit (X-Inertia JSON); on the 409 for a new asset version, once more with it. */
    async visit(url: string): Promise<Answer> {
        const headers = (): Record<string, string> => (this.inertiaVersion ? { 'X-Inertia-Version': this.inertiaVersion } : {});
        let res = await this.request('GET', url, { inertia: true, headers: headers() });
        const version = res.headers.get('x-inertia-version');
        if (res.status === 409 && version && version !== this.inertiaVersion) {
            this.inertiaVersion = version;
            res = await this.request('GET', url, { inertia: true, headers: headers() });
        }
        return res;
    }

    post(url: string, json?: unknown, opts: Parameters<Client['request']>[2] = {}) {
        return this.request('POST', url, { ...opts, json });
    }

    /** GET /login first (session + XSRF cookies), then the form post. */
    async login(email: string, password: string, extra: Record<string, unknown> = {}): Promise<Answer> {
        await this.get('/login');
        return this.post('/login', { email, password, ...extra }, { inertia: true });
    }

    async confirmPassword(password: string): Promise<Answer> {
        return this.post('/user/confirm-password', { password }, { inertia: true });
    }
}

/** GET with another Host header (fetch can't set one): a workspace's own domain. */
export function getWithHost(url: string, host: string): Promise<{ status: number; body: string; location: string | null }> {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { Host: host, Accept: 'text/html' } }, (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body, location: (res.headers.location as string | undefined) ?? null }));
        });
        req.on('error', reject);
        req.end();
    });
}

/** RFC 6238 TOTP (Google2FA: SHA-1, 6 digits, 30 s). */
export function totp(secretBase32: string, at = Date.now(), step = 0): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const c of secretBase32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
    const bytes = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30) + step));
    const h = crypto.createHmac('sha1', bytes).update(counter).digest();
    const o = h[h.length - 1] & 0xf;
    const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(n % 1_000_000).padStart(6, '0');
}

export function readManifest(file: string): Manifest {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
}

export function writeManifest(file: string, manifest: Manifest): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

/** What seed.php and php-http.ts leave for the checks (see seed.php for each field). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Manifest = Record<string, any>;
