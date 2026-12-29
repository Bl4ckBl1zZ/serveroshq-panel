/**
 * Inertia server side (inertia-laravel 3 behaviour, protocol kept so a client
 * can do partial reloads):
 *
 *   return inertia('workspace/Machines', { machines, stats: Inertia.defer(() => stats()) });
 *   Inertia.flash('toast', { type: 'success', message: 'Saved.' }); return back();
 *   return Inertia.location(url);
 *
 * Props may be values, (async) functions, or Inertia.defer/optional/always wrappers.
 * Shared props come from the HandleInertiaRequests port (`shareInertia(req, {...})`).
 */
import { scoped } from '@/server/context';
import { assetVersion } from './assetVersion';
import { HttpResponse, JsonResponse, RedirectResponse } from './responses';
import type { Request } from './Request';

type PropValue = unknown;
export type Props = Record<string, PropValue>;

const KIND = Symbol.for('serveros.inertia.prop');

interface WrappedProp {
    [KIND]: 'defer' | 'optional' | 'always' | 'merge';
    value: unknown;
    group?: string;
}

function wrapped(v: unknown): v is WrappedProp {
    return typeof v === 'object' && v !== null && KIND in v;
}

export const SESSION_FLASH_KEY = 'inertia.flash_data';
const SHARED_KEY = 'inertia.shared';

/** The page object sent to the client (and asserted by tests). */
export interface InertiaPage {
    component: string;
    props: Record<string, unknown>;
    url: string;
    version: string | null;
    flash?: Record<string, unknown>;
    clearHistory?: boolean;
    encryptHistory?: boolean;
    deferredProps?: Record<string, string[]>;
}

export class InertiaResponse {
    readonly viewData: Record<string, unknown> = {};

    constructor(
        readonly component: string,
        readonly props: Props = {},
    ) {}

    with(key: string | Props, value?: unknown): this {
        if (typeof key === 'object') Object.assign(this.props, key);
        else this.props[key] = value;
        return this;
    }

    /** Resolve shared + page props for a request (partial reload headers honoured). */
    async resolvePage(req: Request): Promise<InertiaPage> {
        const shared = (req.attributes.get(SHARED_KEY) as Props | undefined) ?? {};
        const all: Props = { ...shared, ...this.props };
        const partialComponent = req.header('x-inertia-partial-component');
        const isPartial = req.inertia() && partialComponent === this.component;
        const only = isPartial ? splitHeader(req.header('x-inertia-partial-data')) : null;
        const except = isPartial ? splitHeader(req.header('x-inertia-partial-except')) : null;
        const withoutDefer = scoped<boolean>('inertia.withoutDefer', false);

        const props: Record<string, unknown> = {};
        const deferred: Record<string, string[]> = {};
        for (const [key, raw] of Object.entries(all)) {
            const kind = wrapped(raw) ? raw[KIND] : null;
            if (isPartial) {
                if (kind !== 'always') {
                    if (only && only.length && !only.includes(key)) continue;
                    if (except && except.includes(key)) continue;
                }
            } else if (kind === 'optional') {
                continue;
            } else if (kind === 'defer' && !withoutDefer) {
                const group = (raw as WrappedProp).group ?? 'default';
                (deferred[group] ??= []).push(key);
                continue;
            }
            props[key] = await resolveValue(wrapped(raw) ? raw.value : raw);
        }

        const page: InertiaPage = {
            component: this.component,
            props: JSON.parse(JSON.stringify(props)) as Record<string, unknown>,
            url: req.url.pathname + req.url.search,
            // HandleInertiaRequests::version (kept on the request), else the asset version.
            version: req.attributes.has('inertia.version') ? ((req.attributes.get('inertia.version') as string | null) ?? null) : assetVersion(),
        };
        if (req.hasSession()) {
            const flash = req.session().get<Record<string, unknown> | undefined>(SESSION_FLASH_KEY);
            if (flash && Object.keys(flash).length) {
                page.flash = JSON.parse(JSON.stringify(flash)) as Record<string, unknown>;
                req.session().forget(SESSION_FLASH_KEY);
            }
            if (req.session().pull('inertia.clear_history', false)) page.clearHistory = true;
        }
        if (Object.keys(deferred).length) page.deferredProps = deferred;
        return page;
    }

