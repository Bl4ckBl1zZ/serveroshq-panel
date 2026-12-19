/**
 * Mirrors tests/Support/FakeOpenBao.php.
 *
 * A small stand-in for OpenBao's HTTP API (/v1): health, AppRole login,
 * token lookup and revoke, and the mounts a token can see, so tests never
 * call a real OpenBao. It records every call with the token and namespace
 * it came with. Its failures are the ones a real OpenBao 2.x dev server
 * gives: 404 "namespace not found" for a namespace it doesn't have, 403
 * "permission denied" for a login at a path with no AppRole, 400 "invalid
 * role or secret ID" for IDs it doesn't accept, 473 from sys/health on a
 * performance standby unless perfstandbyok is asked for.
 *
 *   const bao = FakeOpenBao.install();
 *   bao.sealed = true;
 *   expect(bao.called()).toEqual(['GET sys/health']);
 */
import { type FakeValue, Http, parseStr, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import type { Options } from '@/server/httpClient/PendingRequest';
import { travel } from '@/server/laravel/clock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface OpenBaoCall {
    method: string;
    host: string;
    path: string;
    token: string | null;
    namespace: string | null;
    wrap: string | null;
    body: Json;
    /** What the request was allowed to wait, in seconds, as the HTTP client was handed it. */
    timeout: number | null;
}

/** PHP `(int) $value` on a query string value: leading digits, else 0. */
function toInt(value: unknown): number {
    if (typeof value === 'number') return Math.trunc(value);
    const n = parseInt(String(value).trim(), 10);
    return Number.isNaN(n) ? 0 : n;
}

export class FakeOpenBao {
    static readonly TOKEN = 's.fake-openbao-token-for-tests';

    static readonly ROLE_ID = 'fake-role-id-0000-4000-8000';

    static readonly SECRET_ID = 'fake-secret-id-for-tests-0000';

    static readonly LOGIN_TOKEN = 's.fake-openbao-login-token';

    sealed = false;

    initialized = true;

    performanceStandby = false;

    /** When true, the TLS handshake fails the way curl does for a certificate it doesn't trust. */
    untrusted = false;

    /** The namespaces it has, besides the root one. */
    namespaces: string[] = ['team-a'];

    /** Where AppRole is turned on (auth/{path}), null when it isn't. */
    approle: string | null = 'approle';

    /** How many more logins the secret ID allows, null for no limit. */
    secretIdUses: number | null = null;

    /** A 400 OpenBao gives for the login instead of a token, like a CIDR the secret ID is bound to; '' for one with no body. */
    loginRefused: string | null = null;

    policies: string[] = ['default', 'serveros-read'];

    expires: string | null = '2027-01-15T10:00:00Z';

    /** The mounts the token's policy reaches. */
    mounts: Record<string, { type: string; options: Record<string, string> | null }> = { secret: { type: 'kv', options: { version: '2' } } };

    /** Secrets by API path (secret/data/shop), the keys a read returns. */
    secrets: Record<string, Record<string, unknown>> = {};

    /** Newest versions by metadata path (secret/metadata/shop). */
    versions: Record<string, number> = {};
    created: Record<string, string> = {};
    deleted: Record<string, string> = {};
    destroyed: string[] = [];

    /** API paths the token's policy can't read. */
    unreadable: string[] = [];

    /** API paths where it takes the connection and never answers, so the client times out. */
    hanging: string[] = [];

    /** How long each call takes, in seconds, by moving the app's clock on: a slow OpenBao without a slow test. */
    takes = 0;

    /** Whether something in front of it drops X-Vault-Wrap-TTL, so a read the panel asked for wrapped answers with the plain secret. */
    dropsWrapHeader = false;

    /** The wrapping tokens handed out. */
    wrapped: { token: string; path: string; ttl: string }[] = [];

    /** When OpenBao says a wrapping token was made (wrap_info's creation_time, RFC 3339 with nanoseconds), or null to leave it out. */
    wrapCreated: string | null = '2026-12-06T09:00:00.123456789Z';

    calls: OpenBaoCall[] = [];

    static install(hosts: string[] = ['bao.example.com:8200', '10.0.0.7:8200']): FakeOpenBao {
        const fake = new FakeOpenBao();
        Http.preventStrayRequests();
        const routes: Record<string, (request: Request, options: Options) => FakeValue> = {};
        for (const host of hosts) {
            routes[`${host}/v1/*`] = (request: Request, options: Options) => fake.api(request, options);
        }
        Http.fake(routes);

        return fake;
    }

    called(): string[] {
        return this.calls.map((call) => call.method + ' ' + call.path);
    }

