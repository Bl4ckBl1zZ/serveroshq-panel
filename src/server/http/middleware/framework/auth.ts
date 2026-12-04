/**
 * Illuminate\Auth\Middleware\*: Authenticate (`auth`, `auth:web`),
 * RedirectIfAuthenticated (`guest`), EnsureEmailIsVerified (`verified`),
 * RequirePassword (`password.confirm`), Authorize (`can:ability,param`), and
 * Illuminate\Routing\Middleware\ValidateSignature (`signed`).
 */
import { Auth, auth, guard as authGuard } from '@/server/auth';
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clockState';
import { InvalidSignatureException, validateSignature as validateUrlSignature } from '@/server/laravel/url';
import { redirect } from '../../redirect';
import { AuthenticationException, HttpException, json } from '../../responses';
import { hasRoute, route, url } from '../../router';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';
import '@/server/policies';

// ------------------------------------------------------------ Authenticate

/** bootstrap/app.php redirectGuestsTo: the custom domain's /login, else APP_URL/login. */
export function guestRedirect(req: Request): string {
    return req.attributes.has('custom_domain') ? url('/login') : String(config('app.url') ?? '').replace(/\/+$/, '') + '/login';
}

export const authenticate: Middleware = async (req, next, ...guards) => {
    const names = guards.length ? guards : [null];
    for (const name of names) {
        const g = authGuard(name);
        await g.resolve();
        if (g.check()) {
            if (name) Auth.shouldUse(name);
            return next(req);
        }
    }
    throw new AuthenticationException('Unauthenticated.', req.expectsJson() ? null : guestRedirect(req));
};

// ------------------------------------------------------------ RedirectIfAuthenticated

const redirectIfAuthenticatedState: { callback: ((req: Request) => string) | null } = { callback: null };

export const RedirectIfAuthenticated = {
    redirectUsing(cb: ((req: Request) => string) | null): void {
        redirectIfAuthenticatedState.callback = cb;
    },
};

function defaultRedirectUri(): string {
    for (const name of ['dashboard', 'home']) if (hasRoute(name)) return route(name);
    return '/';
}

export const redirectIfAuthenticated: Middleware = async (req, next, ...guards) => {
    for (const name of guards.length ? guards : [null]) {
        const g = authGuard(name);
        await g.resolve();
        if (g.check()) return redirect(redirectIfAuthenticatedState.callback ? redirectIfAuthenticatedState.callback(req) : defaultRedirectUri());
    }
    return next(req);
};

// ------------------------------------------------------------ EnsureEmailIsVerified

/** MustVerifyEmail::hasVerifiedEmail (App\Models\User implements it). */
export function hasVerifiedEmail(user: unknown): boolean {
    if (!user) return false;
    const u = user as { hasVerifiedEmail?: () => boolean; getAttribute?: (k: string) => unknown };
    if (typeof u.hasVerifiedEmail === 'function') return Boolean(u.hasVerifiedEmail());
    const at = typeof u.getAttribute === 'function' ? u.getAttribute('email_verified_at') : (user as Record<string, unknown>).email_verified_at;
    return at !== null && at !== undefined;
}

export const ensureEmailIsVerified: Middleware = async (req, next, redirectToRoute) => {
    const user = req.user();
    if (!user || !hasVerifiedEmail(user)) {
        if (req.expectsJson()) throw new HttpException(403, 'Your email address is not verified.');
        return redirect().guest(route(redirectToRoute || 'verification.notice'));
    }
    return next(req);
};

// ------------------------------------------------------------ RequirePassword

/** RequirePassword::shouldConfirmPassword. */
export function shouldConfirmPassword(req: Request, timeoutSeconds: number | null = null): boolean {
    const confirmedAt = Math.floor(nowMs() / 1000) - Number(req.session().get('auth.password_confirmed_at', 0) ?? 0);
    return confirmedAt > (timeoutSeconds ?? Number(config('auth.password_timeout', 10800)));
}

export const requirePassword: Middleware = async (req, next, redirectToRoute, timeout) => {
    if (shouldConfirmPassword(req, timeout ? Number(timeout) : null)) {
        if (req.expectsJson()) return json({ message: 'Password confirmation required.' }, 423);
        return redirect().guest(route(redirectToRoute || 'password.confirm'));
    }
    return next(req);
};

// ------------------------------------------------------------ Authorize

export const authorize: Middleware = async (req, next, ability, ...models) => {
    const args = models.map((m) => {
        const trimmed = m.trim();
        if (/^[A-Z][\w\\]*$/.test(trimmed) && trimmed.includes('\\')) return trimmed;
        const bound = req.routeParameter(trimmed, null);
        if (bound !== null && bound !== undefined) return bound;
        const quoted = /^['"](.*)['"]$/.exec(trimmed);
        return quoted ? quoted[1] : null;
    });
    await Gate.authorize(ability, ...args);
    return next(req);
};

// ------------------------------------------------------------ ValidateSignature

/** `signed`, `signed:relative`, `signed:relative,param`: laravel/url.ts validateSignature (403 'Invalid signature.'). */
export const validateSignature: Middleware = async (req, next, ...args) => {
    try {
        validateUrlSignature(req.url, ...args);
    } catch (e) {
        if (e instanceof InvalidSignatureException) throw new HttpException(403, e.message || 'Invalid signature.');
        throw e;
    }
    return next(req);
};

export { auth };
