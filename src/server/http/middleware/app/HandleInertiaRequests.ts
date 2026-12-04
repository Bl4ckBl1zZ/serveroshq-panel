/**
 * App\Http\Middleware\HandleInertiaRequests (Inertia\Middleware behaviour) and
 * App\Http\Middleware\HandleInstallerRequests.
 *
 * Shares the props from shared.ts, then on the way out:
 * - `Vary: X-Inertia` on every response;
 * - for Inertia visits: a GET whose X-Inertia-Version differs from ours (null -> '')
 *   becomes a 409 location visit (flash kept); an empty 200 goes back;
 *   302 -> 303 after PUT/PATCH/DELETE; a redirect with a #fragment becomes
 *   409 + X-Inertia-Redirect.
 */
import { config } from '@/server/laravel/config';
import { getLocale } from '@/server/laravel/translator';
import { extensions } from '@/server/support/Extensions/Extensions';
import type { MarketingSite } from '@/server/support/Extensions/MarketingSite';
import { assetVersion } from '../../assetVersion';
import { Inertia, shareInertia } from '../../inertia';
import { back } from '../../redirect';
import { HttpResponse } from '../../responses';
import { resolveValidationErrors, sharedProps } from '../../shared';
import type { Request } from '../../Request';
import type { Middleware, Next } from '../../types';

/** Inertia::getVersion() for a request outside a package site: the asset version, '' for none. */
export function inertiaVersion(): string {
    return assetVersion() ?? '';
}

/** Where the request's version (HandleInertiaRequests::version) is kept for the page object. */
export const VERSION_ATTRIBUTE = 'inertia.version';

/** HandleInertiaRequests::marketingSite: the package site whose routes this request is on, if any. */
function marketingSite(req: Request): MarketingSite | null {
    const site = extensions().marketingSite();
    return site !== null && site.routes.length > 0 && req.routeIs(...site.routes) ? site : null;
}

/** HandleInertiaRequests::rootView: a package site's own root view, else the panel's `app`. */
export function rootView(req: Request): string {
    return marketingSite(req)?.rootView ?? 'app';
}

/** HandleInertiaRequests::shouldServerRender: only a package site's pages, in English. */
export function shouldServerRender(req: Request): boolean {
    return marketingSite(req) !== null && getLocale() === 'en';
}

/**
 * HandleInertiaRequests::version: Inertia's asset version (assetVersion.ts; null without a
 * build), `marketing-` in front on a package site's pages. PanelVersionController answers with it.
 */
export function version(req: Request): string | null {
    const base = assetVersion();
    return marketingSite(req) !== null ? `marketing-${base ?? ''}` : base;
}

function isEmptyBody(res: HttpResponse): boolean {
    return res.body === null || res.body === '' || (typeof res.body === 'string' && res.body.length === 0);
}

async function inertiaResponse(req: Request, next: Next, current: string | null): Promise<HttpResponse> {
    req.attributes.set(VERSION_ATTRIBUTE, current);
    let res = await next(req);
    res.headers.set('vary', res.headers.get('vary') ? `${res.headers.get('vary')}, X-Inertia` : 'X-Inertia');
    if (!req.inertia()) return res;
    if (req.method === 'GET' && (req.header('x-inertia-version') ?? '') !== (current ?? '')) {
        if (req.hasSession()) req.session().reflash();
        res = new HttpResponse('', 409, { 'x-inertia-location': req.fullUrl(), 'x-inertia-version': current ?? '' });
        return res;
    }
    if (res.status === 200 && isEmptyBody(res)) res = back();
    if (res.status === 302 && ['PUT', 'PATCH', 'DELETE'].includes(req.method)) res.status = 303;
    const location = res.headers.get('location') ?? '';
    if (res.isRedirect() && location.includes('#') && !req.prefetch()) {
        return new HttpResponse('', 409, { 'x-inertia-redirect': location });
    }
    return res;
}

/** Where the request's root view is kept for the page render (Inertia::setRootView). */
export const ROOT_VIEW_ATTRIBUTE = 'inertia.rootView';

export const handleInertiaRequests: Middleware = async (req, next) => {
    req.attributes.set(ROOT_VIEW_ATTRIBUTE, rootView(req));
    shareInertia(req, await sharedProps(req));
    return inertiaResponse(req, next, version(req));
};

/** HandleInstallerRequests::share: the installer pages' smaller set. */
export const handleInstallerRequests: Middleware = async (req, next) => {
    shareInertia(req, {
        errors: Inertia.always(resolveValidationErrors(req)),
        name: config('app.name'),
        locale: getLocale(),
        auth: { user: null },
    });
    return inertiaResponse(req, next, assetVersion());
};
