/**
 * The HTTP kernel: global middleware -> route match -> route middleware ->
 * handler, with Laravel's exception rendering at every pipeline layer
 * (so StartSession still saves after a ValidationException, etc.).
 *
 *   const res = await handle(request);          // HttpResponse (tests use this)
 *   return toWebResponse(res);                  // route handler
 */
import { captureUnhandled } from '@/server/support/Sentry/SentryReporter';
import { runScoped, scoped, setScoped } from '@/server/context';
import { guard } from '@/server/auth';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { extensions } from '@/server/support/Extensions/Extensions';
import { errorPageRespond, renderApiV1Exception } from './ErrorPage';
import { InertiaResponse } from './inertia';
import { resolveMiddleware, globalMiddleware, middlewarePriorityAware } from './middleware';
import { resolveHandler } from './handlers';
import { matchRoute } from './router';
import { previousUrl, redirect } from './redirect';
import { route as routeUrl } from './router';
import { Request } from './Request';
import {
    AuthenticationException,
    AuthorizationException,
    HttpException,
    HttpResponse,
    HttpResponseException,
    JsonResponse,
    RedirectResponse,
    ThrottleRequestsException,
    TokenMismatchException,
    type ResponseLike,
} from './responses';
import type { Middleware, Next } from './types';

/** Keep credentials out of validation redirects, including the whole integration credentials object. */
const DONT_FLASH = ['current_password', 'password', 'password_confirmation', 'api_key', 'passphrase', 'access_key', 'secret_key', 'secret', 'credentials', 'token', 'key', 'client_secret', 'private_key', 'webhook_secret', 'telegram_token', 'webhook'];

/** Extension point: exception renderers tried before the defaults (ErrorPage, extensions). */
export type ExceptionRenderer = (req: Request, error: unknown) => Promise<HttpResponse | null> | HttpResponse | null;
const renderers: ExceptionRenderer[] = [];
export function addExceptionRenderer(renderer: ExceptionRenderer): void {
    renderers.push(renderer);
}

/** The request attribute holding when handle() started (milliseconds, the app clock). */
export const REQUEST_STARTED_AT = 'kernel.requestStartedAt';

/** Hooks run after each request (the test harness installs the audit-coverage check). */
export type AfterRequestHook = (req: Request, res: HttpResponse) => void | Promise<void>;
const afterHooks: AfterRequestHook[] = [];
export function onRequestHandled(hook: AfterRequestHook): () => void {
    afterHooks.push(hook);
    return () => {
        const i = afterHooks.indexOf(hook);
        if (i >= 0) afterHooks.splice(i, 1);
    };
}

/** Normalise what a handler returned into an HttpResponse (Router::toResponse). */
export async function prepareResponse(req: Request, value: ResponseLike): Promise<HttpResponse> {
    let res: HttpResponse;
    if (value instanceof HttpResponse) res = value;
    else if (value instanceof InertiaResponse) res = await value.toResponse(req);
    else if (typeof Response !== 'undefined' && value instanceof Response) {
        res = new HttpResponse(value.body, value.status, value.headers);
    } else if (value === null || value === undefined) res = new HttpResponse('', 200, { 'content-type': 'text/html; charset=UTF-8' });
    else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') res = new HttpResponse(String(value), 200, { 'content-type': 'text/html; charset=UTF-8' });
    else res = new JsonResponse(value);
    applyRedirectFlashes(req, res);
    return res;
}

/** RedirectResponse::with/withErrors/withInput write to the session when the response is prepared. */
function applyRedirectFlashes(req: Request, res: HttpResponse): void {
    if (!(res instanceof RedirectResponse) || !req.hasSession() || (res as RedirectResponse & { applied?: boolean }).applied) return;
    (res as RedirectResponse & { applied?: boolean }).applied = true;
    const session = req.session();
    for (const [k, v] of Object.entries(res.flashes)) session.flash(k, v);
    if (res.errors) {
        const current = session.get<Record<string, Record<string, string[]>>>('errors', {});
        session.flash('errors', { ...current, [res.errors.bag]: { ...(current[res.errors.bag] ?? {}), ...res.errors.errors } });
    }
    if (res.input) session.flashInput(res.input);
}

/** Laravel's exception handler: render(), then the `respond` hook (ErrorPage). */
export async function renderException(req: Request, error: unknown): Promise<HttpResponse> {
    return errorPageRespond(req, await renderExceptionResponse(req, error));
}

