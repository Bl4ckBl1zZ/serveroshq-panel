/**
 * Multi-host middleware that only need routing and the workspaces table:
 * RedirectLegacyWorkspaceHost, ResolveWorkspacePath, RestoreCustomDomain and
 * BindCustomDomainSession. (ResolveCustomDomain itself needs the custom domain
 * port; until then `custom_domain` is never set and the custom-domain branches
 * below don't run.)
 */
import { Auth } from '@/server/auth';
import { db } from '@/server/db';
import { config } from '@/server/laravel/config';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Edition } from '@/server/support/Edition';
import { accountRoutes } from '../../extensionHooks';
import { Inertia } from '../../inertia';
import { redirect } from '../../redirect';
import { HttpException, RedirectResponse } from '../../responses';
import { allRoutes, domainHost, matchRoute } from '../../router';
import { dashboardRoutes, isWorkspaceRoute, rewriteRequest, slugOf } from '../../workspaceRoutes';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

async function workspaceExists(slug: string): Promise<boolean> {
    return (await db().selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirst()) !== undefined;
}

function queryString(req: Request): string {
    return req.url.search.replace(/^\?/, '');
}

// ------------------------------------------------------------ RedirectLegacyWorkspaceHost

/** A route is registered on this exact host. */
function routedHost(host: string): boolean {
    const edition = Edition.current();
    return allRoutes().some((def) => {
        const kind = def.domain[edition] ?? null;
        return kind !== null && kind !== 'workspace-subdomain' && domainHost(kind) === host;
    });
}

export const redirectLegacyWorkspaceHost: Middleware = async (req, next) => {
    const slug = Dashboard.slugFromLegacyHost(req.host());
    const path = req.pathInfo();
    if (slug === null || req.is('mcp', '.well-known', '.well-known/*') || !dashboardRoutes(req.method, slug, path) || routedHost(req.host())) {
        return next(req);
    }
    if (!(await workspaceExists(slug))) throw new HttpException(404);
    const query = queryString(req);
    return new RedirectResponse(Dashboard.url(slug, path) + (query === '' ? '' : '?' + query), req.isMethod('GET') || req.isMethod('HEAD') ? 301 : 308);
};

// ------------------------------------------------------------ ResolveWorkspacePath

export const WORKSPACE_COOKIE = 'workspace';

function refererPath(req: Request): string {
    try {
        const ref = new URL(req.header('referer') ?? '');
        return ref.hostname.toLowerCase() === req.host() ? ref.pathname : '';
    } catch {
        return '';
    }
}

function under(path: string, slug: string): boolean {
    return path === '/' + slug || path.startsWith('/' + slug + '/');
}

function prefixed(req: Request, slug: string, path: string): string {
    const query = queryString(req);
    return '/' + slug + (path === '/' ? '' : path) + (query === '' ? '' : '?' + query);
}

async function routable(req: Request): Promise<boolean> {
    const m = matchRoute(req.method === 'HEAD' ? 'GET' : req.method, req.host(), req.pathInfo());
    if (!m || 'methodNotAllowed' in m) return false;
    const slug = m.parameters.workspace;
    return !isWorkspaceRoute(m.def) || (typeof slug === 'string' && (await workspaceExists(slug)));
}

export const resolveWorkspacePath: Middleware = async (req, next) => {
    if (req.attributes.has('custom_domain') || !Dashboard.on(req.host())) return next(req);
    const path = req.pathInfo();
    const slug = slugOf(refererPath(req));
    if (slug !== null && !under(path, slug) && dashboardRoutes(req.method, slug, path)) {
        const uri = prefixed(req, slug, path);
        if (req.isMethod('GET') && !req.header('x-inertia') && !req.ajax() && !req.expectsJson()) return new RedirectResponse(uri, 302);
        rewriteRequest(req, req.host(), null, uri);
    } else if (slug === null && req.isMethod('GET')) {
        const last = slugOf('/' + (req.cookie(WORKSPACE_COOKIE) ?? ''));
        if (last !== null && !under(path, last) && dashboardRoutes(req.method, last, path) && !(await routable(req))) {
            return new RedirectResponse(prefixed(req, last, path), 302);
        }
    }
    const res = await next(req);
    const workspace = req.routeParameter<{ getAttribute(k: string): unknown } | null>('workspace', null);
    const ws = workspace && typeof workspace === 'object' && typeof workspace.getAttribute === 'function' ? String(workspace.getAttribute('slug')) : null;
    if (isWorkspaceRoute(req.route?.def) && ws !== null && req.isMethod('GET') && res.status >= 200 && res.status < 300 && req.cookie(WORKSPACE_COOKIE) !== ws) {
        res.cookie(WORKSPACE_COOKIE, ws, { minutes: 525600, path: '/', domain: null, secure: req.secure(), httpOnly: true, sameSite: 'lax', raw: true });
    }
    return res;
};

