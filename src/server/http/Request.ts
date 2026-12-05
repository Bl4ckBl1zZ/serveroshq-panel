/**
 * Illuminate\Http\Request for route handlers and middleware.
 *
 *   req.input('name'), req.string('name'), req.boolean('remember'), req.all()
 *   req.user<User>(), req.session(), req.header('accept'), req.ip()
 *   req.routeParameter<Workspace>('workspace'), req.routeIs('machines.*')
 *   const data = await req.validate({ name: ['required', 'string', 'max:255'] })
 */
import type { Session } from './session';
import type { RouteDef } from './types';
import { validate as runValidation, validateWithBag as runValidationWithBag, type Attributes, type Messages, type Rules } from '@/server/laravel/validation/Validator';

type Bag = Record<string, unknown>;

export interface UploadedFile {
    name: string;
    type: string;
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
    text(): Promise<string>;
    /** Extension from the client name (getClientOriginalExtension). */
    extension(): string;
}

function toUploadedFile(file: File): UploadedFile {
    return {
        name: file.name,
        type: file.type,
        size: file.size,
        arrayBuffer: () => file.arrayBuffer(),
        text: () => file.text(),
        extension: () => (file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''),
    };
}

/** `a[b][]=1` style keys into nested objects/arrays (PHP's parse_str). */
export function setNested(target: Bag, key: string, value: unknown): void {
    const m = /^([^[]+)((?:\[[^\]]*\])*)$/.exec(key);
    if (!m || !m[2]) {
        if (key !== '__proto__') target[key] = value;
        return;
    }
    const parts = [m[1], ...[...m[2].matchAll(/\[([^\]]*)\]/g)].map((x) => x[1])];
    // `__proto__` would reach Object.prototype; other names are only walked when they are own properties.
    if (parts.includes('__proto__')) return;
    let cur: Bag | unknown[] = target;
    parts.forEach((part, i) => {
        const last = i === parts.length - 1;
        const container = cur as Bag & unknown[];
        const k: string | number = part === '' ? (Array.isArray(container) ? container.length : Object.keys(container).length) : part;
        if (last) {
            (container as Bag)[k] = value;
            return;
        }
        if (!Object.hasOwn(container, k) || (container as Bag)[k] === null || typeof (container as Bag)[k] !== 'object') {
            (container as Bag)[k] = parts[i + 1] === '' ? [] : {};
        }
        cur = (container as Bag)[k] as Bag;
    });
}

function dataGet(target: unknown, key: string): unknown {
    if (target && typeof target === 'object' && Object.hasOwn(target, key)) return (target as Bag)[key];
    let cur: unknown = target;
    for (const part of key.split('.')) {
        if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return undefined;
        cur = (cur as Bag)[part];
    }
    return cur;
}

export interface MatchedRoute {
    def: RouteDef;
    /** Raw string parameters from the URI and domain. */
    parameters: Record<string, string>;
    /** Bound values (models for implicit bindings, else the string). Filled by SubstituteBindings. */
    bound: Record<string, unknown>;
}

export interface RequestInit2 {
    method?: string;
    headers?: HeadersInit;
    query?: Bag;
    body?: Bag;
    files?: Record<string, UploadedFile | UploadedFile[]>;
    cookies?: Record<string, string>;
    rawBody?: string;
    /** The body's bytes, when they may not be text (an octet-stream upload). */
    rawBytes?: Buffer;
    ip?: string;
}

/**
 * Symfony's Request::getMethod with parameter override on (Laravel turns it
 * on): only a POST can be overridden, by the X-HTTP-Method-Override header,
 * else `_method` in the body, else in the query string. GET, HEAD, CONNECT
 * and TRACE can't be named; a name that isn't all letters keeps POST (Symfony
 * throws there, which Laravel answers with a 404).
 */
function spoofedMethod(method: string, headers: Headers, body: Bag, query: Bag): string {
    if (method !== 'POST') return method;
    const named = headers.get('x-http-method-override') || body._method || query._method;
    if (typeof named !== 'string' || named === '') return method;
    const upper = named.toUpperCase();
    if (['GET', 'HEAD', 'CONNECT', 'TRACE'].includes(upper) || !/^[A-Z]+$/.test(upper)) return method;
    return upper;
}

