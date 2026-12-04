/**
 * App\Http\Middleware\SendToCustomDomain: a workspace with a live dashboard domain is
 * opened there (through the signed-in hand-off at workspace.domains.go), and a custom
 * domain only serves its own workspace.
 */
import { Workspace } from '@/server/models/Workspace';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { Inertia } from '../../inertia';
import { redirect } from '../../redirect';
import { HttpException } from '../../responses';
import { route } from '../../router';
import type { Middleware } from '../../types';
import { WORKSPACE_ACCOUNT_ROUTES } from './workspaceHosts';

export const sendToCustomDomain: Middleware = async (req, next) => {
    const param = req.routeParameter<unknown>('workspace', null);
    const workspace = param instanceof Workspace ? param : null;
    if (workspace !== null && req.attributes.has('custom_domain') && req.attributes.get('custom_workspace') !== workspace.id) {
        throw new HttpException(404);
    }
    if (
        !req.isMethod('GET') ||
        req.attributes.has('custom_domain') ||
        workspace === null ||
        req.routeIs('workspace.domains.go', ...WORKSPACE_ACCOUNT_ROUTES) ||
        (req.expectsJson() && !req.header('x-inertia')) ||
        (await CustomDomains.dashboardHostFor(workspace.slug)) === null
    ) {
        return next(req);
    }

    const uri = req.url.pathname + req.url.search;
    const prefix = '/' + workspace.slug;
    const to = uri === prefix || uri.startsWith(prefix + '/') || uri.startsWith(prefix + '?') ? uri.slice(prefix.length) : uri;
    const go = route('workspace.domains.go', { workspace: workspace.slug, to: to.startsWith('/') ? to : '/' + to });

    return req.header('x-inertia') ? Inertia.location(go) : redirect(go);
};
