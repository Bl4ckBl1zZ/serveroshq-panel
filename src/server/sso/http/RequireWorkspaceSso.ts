/**
 * App\Sso\Http\RequireWorkspaceSso (app/Sso/Http/RequireWorkspaceSso.php): a workspace that
 * requires SSO shows `auth/SsoRequired` to sessions that didn't sign in through one of its
 * connections (or, when nobody's email domain has a connection, another way the workspace
 * accepts). The switch route itself and View as get through.
 */
import { Impersonation } from '@/server/http/impersonation';
import { inertia } from '@/server/http/inertia';
import { json } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Middleware } from '@/server/http/types';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { SsoSession } from '../SsoSession';
import { WorkspaceSso } from '../WorkspaceSso';

export const SWITCH_ROUTE = 'workspace.sso-sign-in';

export const RequireWorkspaceSso: Middleware & { phpClass?: string; SWITCH_ROUTE?: string } = async (req, next) => {
    const workspace = req.routeParameter<unknown>('workspace', null);
    const user = req.user<User>();

    if (!(workspace instanceof Workspace) || user === null || !workspace.require_sso || req.routeIs(SWITCH_ROUTE) || Impersonation.active(req)) {
        return next(req);
    }

    const via: unknown = req.hasSession() ? req.session().get(GoogleTeamAccess.VIA) : null;
    if (await WorkspaceSso.satisfies(workspace, user, typeof via === 'string' ? via : null, SsoSession.connectionId(req))) {
        return next(req);
    }

    if (req.expectsJson() && !req.header('x-inertia')) {
        return json({ message: `${workspace.name} asks you to sign in with SSO.`, code: 'sso_required' }, 403);
    }

    const connection = (await WorkspaceSso.connectionForEmail(workspace, user.email)) ?? (await WorkspaceSso.usableConnections(workspace))[0] ?? null;
    return inertia('auth/SsoRequired', {
        workspace: workspace.name,
        provider: connection?.name ?? null,
        email: user.email,
        switchUrl: route(SWITCH_ROUTE, { workspace: workspace.slug }),
    }).toResponse(req);
};

RequireWorkspaceSso.phpClass = 'App\Sso\Http\RequireWorkspaceSso';
RequireWorkspaceSso.SWITCH_ROUTE = SWITCH_ROUTE;
