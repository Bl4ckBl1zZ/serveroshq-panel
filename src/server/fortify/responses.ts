/**
 * The app's Fortify responses (app/Http/Responses, bound in FortifyServiceProvider::register):
 *
 * - loginResponse: LoginResponse, also the TwoFactorLoginResponse and RegisterResponse.
 *   JSON: `{two_factor: false, redirect}` (201 `{redirect}` after sign-up); else an
 *   Inertia location visit to the intended URL (Fortify::redirects('login')).
 * - logoutResponse: LogoutResponse. JSON: 204, or `{redirect}` when a sign-in hook
 *   wants the identity provider's sign-out; else a visit to APP_URL (or the IdP).
 */
import { Inertia } from '@/server/http/inertia';
import { redirect } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { JsonResponse, noContent, type HttpResponse } from '@/server/http/responses';
import { config } from '@/server/laravel/config';
import { Fortify } from './Fortify';

/** LogoutResponse::REDIRECT: request attribute with the IdP's sign-out URL. */
export const SIGN_OUT_REDIRECT = 'sign_out.redirect';

export function loginResponse(req: Request): HttpResponse {
    const registered = req.routeIs('register.store');
    if (registered) req.session().put('celebrate_trial', true);
    const url = redirect().intended(Fortify.redirects('login')).getTargetUrl();
    if (req.wantsJson()) {
        return registered ? new JsonResponse({ redirect: url }, 201) : new JsonResponse({ two_factor: false, redirect: url });
    }
    return Inertia.location(url);
}

export function logoutResponse(req: Request): HttpResponse {
    const idpValue = req.attributes.get(SIGN_OUT_REDIRECT);
    const idp = typeof idpValue === 'string' && idpValue !== '' ? idpValue : null;
    if (req.wantsJson()) return idp === null ? noContent(204) : new JsonResponse({ redirect: idp });
    if (idp !== null) return req.header('x-inertia') ? Inertia.location(idp) : redirect().away(idp);
    return Inertia.location(String(config('app.url') ?? '').replace(/\/+$/, ''));
}
