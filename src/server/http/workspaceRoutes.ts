/**
 * Route questions the multi-host middleware ask (App\Support\Workspaces\Dashboard
 * routes()/workspaceAt()/isWorkspaceRoute(), WorkspaceSlugs, ResolveCustomDomain::rewrite).
 *
 *   isWorkspaceRoute(req.route?.def)          // '{workspace}/...' on the dashboard host
 *   workspaceAt('GET', '/acme/machines')      // 'acme'
 *   dashboardRoutes('GET', 'acme', '/machines')
 */
import { Edition } from '@/server/support/Edition';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { matchRoute } from './router';
import type { Request } from './Request';
import type { RouteDef } from './types';

export const WORKSPACE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** WorkspaceSlugs::RESERVED. */
export const RESERVED_SLUGS = [
    'about', 'account', 'accounts', 'admin', 'administrator', 'api', 'app', 'apps', 'ask',
    'assets', 'auth', 'billing', 'blog', 'build', 'careers', 'cdn', 'changelog', 'checkout',
    'cloud', 'console', 'contact', 'dashboard', 'deck', 'demo', 'dev', 'discord', 'docs',
    'donate', 'email', 'feedback', 'forgot-password', 'ftp', 'github', 'health', 'help', 'home',
    'imap', 'install', 'integrations', 'internal', 'invitations', 'join-requests', 'locale',
    'login', 'logout', 'mail', 'mcp', 'my', 'ns1', 'ns2', 'oauth', 'panel', 'partners',
    'passkeys', 'pitch', 'pop', 'portal', 'register', 'reset-password', 'root', 'scim',
    'security', 'serveros', 'settings', 'shape', 'shop', 'signin', 'signup', 'smtp', 'sso',
    'staging', 'start', 'startups', 'static', 'status', 'storage', 'store', 'support', 'synteq',
    'system', 'test', 'themes', 'two-factor-challenge', 'unsubscribe', 'user', 'users',
    'vendor', 'waitlist', 'webhooks', 'workspace', 'workspaces', 'www',
];

/** Dashboard::isWorkspaceRoute: uri starts with {workspace} and the route lives on the dashboard host. */
export function isWorkspaceRoute(def: RouteDef | null | undefined): boolean {
    return !!def && def.uri.startsWith('{workspace') && def.domain[Edition.current()] === 'dashboard';
}

/** Dashboard::workspaceAt: the workspace slug a dashboard path routes to, if any. */
export function workspaceAt(method: string, path: string): string | null {
    const m = matchRoute(method === 'HEAD' ? 'GET' : method, Dashboard.host(), '/' + path.replace(/^\/+/, ''));
    if (!m || 'methodNotAllowed' in m) return null;
    const slug = m.parameters.workspace;
    return isWorkspaceRoute(m.def) && typeof slug === 'string' ? slug : null;
}

/** Dashboard::routes: does `/slug + path` route to that workspace on the dashboard? */
export function dashboardRoutes(method: string, slug: string, path: string): boolean {
    const p = '/' + path.replace(/^\/+/, '');
    return workspaceAt(method, '/' + slug + (p === '/' ? '' : p)) === slug;
}

/** A slug-looking first path segment that isn't reserved (ResolveWorkspacePath::slug). */
export function slugOf(path: string): string | null {
    const slug = path.replace(/^\/+/, '').split('/', 1)[0] ?? '';
    return WORKSPACE_SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.includes(slug) ? slug : null;
}

/** ResolveCustomDomain::rewrite: serve the request as if it came to `host` (and `path` / full `uri`). */
export function rewriteRequest(req: Request, host: string, path: string | null = null, uri: string | null = null): void {
    const port = req.url.port;
    req.url.host = host + (port ? `:${port}` : '');
    if (uri !== null) {
        const u = new URL(uri, req.url.origin);
        req.url.pathname = u.pathname;
        req.url.search = u.search;
    } else if (path !== null) {
        req.url.pathname = path;
    }
}