    api(request: Request, options: Options = {}): FakeValue {
        const url = parseUri(request.url());
        const path = url.path.slice('/v1/'.length);
        const method = request.method().toUpperCase();
        const body = request.data();
        const token = request.header('X-Vault-Token')[0] ?? null;
        this.calls.push({
            method,
            host: url.host,
            path,
            token,
            namespace: request.header('X-Vault-Namespace')[0] ?? null,
            wrap: request.header('X-Vault-Wrap-TTL')[0] ?? null,
            body: body !== null && typeof body === 'object' ? body : [],
            timeout: typeof options.timeout === 'number' ? options.timeout : null,
        });
        const known = token === FakeOpenBao.TOKEN || token === FakeOpenBao.LOGIN_TOKEN;
        const namespace = this.calls[this.calls.length - 1].namespace;
        if (this.takes > 0) {
            travel(Math.round(this.takes * 1000));
        }
        if (this.hanging.includes(path)) {
            return Http.failedConnection('cURL error 28: Operation timed out after 5001 milliseconds with 0 bytes received')(request);
        }

        if (this.untrusted) {
            return Http.failedConnection('cURL error 60: SSL certificate problem: self-signed certificate (see https://curl.haxx.se/libcurl/c/libcurl-errors.html)')(request);
        }
        if (method === 'GET' && path === 'sys/health') {
            return this.health(url.query);
        }
        if (namespace !== null && !this.namespaces.includes(namespace.replace(/^\/+|\/+$/g, ''))) {
            return Http.response({ errors: ['namespace not found'] }, 404);
        }
        if (method === 'POST' && this.approle !== null && path === 'auth/' + this.approle + '/login') {
            return this.login(body ?? {});
        }
        if (!known) {
            return Http.response({ errors: ['permission denied'] }, 403);
        }
        if (method === 'GET' && path === 'auth/token/lookup-self') {
            return Http.response({ data: { policies: this.policies, expire_time: this.expires } });
        }
        if (method === 'POST' && path === 'auth/token/revoke-self') {
            return Http.response(null, 204);
        }
        if (method === 'GET' && path.startsWith('sys/internal/ui/mounts/')) {
            return this.mount(path.slice('sys/internal/ui/mounts/'.length));
        }
        if (method === 'GET' && this.unreadable.includes(path)) {
            return Http.response({ errors: ['1 error occurred:\\n\\t* permission denied\\n\\n'] }, 403);
        }
        if (method === 'GET' && path in this.secrets) {
            return this.secret(path, this.dropsWrapHeader ? null : this.calls[this.calls.length - 1].wrap);
        }
        if (method === 'GET' && path in this.versions) {
            return this.version(path);
        }

        return Http.response({ errors: ['unsupported path'] }, 404);
    }

    /** A secret's metadata: its newest version, never a value. */
    private version(path: string): FakeValue {
        const current = this.versions[path];
        return Http.response({ data: {
            current_version: current,
            created_time: this.created[path],
            versions: { [current]: { deletion_time: this.deleted[path], destroyed: this.destroyed.includes(path) } },
        } });
    }

    /** A read of a secret: its keys, or, asked for wrapped, only a single-use token for them. */
    private secret(path: string, wrapTtl: string | null): FakeValue {
        const data = path.includes('/data/') ? { data: this.secrets[path], metadata: { version: 1 } } : this.secrets[path];
        if (wrapTtl === null) {
            return Http.response({ data });
        }
        const token = 's.wrap-' + (this.wrapped.length + 1);
        this.wrapped.push({ token, path, ttl: wrapTtl });
        const info: Record<string, unknown> = { token, ttl: toInt(wrapTtl), creation_time: this.wrapCreated, creation_path: path };

        return Http.response({ data: null, wrap_info: Object.fromEntries(Object.entries(info).filter(([, value]) => value !== null)) });
    }

    private login(body: Json): FakeValue {
        if (this.loginRefused !== null) {
            return Http.response(this.loginRefused === '' ? null : { errors: [this.loginRefused] }, 400);
        }
        if ((body.role_id ?? null) !== FakeOpenBao.ROLE_ID || (body.secret_id ?? null) !== FakeOpenBao.SECRET_ID || this.secretIdUses === 0) {
            return Http.response({ errors: ['invalid role or secret ID'] }, 400);
        }
        if (this.secretIdUses !== null) {
            this.secretIdUses--;
        }

        return Http.response({ auth: { client_token: FakeOpenBao.LOGIN_TOKEN, token_policies: this.policies, policies: this.policies, lease_duration: 3600 } });
    }

    /** Like OpenBao, 503 when sealed, 501 when new and 473 on a performance standby, unless the query asks for another code. */
    private health(query: string): FakeValue {
        const asked = parseStr(query);
        let status: number;
        if (!this.initialized) {
            status = toInt(asked.uninitcode ?? 501);
        } else if (this.sealed) {
            status = toInt(asked.sealedcode ?? 503);
        } else if (this.performanceStandby) {
            status = (asked.perfstandbyok ?? '') === 'true' ? 200 : toInt(asked.performancestandbycode ?? 473);
        } else {
            status = 200;
        }

        return Http.response(
            {
                initialized: this.initialized,
                sealed: this.sealed,
                standby: this.performanceStandby,
                performance_standby: this.performanceStandby,
                version: '2.4.1',
                cluster_name: 'bao-prod',
            },
            status,
        );
    }

    /** Like OpenBao, it answers for any path inside a mount, with the mount's own path. */
    private mount(path: string): FakeValue {
        for (const [mount, details] of Object.entries(this.mounts)) {
            if (path === mount || path.startsWith(mount + '/')) {
                return Http.response({ data: { ...details, path: mount + '/' } });
            }
        }

        return Http.response({ errors: ['preflight capability check returned 403, please ensure client’s policies grant access to path "' + path + '/"'] }, 403);
    }
}
