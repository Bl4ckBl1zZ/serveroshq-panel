/**
 * redirect() / back() / to_route() helpers.
 *
 *   return redirect().route('dashboard');
 *   return redirect('/login');
 *   return back().with('status', 'saved');
 *   return redirect().intended(route('dashboard'));
 */
import { scoped } from '@/server/context';
import type { Request } from './Request';
import { RedirectResponse } from './responses';
import { route, url } from './router';

/** url()->previous(): Referer, else the session's previous URL, else the root. */
export function previousUrl(fallback?: string): string {
    const req = scoped<Request>('request');
    const referer = req?.header('referer');
    // UrlGenerator::previous(): the Referer goes through to(), so a relative one comes back absolute.
    if (referer) return url(referer);
    const prev = req?.hasSession() ? req.session().previousUrl() : null;
    return prev || (fallback ? url(fallback) : url('/'));
}

class Redirector {
    to(path: string, status = 302): RedirectResponse {
        return new RedirectResponse(url(path), status);
    }
    away(target: string, status = 302): RedirectResponse {
        return new RedirectResponse(target, status);
    }
    route(name: string, params: unknown = {}, status = 302): RedirectResponse {
        return new RedirectResponse(route(name, params), status);
    }
    back(status = 302, fallback?: string): RedirectResponse {
        return new RedirectResponse(previousUrl(fallback), status);
    }
    /** To the URL stored by the auth middleware (`url.intended`), else the default. */
    intended(fallback = '/', status = 302): RedirectResponse {
        const req = scoped<Request>('request');
        const target = req?.hasSession() ? req.session().pull<string | null>('url.intended', null) : null;
        return new RedirectResponse(target ?? url(fallback), status);
    }
    /** Redirector::guest: remember where they were going (this URL for page GETs, else the previous one). */
    guest(path: string, status = 302): RedirectResponse {
        const req = scoped<Request>('request');
        if (req?.hasSession()) {
            const intended = req.method === 'GET' && req.route && !req.expectsJson() ? req.fullUrl() : previousUrl();
            if (intended) req.session().put('url.intended', intended);
        }
        return this.to(path, status);
    }
    /** Redirector::setIntendedUrl. */
    setIntendedUrl(target: string): void {
        scoped<Request>('request')?.session().put('url.intended', target);
    }
    refresh(): RedirectResponse {
        const req = scoped<Request>('request');
        return new RedirectResponse(req ? req.fullUrl() : url('/'));
    }
}

const redirector = new Redirector();

export function redirect(): Redirector;
export function redirect(to: string, status?: number): RedirectResponse;
export function redirect(to?: string, status = 302): Redirector | RedirectResponse {
    return to === undefined ? redirector : redirector.to(to, status);
}

export function back(status = 302, fallback?: string): RedirectResponse {
    return redirector.back(status, fallback);
}

export function toRoute(name: string, params: unknown = {}, status = 302): RedirectResponse {
    return redirector.route(name, params, status);
}