    /** JSON page for Inertia visits, else an HTML shell carrying the page (the React app renders pages itself). */
    async toResponse(req: Request): Promise<HttpResponse> {
        const page = await this.resolvePage(req);
        if (req.inertia()) {
            const res = new JsonResponse(page, 200, { vary: 'X-Inertia', 'x-inertia': 'true' });
            res.original = page;
            return res;
        }
        // app.blade.php: a package's head tags (Extensions::headTags) go in the head, raw.
        const { extensions } = await import('@/server/support/Extensions/Extensions');
        const headTags = extensions().headTags(page as unknown as Record<string, unknown>).join('');
        // app.blade.php: a status page's link preview tags and favicon (support/StatusPages/statusHead).
        const { statusHead } = await import('@/server/support/StatusPages/statusHead');
        const statusTags = statusHead(page, req.url.origin + req.url.pathname);
        // A page navigation is drawn from `original` by the App Router and never reads this, a second copy of all its data.
        const html = () => `<!DOCTYPE html><html><head><meta charset="utf-8">${statusTags}${headTags}</head><body><div id="app" data-page="${escapeHtml(phpJsonEncode(page))}"></div></body></html>`;
        const res = new HttpResponse(html, 200, { 'content-type': 'text/html; charset=UTF-8' });
        res.original = page;
        return res;
    }
}

/** Whether a prop holds a function or a promise anywhere resolveValue() looks. Most hold neither, and are used as they are. */
function isPending(value: unknown): boolean {
    if (typeof value === 'function' || value instanceof Promise) return true;
    if (Array.isArray(value)) return value.some(isPending);
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
    for (const key in value) if (Object.hasOwn(value, key) && isPending((value as Record<string, unknown>)[key])) return true;
    return false;
}

async function resolveValue(value: unknown): Promise<unknown> {
    if (!isPending(value)) return value;
    let v = value;
    if (typeof v === 'function') v = await (v as () => unknown)();
    else if (v instanceof Promise) v = await v;
    if (Array.isArray(v)) return Promise.all(v.map(resolveValue));
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
            // Scalar props are already resolved. Large lists can contain many thousands of them.
            out[k] = x !== null && (typeof x === 'object' || typeof x === 'function') ? await resolveValue(x) : x;
        }
        return out;
    }
    return v;
}

function splitHeader(v: string | null): string[] | null {
    if (v === null) return null;
    return v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

/** json_encode() with PHP's default flags: escaped slashes and \uXXXX for non-ASCII. */
export function phpJsonEncode(value: unknown): string {
    return JSON.stringify(value)
        .replace(/\//g, '\\/')
        .replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/** Inertia::render. */
export function inertia(component: string, props: Props = {}): InertiaResponse {
    return new InertiaResponse(component, props);
}

/** Add shared props for this request (HandleInertiaRequests::share / Inertia::share). */
export function shareInertia(req: Request, props: Props): void {
    req.attributes.set(SHARED_KEY, { ...((req.attributes.get(SHARED_KEY) as Props | undefined) ?? {}), ...props });
}

export const Inertia = {
    render: inertia,
    share(key: string | Props, value?: unknown): void {
        const req = scoped<Request>('request');
        if (!req) return;
        shareInertia(req, typeof key === 'object' ? key : { [key]: value });
    },
    /** Loaded after the first render (excluded from the initial page; listed in deferredProps). */
    defer(fn: () => unknown, group = 'default'): WrappedProp {
        return { [KIND]: 'defer', value: fn, group };
    },
    /** Only when a partial reload asks for it (Inertia::optional / lazy). */
    optional(fn: () => unknown): WrappedProp {
        return { [KIND]: 'optional', value: fn };
    },
    /** Included even in partial reloads that don't ask for it. */
    always(value: unknown): WrappedProp {
        return { [KIND]: 'always', value };
    },
    /** Inertia::flash: data for the next page's `flash`, kept in the session. */
    flash(key: string | Record<string, unknown>, value?: unknown): void {
        const req = scoped<Request>('request');
        if (!req || !req.hasSession()) return;
        const current = req.session().get<Record<string, unknown>>(SESSION_FLASH_KEY, {});
        req.session().flash(SESSION_FLASH_KEY, typeof key === 'object' ? { ...current, ...key } : { ...current, [key]: value });
    },
    /** Inertia::location: 409 + X-Inertia-Location for Inertia visits, else a redirect. */
    location(url: string): HttpResponse {
        const req = scoped<Request>('request');
        if (req?.inertia()) return new HttpResponse('', 409, { 'x-inertia-location': url });
        return new RedirectResponse(url);
    },
    clearHistory(): void {
        scoped<Request>('request')?.session().put('inertia.clear_history', true);
    },
};
