/**
 * MakesHttpRequests for Vitest: requests go through the real kernel (global
 * middleware, route middleware, handlers, Inertia) without a Next.js server.
 * State (headers, cookies, acting user, withoutDefer...) persists for the
 * test like Laravel's TestCase, and resets before each test.
 *
 *   actingAs(user);
 *   (await get(route('machines.index', { workspace }))).assertOk().assertInertia((p) => p.component('workspace/Machines'));
 *   (await postJson('/api/v1/machines', { name: 'web' })).assertCreated();
 *   (await withHeaders({ 'X-Gateway-Secret': 's' }).post(url, body)).assertOk();
 */
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { handle } from '@/server/http/kernel';
import { Request, setNested, type UploadedFile } from '@/server/http/Request';
import { ArraySessionHandler, Session } from '@/server/http/session';
import type { Model } from '@/server/orm/Model';
import { Auth } from '@/server/auth';
import { encryptCookieForTest } from '@/server/http/middleware/EncryptCookies';
import { TestResponse } from './TestResponse';

type Bag = Record<string, unknown>;

function authHooks(): { actingAs(user: Model | null): void; lastUser(): Model | null } {
    return Auth as unknown as { actingAs(user: Model | null): void; lastUser(): Model | null };
}

/** withCookie(): encrypted like Laravel's (EncryptCookies' exceptions stay plain). */
async function prepareCookies(cookies: Record<string, string>, encrypt: boolean): Promise<Record<string, string>> {
    if (!encrypt) return cookies;
    return Object.fromEntries(Object.entries(cookies).map(([k, v]) => [k, encryptCookieForTest(k, v)]));
}

export function testSession(): Session {
    if (!app.bound('session.store')) {
        const handler = new ArraySessionHandler();
        const session = new Session(Session.generateId(), String(config('session.cookie', 'serveros-session')), handler);
        app.instance('session.store', session);
    }
    return app.make<Session>('session.store');
}

export class TestClient {
    protected defaultHeaders: Record<string, string> = {};
    protected defaultCookies: Record<string, string> = {};
    protected credentials = false;
    protected jsonCall = false;
    protected unencryptedCookies: Record<string, string> = {};
    protected serverVariables: Record<string, string> = {};
    protected followRedirects = false;
    protected withoutDeferFlag = false;
    protected referer: string | null = null;
    protected sessionStarted = false;

    withHeaders(headers: Record<string, string>): this {
        Object.assign(this.defaultHeaders, headers);
        return this;
    }
    withHeader(name: string, value: string): this {
        this.defaultHeaders[name] = value;
        return this;
    }
    withoutHeader(name: string): this {
        delete this.defaultHeaders[name];
        return this;
    }
    withToken(token: string, type = 'Bearer'): this {
        return this.withHeader('Authorization', `${type} ${token}`);
    }
    withBasicAuth(user: string, password: string): this {
        return this.withToken(Buffer.from(`${user}:${password}`).toString('base64'), 'Basic');
    }
    withoutToken(): this {
        return this.withoutHeader('Authorization');
    }
    flushHeaders(): this {
        this.defaultHeaders = {};
        return this;
    }
    /** $_SERVER values: REMOTE_ADDR sets the IP, HTTP_* become headers. */
    withServerVariables(server: Record<string, string>): this {
        Object.assign(this.serverVariables, server);
        return this;
    }
    withCookie(name: string, value: string): this {
        this.defaultCookies[name] = value;
        return this;
    }
    withCookies(cookies: Record<string, string>): this {
        Object.assign(this.defaultCookies, cookies);
        return this;
    }
    /** $this->withCredentials(): JSON requests send the default cookies too. */
    withCredentials(): this {
        this.credentials = true;
        return this;
    }
    withUnencryptedCookie(name: string, value: string): this {
        this.unencryptedCookies[name] = value;
        return this;
    }
    withUnencryptedCookies(cookies: Record<string, string>): this {
        Object.assign(this.unencryptedCookies, cookies);
        return this;
    }
    /** Put data in the test's session (persists across requests, like Laravel's array session in tests). */
    withSession(data: Bag): this {
        testSession().put(data);
        return this;
    }
    flushSession(): this {
        testSession().flush();
        return this;
    }
    from(url: string): this {
        this.referer = url;
        testSession().setPreviousUrl(url);
        return this;
    }
    followingRedirects(): this {
        this.followRedirects = true;
        return this;
    }
    withoutDefer(): this {
        this.withoutDeferFlag = true;
        return this;
    }
    withoutVite(): this {
        return this;
    }

    /** $this->actingAs($user): every following request is signed in as `user` (chainable, like Laravel). */
    actingAs(user: Model, _guard?: string): this {
        authHooks().actingAs(user);
        return this;
    }