async function renderExceptionResponse(req: Request, error: unknown): Promise<HttpResponse> {
    for (const r of renderers) {
        const out = await r(req, error);
        if (out) return prepareResponse(req, out);
    }
    // bootstrap/app.php: $exceptions->render(fn ($e, $request) => app(Extensions::class)->renderException($e, $request)).
    const fromPackage = await extensions().renderException(error, req);
    if (fromPackage !== null) return prepareResponse(req, fromPackage as ResponseLike);
    const apiV1 = renderApiV1Exception(req, error);
    if (apiV1) return prepareResponse(req, apiV1);
    if (error instanceof HttpResponseException) return prepareResponse(req, error.response);
    if (error instanceof ValidationException) {
        if (req.expectsJson()) return new JsonResponse({ message: error.message, errors: error.errors }, error.status);
        const input: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(req.input<Record<string, unknown>>())) if (!DONT_FLASH.includes(k)) input[k] = v;
        const res = new RedirectResponse(error.redirectTo ?? previousUrl()).withErrors(error.errors, error.errorBag).withInput(input);
        return prepareResponse(req, res);
    }
    if (error instanceof AuthenticationException) {
        if (req.expectsJson()) return new JsonResponse({ message: error.message }, 401);
        // Handler::unauthenticated: redirect()->guest(...) remembers url.intended.
        return prepareResponse(req, redirect().guest(error.redirectTo ?? routeUrl('login')));
    }
    let status = 500;
    let message = 'Server Error';
    let headers: Record<string, string> = {};
    // JSON carries the exception's own message, empty included (convertExceptionToArray).
    let jsonMessage: string | null = null;
    if (error instanceof ModelNotFoundException) {
        status = 404;
        message = error.message;
    } else if (error instanceof AuthorizationException) {
        // AuthorizationException::toResponse(): its status (403, or 404 from denyAsNotFound).
        status = error.status || 403;
        message = error.message || 'This action is unauthorized.';
    } else if (error instanceof TokenMismatchException) {
        status = 419;
        message = 'CSRF token mismatch.';
    } else if (error instanceof HttpException) {
        status = error.status;
        message = error.message || defaultMessage(status);
        jsonMessage = error.message;
        headers = error.headers;
        if (error instanceof ThrottleRequestsException) message = jsonMessage = error.message || 'Too Many Attempts.';
    }
    if (status >= 500 && !(error instanceof HttpException)) {
        scopedErrors().push(error);
        if (config('app.debug') && !scoped('testing')) console.error(error);
        captureUnhandled(error);
    }
    if (req.expectsJson()) {
        const body: Record<string, unknown> = { message: status >= 500 && !(error instanceof HttpException) && !config('app.debug') ? 'Server Error' : (jsonMessage ?? message) };
        return new JsonResponse(body, status, headers);
    }
    const res = new HttpResponse(escapeText(status >= 500 && !(error instanceof HttpException) ? 'Server Error' : message), status, { 'content-type': 'text/html; charset=UTF-8', ...headers });
    (res as HttpResponse & { exception?: unknown }).exception = error;
    return res;
}