// ------------------------------------------------------------ RestoreCustomDomain

/** Puts back the custom host ResolveCustomDomain swapped for the dashboard one, so URLs point at it. */
export const restoreCustomDomain: Middleware = (req, next) => {
    const host = req.attributes.get('custom_domain');
    if (typeof host === 'string') {
        const uri = req.attributes.get('custom_uri');
        rewriteRequest(req, host, null, typeof uri === 'string' ? uri : null);
    }
    return next(req);
};

// ------------------------------------------------------------ BindCustomDomainSession

export const CUSTOM_DOMAIN_SESSION_KEY = 'custom_domain_host';

export const WORKSPACE_ACCOUNT_ROUTES = [
    'workspace.settings.profile', 'workspace.settings.security', 'workspace.settings.api',
    'workspace.settings.api.keys.store', 'workspace.settings.mcp', 'workspace.settings.mcp.keys.store',
];

const ACCOUNT_ROUTES = [
    'profile.edit', 'profile.update', 'profile.destroy', 'profile.avatar.update', 'profile.avatar.destroy',
    'security.edit', 'user-password.update', 'sessions.destroy', 'sessions.destroy-others', 'social.connect',
    'social.disconnect', 'two-factor.enable', 'two-factor.confirm', 'two-factor.disable', 'two-factor.qr-code',
    'two-factor.secret-key', 'two-factor.recovery-codes', 'two-factor.regenerate-recovery-codes', 'passkey.store',
    'passkey.registration-options', 'passkey.destroy', 'mcp.oauth.authorize', 'mcp.oauth.approve', 'workspaces.index',
    'workspaces.store', 'workspaces.movable-machines', 'invitations.show', 'invitations.accept', 'join-requests.show',
];

function customHost(req: Request): string | null {
    const host = req.attributes.get('custom_domain');
    const ours = String(config('app.domain') ?? '').toLowerCase();
    return typeof host === 'string' && host !== ours && !host.endsWith(`.${ours}`) ? host : null;
}

async function signOutCustomDomain(req: Request): Promise<void> {
    const g = Auth.guard('web');
    if (!g.check()) {
        req.session().forget(CUSTOM_DOMAIN_SESSION_KEY);
        return;
    }
    await g.logoutCurrentDevice();
    await req.session().invalidate();
    req.session().regenerateToken();
}

export const bindCustomDomainSession: Middleware = async (req, next) => {
    const host = customHost(req);
    const bound = req.session().get(CUSTOM_DOMAIN_SESSION_KEY);
    if (typeof bound === 'string' && bound !== host) await signOutCustomDomain(req);
    if (host === null) return next(req);
    const name = req.routeName();
    if (name !== null && [...ACCOUNT_ROUTES, ...accountRoutes(), ...WORKSPACE_ACCOUNT_ROUTES].includes(name)) {
        const id = req.attributes.get('custom_workspace');
        const row = id ? ((await db().selectFrom('workspaces').select('slug').where('id', '=', Number(id)).executeTakeFirst()) as { slug: string } | undefined) : undefined;
        const slug = row?.slug ?? '';
        const base = slug !== '' && WORKSPACE_ACCOUNT_ROUTES.includes(name) ? Dashboard.url(slug) : String(config('app.url') ?? '').replace(/\/+$/, '');
        const target = base + req.url.pathname + req.url.search;
        AuditContext.nothingChanged();
        return req.header('x-inertia') ? Inertia.location(target) : redirect().away(target);
    }
    if (req.has('remember')) req.merge({ remember: false });
    const res = await next(req);
    if (Auth.guard('web').check()) req.session().put(CUSTOM_DOMAIN_SESSION_KEY, host);
    return res;
};