    /** prepareUrlForRequest: relative URIs resolve against APP_URL. */
    protected prepareUrl(uri: string): string {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(uri)) return uri;
        const base = String(config('app.url')).replace(/\/+$/, '');
        const p = uri.replace(/^\/+/, '');
        return p ? `${base}/${p}` : base;
    }

    async call(method: string, uri: string, parameters: Bag = {}, cookies: Record<string, string> = {}, files: Record<string, UploadedFile | UploadedFile[]> = {}, server: Record<string, string> = {}, content: string | Buffer | null = null): Promise<TestResponse> {
        const url = new URL(this.prepareUrl(uri));
        const m = method.toUpperCase();
        const headers = new Headers({ 'user-agent': 'Symfony' });
        const serverVars = { ...this.serverVariables, ...server };
        for (const [k, v] of Object.entries(serverVars)) {
            if (k.startsWith('HTTP_')) headers.set(k.slice(5).toLowerCase().replace(/_/g, '-'), v);
            else if (k === 'CONTENT_TYPE') headers.set('content-type', v);
        }
        for (const [k, v] of Object.entries(this.defaultHeaders)) headers.set(k, v);
        if (this.referer && !headers.has('referer')) headers.set('referer', this.referer);
        if (serverVars.HTTP_HOST) url.host = serverVars.HTTP_HOST;

        let query: Bag = {};
        let body: Bag = {};
        if (m === 'GET' || m === 'HEAD') {
            for (const [k, v] of Object.entries(parameters)) setNested(query, k, v);
            for (const [k, v] of flattenQuery(parameters)) url.searchParams.set(k, v);
            query = {};
        } else {
            body = parameters;
        }
        // Request::getInputSource(): a JSON request's input is its content when content is given.
        if (content !== null && Object.keys(parameters).length === 0 && m !== 'GET' && m !== 'HEAD' && /[/+]json/.test(headers.get('content-type') ?? '')) {
            try {
                const parsed: unknown = JSON.parse(Buffer.isBuffer(content) ? content.toString('utf8') : content);
                if (parsed !== null && typeof parsed === 'object') body = { ...(parsed as Bag) };
            } catch {
                // Not JSON: Laravel's json() is empty, so the parameters stay.
            }
        }

        // MakesHttpRequests: JSON requests carry the default cookies only withCredentials().
        const sendDefaults = !this.jsonCall || this.credentials;
        const allCookies = {
            ...(await prepareCookies({ ...(sendDefaults ? this.defaultCookies : {}), ...cookies }, true)),
            ...(sendDefaults ? this.unencryptedCookies : {}),
        };
        const session = testSession();
        const req = new Request(url.toString(), {
            method: m,
            headers,
            query,
            body,
            files,
            cookies: allCookies,
            rawBody: Buffer.isBuffer(content) ? content.toString('utf8') : (content ?? (headers.get('content-type')?.includes('json') ? JSON.stringify(parameters) : '')),
            rawBytes: Buffer.isBuffer(content) ? content : undefined,
            ip: serverVars.REMOTE_ADDR ?? '127.0.0.1',
        });
        const res = await handle(req, { scope: { testing: true, 'inertia.withoutDefer': this.withoutDeferFlag } });
        const text = await bodyText(res.body);
        let response = new TestResponse(res, text, req, session, req.root());
        if (this.followRedirects) {
            // MakesHttpRequests::followRedirects: it applies to this request only.
            this.followRedirects = false;
            let hops = 0;
            while (response.status >= 300 && response.status < 400 && response.headers.get('location') && hops++ < 20) {
                response = await this.call('GET', response.headers.get('location')!, {}, {}, {}, {});
            }
        }
        return response;
    }

    get(uri: string, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('GET', uri));
    }
    getJson(uri: string, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.json('GET', uri, {}, headers);
    }
    post(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('POST', uri, data));
    }
    postJson(uri: string, data: Bag | unknown[] = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.json('POST', uri, data, headers);
    }
    put(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('PUT', uri, data));
    }
    putJson(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.json('PUT', uri, data, headers);
    }
    patch(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('PATCH', uri, data));
    }
    patchJson(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.json('PATCH', uri, data, headers);
    }
    delete(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('DELETE', uri, data));
    }
    deleteJson(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.json('DELETE', uri, data, headers);
    }
    options(uri: string, data: Bag = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('OPTIONS', uri, data));
    }
    head(uri: string, headers: Record<string, string> = {}): Promise<TestResponse> {
        return this.withHeadersOnce(headers, () => this.call('HEAD', uri));
    }

    /** JSON request (Content-Type/Accept application/json), like $this->json(). */
    async json(method: string, uri: string, data: Bag | unknown[] = {}, headers: Record<string, string> = {}): Promise<TestResponse> {
        const content = JSON.stringify(data);
        this.jsonCall = true;
        return this.withHeadersOnce({ 'Content-Type': 'application/json', Accept: 'application/json', 'Content-Length': String(Buffer.byteLength(content)), ...headers }, () =>
            this.call(method, uri, method.toUpperCase() === 'GET' ? (data as Bag) : Array.isArray(data) ? { ...data } : data, {}, {}, {}, content),
        );
    }

    protected async withHeadersOnce<T>(headers: Record<string, string>, fn: () => Promise<T>): Promise<T> {
        const saved = { ...this.defaultHeaders };
        Object.assign(this.defaultHeaders, headers);
        try {
            return await fn();
        } finally {
            this.defaultHeaders = saved;
            this.jsonCall = false;
        }
    }
}