export class Request {
    /** The method routing sees: a POST may name another one (Laravel's method spoofing). */
    readonly method: string;
    /** The method the client actually sent (getRealMethod). */
    readonly realMethod: string;
    readonly url: URL;
    readonly headers: Headers;
    /** Decrypted cookies (EncryptCookies replaces raw values). */
    cookies: Record<string, string>;
    query: Bag;
    /** Parsed body (json, form, multipart). */
    request: Bag;
    files: Record<string, UploadedFile | UploadedFile[]>;
    rawBody: string;
    /** The body's bytes as sent (getContentBytes()); rawBody is them decoded as UTF-8. */
    rawBytes: Buffer | null;
    route: MatchedRoute | null = null;
    /** $request->attributes: values middleware hands to later code. */
    readonly attributes = new Map<string, unknown>();
    protected sessionStore: Session | null = null;
    protected userResolver: () => unknown = () => null;
    protected clientIp: string;
    /** $_SERVER['REMOTE_ADDR']: the peer address as it came in, before TrustProxies set ip(). */
    protected readonly remoteAddress: string;

    constructor(url: string | URL, init: RequestInit2 = {}) {
        this.url = new URL(url, 'http://localhost');
        this.method = (init.method ?? 'GET').toUpperCase();
        this.headers = new Headers(init.headers);
        this.cookies = { ...(init.cookies ?? parseCookies(this.headers.get('cookie'))) };
        const query: Bag = {};
        for (const [k, v] of this.url.searchParams) setNested(query, k, v);
        this.query = { ...query, ...(init.query ?? {}) };
        this.request = init.body ?? {};
        this.files = init.files ?? {};
        this.rawBody = init.rawBody ?? '';
        this.rawBytes = init.rawBytes ?? null;
        this.clientIp = init.ip ?? this.headers.get('x-real-ip') ?? '127.0.0.1';
        this.remoteAddress = this.clientIp;
        this.realMethod = this.method;
        this.method = spoofedMethod(this.method, this.headers, this.request, this.query);
    }

    /** Build from a fetch Request (route handler). Parses JSON, urlencoded and multipart bodies. */
    static async fromWeb(req: globalThis.Request, overrides: { url?: string; ip?: string } = {}): Promise<Request> {
        const method = req.method.toUpperCase();
        let body: Bag = {};
        let rawBody = '';
        let rawBytes: Buffer | undefined;
        const files: Record<string, UploadedFile | UploadedFile[]> = {};
        const type = req.headers.get('content-type') ?? '';
        if (!['GET', 'HEAD'].includes(method)) {
            if (type.includes('multipart/form-data')) {
                const form = await req.formData();
                for (const [k, v] of form.entries()) {
                    if (typeof v === 'object' && v !== null && 'arrayBuffer' in v) {
                        const f = toUploadedFile(v as File);
                        const key = k.replace(/\[\]$/, '');
                        if (k.endsWith('[]')) files[key] = [...((files[key] as UploadedFile[]) ?? []), f];
                        else files[k] = f;
                    } else setNested(body, k, v);
                }
            } else {
                rawBytes = Buffer.from(await req.arrayBuffer());
                rawBody = new TextDecoder().decode(rawBytes);
                if (type.includes('json') && rawBody) {
                    try {
                        const parsed = JSON.parse(rawBody);
                        body = parsed && typeof parsed === 'object' ? (parsed as Bag) : {};
                    } catch {
                        body = {};
                    }
                } else if (type.includes('application/x-www-form-urlencoded')) {
                    for (const [k, v] of new URLSearchParams(rawBody)) setNested(body, k, v);
                }
            }
        }
        return new Request(overrides.url ?? req.url, { method, headers: req.headers, body, files, rawBody, rawBytes, ip: overrides.ip });
    }

    // ------------------------------------------------------------ URL & route

    path(): string {
        const p = this.url.pathname.replace(/^\/+|\/+$/g, '');
        if (p === '') return '/';
        try {
            return decodeURIComponent(p);
        } catch {
            return p;
        }
    }

    pathInfo(): string {
        return this.url.pathname;
    }

    /** URL without the query string. */
    urlWithoutQuery(): string {
        return `${this.url.origin}${this.url.pathname === '/' ? '' : this.url.pathname.replace(/\/+$/, '')}`;
    }

    fullUrl(): string {
        const base = this.urlWithoutQuery();
        return this.url.search ? `${base}${this.url.search}` : base;
    }

    root(): string {
        return this.url.origin;
    }

    host(): string {
        return this.url.hostname.toLowerCase();
    }

    getHost(): string {
        return this.host();
    }

    httpHost(): string {
        return this.url.host;
    }

    scheme(): string {
        return this.url.protocol.replace(':', '');
    }

    secure(): boolean {
        return this.url.protocol === 'https:';
    }

