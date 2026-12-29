/**
 * Response objects returned by controllers and middleware (Laravel shapes):
 *
 *   return json({ ok: true }, 201);
 *   return redirect().route('machines.show', { workspace, machine }).with('success', 'Saved.');
 *   return back().withErrors({ name: 'Taken.' });
 *   return inertia('workspace/Machines', { machines });           // see inertia.ts
 *   abort(403); abortIf(!allowed, 404); abortUnless(ok, 403, 'Nope.');
 *
 * The kernel turns these into a web Response at the end (session flash, cookies).
 */
import type { ErrorBag } from '@/server/laravel/validation/ValidationException';
import type { InertiaResponse } from './inertia';

export interface CookieOptions {
    /** Lifetime in minutes (0 = session cookie, negative = forget). */
    minutes?: number;
    path?: string;
    domain?: string | null;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: 'lax' | 'strict' | 'none';
    /** Skip EncryptCookies for this cookie. */
    raw?: boolean;
}

export interface QueuedCookie extends CookieOptions {
    name: string;
    value: string;
}

export class HttpResponse {
    status: number;
    headers: Headers;
    private content: BodyInit | null | (() => string);
    cookies: QueuedCookie[] = [];
    /** Data for tests (`original` content: JSON value, inertia page...). */
    original: unknown = null;

    /** A body given as a function is built the first time it's read. */
    constructor(body: BodyInit | null | (() => string) = null, status = 200, headers: HeadersInit = {}) {
        this.content = body;
        this.status = status;
        this.headers = new Headers(headers);
    }

    get body(): BodyInit | null {
        if (typeof this.content === 'function') this.content = this.content();
        return this.content;
    }

    set body(body: BodyInit | null) {
        this.content = body;
    }

    /** Whether there's nothing to send, without building a body that isn't built yet. */
    isEmpty(): boolean {
        return this.content === null || this.content === '';
    }

    header(name: string, value: string): this {
        this.headers.set(name, value);
        return this;
    }

    withHeaders(headers: Record<string, string>): this {
        for (const [k, v] of Object.entries(headers)) this.headers.set(k, v);
        return this;
    }

    cookie(name: string, value: string, options: CookieOptions = {}): this {
        this.cookies.push({ name, value, ...options });
        return this;
    }

    withCookie(cookie: QueuedCookie): this {
        this.cookies.push(cookie);
        return this;
    }

    withoutCookie(name: string, path = '/', domain: string | null = null): this {
        this.cookies.push({ name, value: '', minutes: -2628000, path, domain });
        return this;
    }

    setStatusCode(status: number): this {
        this.status = status;
        return this;
    }

    isRedirect(): boolean {
        return [201, 301, 302, 303, 307, 308].includes(this.status) && this.headers.has('location');
    }
}

export class JsonResponse extends HttpResponse {
    constructor(
        readonly data: unknown,
        status = 200,
        headers: HeadersInit = {},
    ) {
        super(JSON.stringify(data ?? null), status, headers);
        this.headers.set('content-type', 'application/json');
        this.original = JSON.parse(JSON.stringify(data ?? null));
    }
}

/** A response produced by a stream/generator (NDJSON assistant, downloads). */
export class StreamedResponse extends HttpResponse {
    constructor(stream: ReadableStream<Uint8Array>, status = 200, headers: HeadersInit = {}) {
        super(stream, status, headers);
    }
}

export class RedirectResponse extends HttpResponse {
    /** Session flashes applied by the kernel when the response leaves. */
    flashes: Record<string, unknown> = {};
    errors: { bag: string; errors: ErrorBag } | null = null;
    input: Record<string, unknown> | null = null;

    constructor(
        readonly targetUrl: string,
        status = 302,
        headers: HeadersInit = {},
    ) {
        super(null, status, headers);
        this.headers.set('location', targetUrl);
    }

    getTargetUrl(): string {
        return this.targetUrl;
    }

    /** Flash data to the session: with('status', 'Saved') or with({ a: 1 }). */
    with(key: string | Record<string, unknown>, value: unknown = null): this {
        if (typeof key === 'object') Object.assign(this.flashes, key);
        else this.flashes[key] = value;
        return this;
    }

    withErrors(errors: Record<string, string | string[]>, bag = 'default'): this {
        const normalised: ErrorBag = {};
        for (const [k, v] of Object.entries(errors)) normalised[k] = Array.isArray(v) ? v : [v];
        this.errors = { bag, errors: { ...(this.errors?.errors ?? {}), ...normalised } };
        return this;
    }

    withInput(input: Record<string, unknown>): this {
        this.input = input;
        return this;
    }

    /** Inertia::flash on a redirect (`->with()` into `inertia.flash_data`). */
    withInertiaFlash(key: string | Record<string, unknown>, value?: unknown): this {
        const current = (this.flashes['inertia.flash_data'] as Record<string, unknown> | undefined) ?? {};
        this.flashes['inertia.flash_data'] = typeof key === 'object' ? { ...current, ...key } : { ...current, [key]: value };
        return this;
    }
}

export class HttpException extends Error {
    constructor(
        readonly status: number,
        message = '',
        readonly headers: Record<string, string> = {},
    ) {
        super(message);
    }
}

export class NotFoundHttpException extends HttpException {
    constructor(message = '') {
        super(404, message);
    }
}

export class AuthenticationException extends Error {
    constructor(
        message = 'Unauthenticated.',
        readonly redirectTo: string | null = null,
    ) {
        super(message);
    }
}

export class AuthorizationException extends Error {
    status = 403;
    constructor(message = 'This action is unauthorized.') {
        super(message);
    }
}

/** 419 Page Expired. */
export class TokenMismatchException extends Error {
    constructor(message = 'CSRF token mismatch.') {
        super(message);
    }
}

export class ThrottleRequestsException extends HttpException {
    constructor(message = 'Too Many Attempts.', headers: Record<string, string> = {}) {
        super(429, message, headers);
    }
}

/** Thrown by `abort()`-style helpers that return a ready response (Laravel's HttpResponseException). */
export class HttpResponseException extends Error {
    constructor(readonly response: HttpResponse) {
        super('HTTP response exception');
    }
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): JsonResponse {
    return new JsonResponse(data, status, headers);
}

export function response(body: BodyInit | null = '', status = 200, headers: HeadersInit = {}): HttpResponse {
    return new HttpResponse(body, status, headers);
}

export function noContent(status = 204, headers: HeadersInit = {}): HttpResponse {
    return new HttpResponse(null, status, headers);
}

export function download(content: string | Uint8Array, filename: string, headers: Record<string, string> = {}): HttpResponse {
    return new HttpResponse(content as BodyInit, 200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename=${filename}`,
        ...headers,
    });
}

export function abort(status: number, message = '', headers: Record<string, string> = {}): never {
    if (status === 404) throw new NotFoundHttpException(message);
    throw new HttpException(status, message, headers);
}

export function abortIf(condition: unknown, status: number, message = ''): void {
    if (condition) abort(status, message);
}

export function abortUnless(condition: unknown, status: number, message = ''): void {
    if (!condition) abort(status, message);
}

/** Collected by the kernel when a handler returns a plain value. */
export type ResponseLike = HttpResponse | InertiaResponse | Response | string | number | boolean | Record<string, unknown> | unknown[] | null | undefined | void;