function escapeText(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

function scopedErrors(): unknown[] {
    let list = scoped<unknown[]>('kernel.errors');
    if (!list) {
        list = [];
        setScoped('kernel.errors', list);
    }
    return list;
}

function defaultMessage(status: number): string {
    return (
        {
            400: 'Bad Request',
            401: 'Unauthorized',
            402: 'Payment Required',
            403: 'Forbidden',
            404: 'Not Found',
            405: 'Method Not Allowed',
            409: 'Conflict',
            410: 'Gone',
            419: 'Page Expired',
            422: 'Unprocessable Content',
            429: 'Too Many Requests',
            500: 'Server Error',
            503: 'Service Unavailable',
        }[status] ?? 'Error'
    );
}

/** Run `layers` around `core`, rendering exceptions at each layer like Laravel's Routing\Pipeline. */
export function pipeline(req: Request, layers: { mw: Middleware; params: string[] }[], core: Next): Promise<HttpResponse> {
    const run = (i: number): Next =>
        async (r: Request) => {
            try {
                if (i === layers.length) return await core(r);
                const res = await layers[i].mw(r, run(i + 1), ...layers[i].params);
                applyRedirectFlashes(r, res);
                return res;
            } catch (e) {
                return renderException(r, e);
            }
        };
    return run(0)(req);
}

function splitMiddleware(spec: string): { name: string; params: string[] } {
    const i = spec.indexOf(':');
    if (i === -1) return { name: spec, params: [] };
    return { name: spec.slice(0, i), params: spec.slice(i + 1).split(',') };
}

/** The route's handler call, inside the route middleware. */
async function runRoute(req: Request): Promise<HttpResponse> {
    const matched = req.route!;
    const handler = await resolveHandler(matched.def);
    const params = { ...matched.parameters, ...matched.bound };
    return prepareResponse(req, (await handler(req, params)) as ResponseLike);
}

export interface HandleOptions {
    /** Extra values for the request scope (the test harness passes `testing`, `inertia.withoutDefer`...). */
    scope?: Record<string, unknown>;
}

/** Dispatch a request through global middleware, routing and the route stack. */
export async function handle(req: Request, options: HandleOptions = {}): Promise<HttpResponse> {
    // When the request started (Kernel::$requestStartedAt; Pulse's request recorders read it).
    if (!req.attributes.has(REQUEST_STARTED_AT)) req.attributes.set(REQUEST_STARTED_AT, nowMs());
    return runScoped(async () => {
        setScoped('request', req);
        // $request->user(): the web guard of this request (StartSession resolves it).
        const webGuard = guard('web');
        req.setUserResolver(() => webGuard.user());
        const globals = globalMiddleware().map((spec) => {
            const { name, params } = splitMiddleware(spec);
            return { mw: resolveMiddleware(name), params };
        });
        const res = await pipeline(req, globals, async (r) => {
            const match = matchRoute(r.method === 'HEAD' ? 'GET' : r.method, r.host(), r.url.pathname);
            if (match === null) throw new HttpException(404, `The route ${r.path()} could not be found.`);
            if ('methodNotAllowed' in match) {
                if (r.method === 'OPTIONS') return new HttpResponse('', 200, { allow: match.methodNotAllowed.join(',') });
                throw new HttpException(405, `The ${r.method} method is not supported for route ${r.path()}. Supported methods: ${match.methodNotAllowed.join(', ')}.`, {
                    Allow: match.methodNotAllowed.join(', '),
                });
            }
            r.route = { def: match.def, parameters: match.parameters, bound: {} };
            const stack = middlewarePriorityAware(match.def)
                .filter((spec) => !match.def.withoutMiddleware.includes(splitMiddleware(spec).name))
                .map((spec) => {
                    const { name, params } = splitMiddleware(spec);
                    return { mw: resolveMiddleware(name), params };
                });
            return pipeline(r, stack, runRoute);
        });
        for (const hook of afterHooks) await hook(req, res);
        return res;
    }, options.scope);
}

/** HttpResponse -> fetch Response (cookies serialised to Set-Cookie). */
export function toWebResponse(res: HttpResponse, req?: Request): Response {
    const headers = new Headers(res.headers);
    // Symfony's Cookie secure=null: secure when the request is.
    for (const c of res.cookies) headers.append('set-cookie', serializeCookie({ ...c, secure: c.secure ?? req?.secure() ?? false }));
    const body = req?.method === 'HEAD' || [204, 304].includes(res.status) ? null : res.body;
    return new Response(body, { status: res.status, headers });
}

export function serializeCookie(c: { name: string; value: string; minutes?: number; path?: string; domain?: string | null; secure?: boolean; httpOnly?: boolean; sameSite?: string }): string {
    const parts = [`${c.name}=${encodeURIComponent(c.value)}`];
    if (c.minutes !== undefined && c.minutes !== 0) {
        const expires = new Date(Date.now() + c.minutes * 60_000);
        parts.push(`expires=${expires.toUTCString()}`, `Max-Age=${Math.max(0, Math.round(c.minutes * 60))}`);
    }
    parts.push(`path=${c.path ?? '/'}`);
    if (c.domain) parts.push(`domain=${c.domain}`);
    if (c.secure) parts.push('secure');
    if (c.httpOnly ?? true) parts.push('httponly');
    parts.push(`samesite=${c.sameSite ?? 'lax'}`);
    return parts.join('; ');
}

/** Entry for the Next.js catch-all route handler. */
export async function dispatchWeb(webReq: Request | globalThis.Request, originalUrl?: string): Promise<Response> {
    const req = webReq instanceof Request ? webReq : await Request.fromWeb(webReq, { url: originalUrl });
    const res = await handle(req);
    return toWebResponse(res, req);
}