    /** Glob match on the path: is('admin/*'). */
    is(...patterns: string[]): boolean {
        const path = this.path();
        return patterns.some((p) => globToRegExp(p.replace(/^\//, '')).test(path));
    }

    routeIs(...patterns: string[]): boolean {
        const name = this.route?.def.name;
        if (!name) return false;
        return patterns.some((p) => globToRegExp(p).test(name));
    }

    routeName(): string | null {
        return this.route?.def.name ?? null;
    }

    /** $request->route('param'): the bound model or the raw string. */
    routeParameter<T = unknown>(name: string, fallback?: T): T {
        if (!this.route) return fallback as T;
        if (name in this.route.bound) return this.route.bound[name] as T;
        if (name in this.route.parameters) return this.route.parameters[name] as T;
        return fallback as T;
    }

    setRouteParameter(name: string, value: unknown): void {
        if (this.route) this.route.bound[name] = value;
    }

    // ------------------------------------------------------------ input

    /** Query + body (body wins), like $request->all() without files. */
    input<T = unknown>(key?: string, fallback?: T): T {
        const all = { ...this.query, ...this.request };
        if (key === undefined) return all as T;
        const v = dataGet(all, key);
        return (v === undefined ? fallback : v) as T;
    }

    all(): Bag {
        return { ...this.query, ...this.request, ...this.files };
    }

    only(...keys: (string | string[])[]): Bag {
        const out: Bag = {};
        for (const k of keys.flat()) {
            const v = this.input(k);
            if (v !== undefined) setNested(out, k.replace(/\.(\w+)/g, '[$1]'), v);
        }
        return out;
    }

    except(...keys: (string | string[])[]): Bag {
        const all = this.all();
        for (const k of keys.flat()) delete all[k];
        return all;
    }

    has(...keys: (string | string[])[]): boolean {
        const all = this.all();
        return keys.flat().every((k) => dataGet(all, k) !== undefined);
    }

    hasAny(...keys: (string | string[])[]): boolean {
        const all = this.all();
        return keys.flat().some((k) => dataGet(all, k) !== undefined);
    }

    missing(...keys: (string | string[])[]): boolean {
        return !this.has(...keys);
    }

    /** Present and not an empty string / null / empty array. */
    filled(...keys: (string | string[])[]): boolean {
        return keys.flat().every((k) => !isBlank(this.input(k)));
    }

    isNotFilled(...keys: (string | string[])[]): boolean {
        return keys.flat().every((k) => isBlank(this.input(k)));
    }

    string(key: string, fallback = ''): string {
        const v = this.input(key, fallback);
        return v === null || v === undefined ? '' : typeof v === 'object' ? fallback : String(v);
    }

    str(key: string, fallback = ''): string {
        return this.string(key, fallback);
    }

    /** FILTER_VALIDATE_BOOLEAN: 1, "1", true, "true", "on", "yes". */
    boolean(key: string, fallback = false): boolean {
        const v = this.input(key);
        if (v === undefined || v === null) return fallback;
        if (typeof v === 'boolean') return v;
        return ['1', 'true', 'on', 'yes'].includes(String(v).toLowerCase());
    }

    integer(key: string, fallback = 0): number {
        const v = Number.parseInt(String(this.input(key, fallback)), 10);
        return Number.isNaN(v) ? fallback : v;
    }

    float(key: string, fallback = 0): number {
        const v = Number.parseFloat(String(this.input(key, fallback)));
        return Number.isNaN(v) ? fallback : v;
    }

    array<T = unknown>(key: string): T[] {
        const v = this.input(key);
        if (v === undefined || v === null) return [];
        if (Array.isArray(v)) return v as T[];
        if (typeof v === 'object') return Object.values(v as Bag) as T[];
        return [v as T];
    }

    queryParam<T = unknown>(key: string, fallback?: T): T {
        const v = dataGet(this.query, key);
        return (v === undefined ? fallback : v) as T;
    }

    post<T = unknown>(key: string, fallback?: T): T {
        const v = dataGet(this.request, key);
        return (v === undefined ? fallback : v) as T;
    }

    /** Merge into the body (Laravel merge()). */
    merge(values: Bag): this {
        this.request = { ...this.request, ...values };
        return this;
    }

    replace(values: Bag): this {
        this.request = { ...values };
        return this;
    }

    file(key: string): UploadedFile | null {
        const f = this.files[key];
        return Array.isArray(f) ? (f[0] ?? null) : (f ?? null);
    }

    hasFile(key: string): boolean {
        return this.file(key) !== null;
    }

    /** The JSON body (`$request->json('a.b')`). */
    json<T = unknown>(key?: string, fallback?: T): T {
        if (key === undefined) return this.request as T;
        const v = dataGet(this.request, key);
        return (v === undefined ? fallback : v) as T;
    }

    getContent(): string {
        return this.rawBody;
    }

    /** The body's bytes as sent (binary uploads); getContent() is them decoded as UTF-8. */
    getContentBytes(): Buffer {
        return this.rawBytes ?? Buffer.from(this.rawBody, 'utf8');
    }

    // ------------------------------------------------------------ headers

    header(name: string, fallback: string | null = null): string | null {
        return this.headers.get(name) ?? fallback;
    }

    hasHeader(name: string): boolean {
        return this.headers.has(name);
    }

    bearerToken(): string | null {
        const h = this.header('authorization') ?? '';
        const pos = h.toLowerCase().indexOf('bearer ');
        if (pos === -1) return null;
        const token = h.slice(pos + 7).split(',')[0].trim();
        return token || null;
    }

    userAgent(): string | null {
        return this.header('user-agent');
    }

    ip(): string {
        return this.clientIp;
    }

    /** $request->server->get('REMOTE_ADDR'): the address the request came from, whatever proxies say. */
    remoteAddr(): string {
        return this.remoteAddress;
    }

    setIp(ip: string): void {
        this.clientIp = ip;
    }

    cookie(name: string, fallback: string | null = null): string | null {
        return this.cookies[name] ?? fallback;
    }

    isMethod(method: string): boolean {
        return this.method === method.toUpperCase();
    }

    isJson(): boolean {
        return /[/+]json/.test(this.header('content-type') ?? '');
    }

    ajax(): boolean {
        return this.header('x-requested-with') === 'XMLHttpRequest';
    }

    pjax(): boolean {
        return this.header('x-pjax') === 'true';
    }

    /** An Inertia (or our React client's) visit. */
    inertia(): boolean {
        return this.header('x-inertia') === 'true';
    }

    acceptsJson(): boolean {
        const accept = this.header('accept') ?? '';
        return /[/+]json/.test(accept) || accept.includes('*/*');
    }

    wantsJson(): boolean {
        const accept = (this.header('accept') ?? '').split(',')[0] ?? '';
        return /[/+]json/.test(accept);
    }

    /** Laravel expectsJson(): (ajax and not pjax and accepts any) or wantsJson. */
    expectsJson(): boolean {
        return (this.ajax() && !this.pjax() && this.acceptsJson()) || this.wantsJson();
    }

    prefetch(): boolean {
        return ['prefetch'].includes((this.header('purpose') ?? this.header('sec-purpose') ?? '').toLowerCase());
    }

    // ------------------------------------------------------------ session & user

    session(): Session {
        if (!this.sessionStore) throw new Error('Session store not set on request.');
        return this.sessionStore;
    }

    hasSession(): boolean {
        return this.sessionStore !== null;
    }

    setSession(session: Session | null): void {
        this.sessionStore = session;
    }

    /** $request->validate($rules): the validated data, or a ValidationException (422 / back with errors). */
    validate(rules: Rules, messages: Messages = {}, attributes: Attributes = {}): Promise<Bag> {
        return runValidation(this, rules, messages, attributes);
    }

    /** $request->validateWithBag($bag, $rules). */
    validateWithBag(errorBag: string, rules: Rules, messages: Messages = {}, attributes: Attributes = {}): Promise<Bag> {
        return runValidationWithBag(errorBag, this, rules, messages, attributes);
    }

    /** The authenticated user (or null). */
    user<T = unknown>(): T | null {
        return (this.userResolver() as T) ?? null;
    }

    setUserResolver(resolver: () => unknown): void {
        this.userResolver = resolver;
    }

    /** Old input flashed by a failed validation. */
    old<T = unknown>(key?: string, fallback?: T): T {
        return this.sessionStore ? this.sessionStore.getOldInput<T>(key, fallback) : (fallback as T);
    }
}

export function isBlank(v: unknown): boolean {
    if (v === null || v === undefined) return true;
    if (typeof v === 'string') return v.trim() === '';
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.keys(v as Bag).length === 0;
    return false;
}

export function globToRegExp(pattern: string): RegExp {
    return new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

export function parseCookies(header: string | null): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(';')) {
        const i = part.indexOf('=');
        if (i === -1) continue;
        const k = part.slice(0, i).trim();
        const v = part.slice(i + 1).trim();
        try {
            out[k] = decodeURIComponent(v);
        } catch {
            out[k] = v;
        }
    }
    return out;
}