function flattenQuery(params: Bag, prefix = ''): [string, string][] {
    const out: [string, string][] = [];
    for (const [k, v] of Object.entries(params)) {
        const key = prefix ? `${prefix}[${k}]` : k;
        if (v === null || v === undefined) continue;
        if (typeof v === 'object') out.push(...flattenQuery(v as Bag, key));
        else out.push([key, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)]);
    }
    return out;
}

async function bodyText(body: BodyInit | null): Promise<string> {
    if (body === null || body === undefined) return '';
    if (typeof body === 'string') return body;
    return new Response(body).text();
}

let client = new TestClient();

/** The test's client (reset before each test). */
export function testClient(): TestClient {
    return client;
}

export function resetTestClient(): void {
    client = new TestClient();
}

// Function-style API mirroring `$this->get(...)` etc.
export const get = (uri: string, headers?: Record<string, string>) => client.get(uri, headers);
export const getJson = (uri: string, headers?: Record<string, string>) => client.getJson(uri, headers);
export const post = (uri: string, data?: Bag, headers?: Record<string, string>) => client.post(uri, data, headers);
export const postJson = (uri: string, data?: Bag | unknown[], headers?: Record<string, string>) => client.postJson(uri, data, headers);
export const put = (uri: string, data?: Bag, headers?: Record<string, string>) => client.put(uri, data, headers);
export const putJson = (uri: string, data?: Bag, headers?: Record<string, string>) => client.putJson(uri, data, headers);
export const patch = (uri: string, data?: Bag, headers?: Record<string, string>) => client.patch(uri, data, headers);
export const patchJson = (uri: string, data?: Bag, headers?: Record<string, string>) => client.patchJson(uri, data, headers);
export const del = (uri: string, data?: Bag, headers?: Record<string, string>) => client.delete(uri, data, headers);
export const deleteJson = (uri: string, data?: Bag, headers?: Record<string, string>) => client.deleteJson(uri, data, headers);
export const options = (uri: string, data?: Bag, headers?: Record<string, string>) => client.options(uri, data, headers);
export const json = (method: string, uri: string, data?: Bag | unknown[], headers?: Record<string, string>) => client.json(method, uri, data, headers);
export const call = (...args: Parameters<TestClient['call']>) => client.call(...args);
export const withHeaders = (headers: Record<string, string>) => client.withHeaders(headers);
export const withHeader = (name: string, value: string) => client.withHeader(name, value);
export const withToken = (token: string, type?: string) => client.withToken(token, type);
export const withSession = (data: Bag) => client.withSession(data);
export const withCookie = (name: string, value: string) => client.withCookie(name, value);
export const withCookies = (cookies: Record<string, string>) => client.withCookies(cookies);
export const withCredentials = () => client.withCredentials();
export const withUnencryptedCookie = (name: string, value: string) => client.withUnencryptedCookie(name, value);
export const withServerVariables = (server: Record<string, string>) => client.withServerVariables(server);
export const from = (url: string) => client.from(url);
export const followingRedirects = () => client.followingRedirects();
export const withoutDefer = () => client.withoutDefer();
export const flushSession = () => client.flushSession();
export const actingAs = (user: Model, guard?: string) => client.actingAs(user, guard);
export const be = actingAs;

/** assertAuthenticated / assertGuest / assertAuthenticatedAs (the guard user as of the last request or actingAs). */
export async function authenticatedUser(): Promise<Model | null> {
    return authHooks().lastUser();
}

export async function assertAuthenticated(): Promise<void> {
    if ((await authenticatedUser()) === null) throw new Error('The user is not authenticated');
}

export async function assertGuest(): Promise<void> {
    if ((await authenticatedUser()) !== null) throw new Error('The user is authenticated');
}

export async function assertAuthenticatedAs(user: Model): Promise<void> {
    const current = await authenticatedUser();
    if (current === null) throw new Error('The current user is not authenticated.');
    if (current.constructor !== user.constructor || current.getKey() !== user.getKey()) throw new Error('The currently authenticated user is not who was expected');
}
