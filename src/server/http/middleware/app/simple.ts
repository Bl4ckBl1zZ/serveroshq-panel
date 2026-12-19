/**
 * Small self-contained app middleware:
 * SecurityHeaders, McpCors, HandleAppearance, AdminOnMainDomain,
 * AllowWorkspacePasskeys, RunPackageWebMiddleware.
 */
import { validAppearance } from '@/appearance';
import { scoped, setScoped } from '@/server/context';
import { Impersonation } from '../../impersonation';
import { config } from '@/server/laravel/config';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { extensionMiddleware, WEB } from '../../extensionHooks';
import { redirect } from '../../redirect';
import type { Request } from '../../Request';
import { HttpResponse } from '../../responses';
import type { Middleware } from '../../types';

/** App\Http\Middleware\SecurityHeaders. */
export const securityHeaders: Middleware = async (req, next) => {
    const res = await next(req);
    const h = res.headers;
    const policy = h.get('content-security-policy') ?? '';
    if (policy === '') h.set('content-security-policy', "frame-ancestors 'self'");
    if (!policy.includes('frame-ancestors') && !h.has('x-frame-options')) h.set('x-frame-options', 'SAMEORIGIN');
    h.set('x-content-type-options', 'nosniff');
    if (!h.has('referrer-policy')) h.set('referrer-policy', 'strict-origin-when-cross-origin');
    if (req.secure() && String(config('app.url') ?? '').startsWith('https://') && !h.has('strict-transport-security')) {
        h.set('strict-transport-security', 'max-age=31536000');
    }
    return res;
};

/** App\Http\Middleware\McpCors: any origin (these endpoints never use cookies). */
export const mcpCors: Middleware = async (req, next) => {
    const res = req.isMethod('OPTIONS') ? new HttpResponse('', 204) : await next(req);
    res.headers.set('access-control-allow-origin', '*');
    res.headers.set('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    res.headers.set('access-control-allow-headers', 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID');
    res.headers.set('access-control-expose-headers', 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version');
    res.headers.set('access-control-max-age', '86400');
    return res;
};

/** App\Http\Middleware\HandleAppearance: `View::share('appearance', ...)` becomes scoped('appearance'). */
export const handleAppearance: Middleware = (req, next) => {
    const saved = Impersonation.active(req) ? null : validAppearance(req.user<{ appearance?: unknown }>()?.appearance);
    setScoped('appearance', saved ?? validAppearance(req.cookie('appearance')) ?? 'system');
    return next(req);
};

/** App\Http\Middleware\AdminOnMainDomain: /admin pages only on APP_DOMAIN. */
export const adminOnMainDomain: Middleware = (req, next) => {
    const main = String(config('app.domain') ?? '');
    if ((req.is('admin') || req.is('admin/*')) && !req.is('admin/return') && main !== '' && req.host() !== main) {
        return Promise.resolve(redirect().away(String(config('app.url') ?? '').replace(/\/+$/, '') + req.url.pathname + req.url.search));
    }
    return next(req);
};

/** Request attribute holding this request's passkey origins (set by AllowWorkspacePasskeys). */
export const PASSKEY_ORIGINS = 'passkeys.allowed_origins';

/**
 * config('passkeys.allowed_origins') for this request. PHP adds the workspace
 * host to the config per request; a Node process serves many requests, so the
 * addition lives on the request (`req.attributes`, readable after the request in
 * tests as `response.request.attributes`) and passkey code reads it through here.
 */
export function allowedPasskeyOrigins(req: Request | null = scoped<Request>('request') ?? null): string[] {
    const own = req?.attributes.get(PASSKEY_ORIGINS);
    if (Array.isArray(own)) return own as string[];
    return [...((config<string[]>('passkeys.allowed_origins', []) ?? []) as string[])];
}

/** App\Http\Middleware\AllowWorkspacePasskeys: workspace hosts are passkey origins too. */
export const allowWorkspacePasskeys: Middleware = (req, next) => {
    const domain = String(config('app.domain') ?? '');
    const host = req.host().toLowerCase();
    if ((domain !== '' && host.endsWith('.' + domain)) || Dashboard.on(host)) {
        req.attributes.set(PASSKEY_ORIGINS, [...new Set([...allowedPasskeyOrigins(req), req.root()])]);
    }
    return next(req);
};

/** App\Http\Middleware\RunPackageWebMiddleware: the extension slot's middleware, in order. */
export const runPackageWebMiddleware: Middleware = async (req, next, slot = WEB) => {
    const stack = extensionMiddleware(slot);
    if (!stack.length) return next(req);
    // Loaded lazily: the kernel imports the middleware registry, which imports this module.
    const { pipeline } = await import('../../kernel');
    return pipeline(
        req,
        stack.map((mw) => ({ mw, params: [] })),
        next,
    );
};
