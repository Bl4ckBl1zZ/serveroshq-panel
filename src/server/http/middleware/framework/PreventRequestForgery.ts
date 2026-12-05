/**
 * Illuminate\Foundation\Http\Middleware\PreventRequestForgery (Laravel 13's
 * VerifyCsrfToken): a request passes when it
 *   - reads (GET, HEAD, OPTIONS),
 *   - runs in unit tests (scoped('testing'), or config('app.env') === 'testing' inside Vitest),
 *   - is in the except list,
 *   - comes from the same origin (`Sec-Fetch-Site: same-origin`; `same-site` when allowed),
 *   - or carries the session token as `_token`, `X-CSRF-TOKEN`, or the encrypted
 *     `X-XSRF-TOKEN` (the XSRF-TOKEN cookie's value).
 * Otherwise TokenMismatchException (419). Passing responses get the XSRF-TOKEN
 * cookie (not HttpOnly; EncryptCookies encrypts it).
 *
 * Routes opt out with withoutMiddleware (the kernel drops it from their stack).
 */
import { scoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { crypt } from '@/server/laravel/encrypter';
import { removeCookieValuePrefix } from '../../cookies';
import { TokenMismatchException } from '../../responses';
import { sessionConfig } from '../../sessionHandlers';
import { hashEquals } from '@/server/auth/UserProvider';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

const state = { except: [] as string[], allowSameSite: false, originOnly: false };

export const PreventRequestForgery = {
    /** PreventRequestForgery::except([...]) */
    except(uris: string | string[]): void {
        state.except = [...new Set([...state.except, ...(Array.isArray(uris) ? uris : [uris])])];
    },
    allowSameSite(allow = true): void {
        state.allowSameSite = allow;
    },
    useOriginOnly(originOnly = true): void {
        state.originOnly = originOnly;
    },
    flushState(): void {
        state.except = [];
        state.allowSameSite = false;
        state.originOnly = false;
    },
};

/** Laravel's runningUnitTests(). */
export function runningUnitTests(): boolean {
    return config('app.env') === 'testing' || scoped<boolean>('testing', false) === true;
}

/**
 * Laravel's `runningInConsole() && runningUnitTests()`: only inside the test runner, so a live
 * server started with APP_ENV=testing still checks the token.
 */
function skipsForUnitTests(): boolean {
    if (scoped<boolean>('testing', false) === true) return true;
    return config('app.env') === 'testing' && !!process.env.VITEST;
}

function inExceptArray(req: Request): boolean {
    return state.except.some((e) => {
        const pattern = e === '/' ? e : e.replace(/^\/+|\/+$/g, '');
        return req.fullUrl() === pattern || req.is(pattern);
    });
}

function hasValidOrigin(req: Request): boolean {
    const site = req.header('sec-fetch-site');
    if (site === 'same-origin') return true;
    if (site === 'same-site' && state.allowSameSite) return true;
    if (state.originOnly) throw new TokenMismatchException('Origin mismatch.');
    return false;
}

function tokenFromRequest(req: Request): string | null {
    let token = req.input<unknown>('_token') || req.header('x-csrf-token');
    const header = req.header('x-xsrf-token');
    if (!token && header) {
        try {
            token = removeCookieValuePrefix(crypt().decryptString(header));
        } catch {
            token = '';
        }
    }
    return typeof token === 'string' ? token : null;
}

function tokensMatch(req: Request): boolean {
    if (!req.hasSession()) return false;
    const sessionToken = req.session().token();
    const token = tokenFromRequest(req);
    return typeof sessionToken === 'string' && typeof token === 'string' && hashEquals(sessionToken, token);
}

export const preventRequestForgery: Middleware = async (req, next) => {
    if (['HEAD', 'GET', 'OPTIONS'].includes(req.method) || skipsForUnitTests() || inExceptArray(req) || hasValidOrigin(req) || tokensMatch(req)) {
        const res = await next(req);
        if (!state.originOnly && req.hasSession()) {
            const cfg = sessionConfig();
            res.cookies = res.cookies.filter((c) => c.name !== 'XSRF-TOKEN');
            res.cookie('XSRF-TOKEN', req.session().token() ?? '', {
                minutes: cfg.lifetime,
                path: cfg.path,
                domain: cfg.domain,
                secure: cfg.secure ?? req.secure(),
                httpOnly: false,
                sameSite: cfg.same_site ?? undefined,
            });
        }
        return res;
    }
    throw new TokenMismatchException('CSRF token mismatch.');
};
