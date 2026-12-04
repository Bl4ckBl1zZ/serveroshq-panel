/**
 * Page renders, run once per browser navigation:
 *
 * 1. proxy.ts calls `runPage()` for a page navigation. The full kernel runs there
 *    (global middleware, the route's stack, the controller), so everything a
 *    Laravel response carries reaches the browser: cookies (XSRF-TOKEN, the
 *    `workspace` cookie, a regenerated session id, controller cookies), headers
 *    and the status (an `errors/Error` page answers 404/403/419/429/500/503).
 * 2. An Inertia page is parked in this process under a random id (`stashPage`);
 *    the proxy forwards the id in `x-serveros-page` (an internal header the proxy
 *    strips from incoming requests, so clients can't pick an id).
 * 3. The App Router render (`requirePage()`) takes the parked page and renders it.
 *
 * Anything else the kernel answers (a redirect, a download, a 501 for an
 * unported controller) goes back to the browser from the proxy unchanged.
 * When the render finds no parked page (a prefetch, the proxy didn't run),
 * requirePage() falls back to running the kernel itself; cookies set by that
 * run are lost, as before.
 */
import crypto from 'node:crypto';
import { bootHttp } from './boot';
import type { InertiaPage } from './inertia';
import { handle, serializeCookie } from './kernel';
import { Request } from './Request';
import type { HttpResponse } from './responses';
import { matchRoute } from './router';

export const PAGE_HEADER = 'x-serveros-page';

export interface PageOutcome {
    page: InertiaPage;
    status: number;
    user: unknown;
    workspace?: unknown;
    shared: Record<string, unknown>;
    csrfToken: string | null;
    response: HttpResponse;
    /** The root view: `app`, or a package site's (HandleInertiaRequests::rootView, ErrorPage). */
    rootView: string;
}

export type RunPageResult = { kind: 'page'; outcome: PageOutcome } | { kind: 'response'; response: HttpResponse; request: Request };

/**
 * A browser navigation (GET for HTML, not an Inertia/XHR visit) to a URL no route
 * matches: it renders the errors/Error 404 page through the App Router, like
 * Laravel's exception handler renders it for the browser.
 */
export function isUnmatchedNavigation(method: string, url: string, headers: Headers): boolean {
    if (method.toUpperCase() !== 'GET') return false;
    if (headers.get('x-inertia') || headers.get('x-requested-with') === 'XMLHttpRequest') return false;
    const accept = (headers.get('accept') ?? '').trim();
    if (!(accept === '' || accept.includes('text/html') || accept.includes('*/*') || accept.includes('text/x-component') || headers.get('rsc') === '1')) return false;
    const u = new URL(url);
    return matchRoute('GET', u.hostname, u.pathname) === null;
}

/** Run the kernel for a GET page request and sort the answer into a page or a plain response. */
export async function runPage(req: Request): Promise<RunPageResult> {
    await bootHttp();
    const res = await handle(req);
    const page = res.original as InertiaPage | null;
    const isPage = page !== null && typeof page === 'object' && typeof page.component === 'string' && !res.isRedirect() && !res.headers.has('x-inertia-location');
    if (!isPage) return { kind: 'response', response: res, request: req };

    const sharedKeys = Object.keys((req.attributes.get('inertia.shared') as Record<string, unknown> | undefined) ?? {});
    const shared = Object.fromEntries(sharedKeys.filter((k) => k in page.props).map((k) => [k, page.props[k]]));
    const workspace = req.routeParameter<unknown>('workspace', undefined);
    return {
        kind: 'page',
        outcome: {
            page,
            status: res.status,
            user: req.user(),
            ...(workspace !== undefined ? { workspace } : {}),
            shared,
            csrfToken: req.hasSession() ? (req.session().token() ?? null) : null,
            response: res,
            rootView: String(req.attributes.get('inertia.rootView') ?? 'app'),
        },
    };
}

/** Set-Cookie values for a kernel response (Symfony's secure=null: secure when the request is). */
export function setCookieHeaders(res: HttpResponse, secureRequest: boolean): string[] {
    return res.cookies.map((c) => serializeCookie({ ...c, secure: c.secure ?? secureRequest }));
}

interface Parked {
    outcome: PageOutcome;
    expires: number;
}

const STASH_KEY = Symbol.for('serveros.http.pageStash');
const TTL_MS = 60_000;

function stash(): Map<string, Parked> {
    const g = globalThis as unknown as Record<symbol, Map<string, Parked> | undefined>;
    return (g[STASH_KEY] ??= new Map());
}

/** Park a page for the render that follows; returns the id to forward. */
export function stashPage(outcome: PageOutcome): string {
    const map = stash();
    const now = Date.now();
    for (const [id, entry] of map) if (entry.expires < now) map.delete(id);
    const id = crypto.randomUUID();
    map.set(id, { outcome, expires: now + TTL_MS });
    return id;
}

/** Take a parked page (once). */
export function takePage(id: string | null | undefined): PageOutcome | null {
    if (!id) return null;
    const map = stash();
    const entry = map.get(id);
    if (!entry) return null;
    map.delete(id);
    return entry.expires >= Date.now() ? entry.outcome : null;
}
