/**
 * The workspace's own sign-in rules, on every workspace route:
 *
 * - RequireWorkspaceTwoFactor (app/Http/Middleware/RequireWorkspaceTwoFactor.php):
 *   a workspace that requires two-factor sign-in sends people without it to set it
 *   up, or to confirm with their passkey.
 * - RequireWorkspaceGoogleSignIn (app/Http/Middleware/RequireWorkspaceGoogleSignIn.php):
 *   a workspace that requires Google sign-in shows `auth/GoogleSignInRequired` to
 *   sessions that didn't sign in with Google on one of its domains.
 */
import { Workspace } from '@/server/models/Workspace';
import type { User } from '@/server/models/User';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { Impersonation } from '../../impersonation';
import { Inertia, inertia } from '../../inertia';
import { route, url } from '../../router';
import { json } from '../../responses';
import type { Middleware } from '../../types';

/** RequireWorkspaceTwoFactor::TOAST: the confirm page closes it once you've confirmed. */
export const WORKSPACE_TWO_FACTOR_TOAST = 'workspace-two-factor';

export const requireWorkspaceTwoFactor: Middleware = async (req, next) => {
    const workspace = req.routeParameter<unknown>('workspace', null);
    const user = req.user<User>();
    if (!(workspace instanceof Workspace) || user === null || req.routeIs('workspace.settings.security') || (await workspace.satisfiesTwoFactor(user, req))) {
        return next(req);
    }

    const passkeys = await user.passkeys().exists();
    const message = passkeys
        ? `${workspace.name} requires two-factor sign-in. Confirm it’s you with your passkey to carry on, or set up an authenticator app.`
        : `${workspace.name} requires two-factor sign-in. Set up an authenticator app or a passkey to continue.`;

    if (req.expectsJson() && !req.header('x-inertia')) return json({ message }, 403);

    Inertia.flash('toast', { type: 'error', message, id: WORKSPACE_TWO_FACTOR_TOAST });

    if (passkeys) {
        if (req.isMethod('GET')) req.session().put('url.intended', req.fullUrl());
        return Inertia.location(url('/user/confirm-password'));
    }
    return Inertia.location(route('workspace.settings.security', { workspace: workspace.slug }));
};

export const GOOGLE_SIGN_IN_SWITCH_ROUTE = 'workspace.google-sign-in';

export const requireWorkspaceGoogleSignIn: Middleware = async (req, next) => {
    const workspace = req.routeParameter<unknown>('workspace', null);
    const user = req.user<User>();
    if (!(workspace instanceof Workspace) || user === null || req.routeIs(GOOGLE_SIGN_IN_SWITCH_ROUTE) || Impersonation.active(req)) {
        return next(req);
    }

    const session = req.hasSession() ? req.session() : null;
    const via = session?.get(GoogleTeamAccess.VIA);
    const hd = session?.get(GoogleTeamAccess.HD);
    if (await workspace.satisfiesGoogleSignIn(user, typeof via === 'string' ? via : null, typeof hd === 'string' ? hd : null)) {
        return next(req);
    }

    let domains = (await workspace.emailDomains().whereNotNull('verified_at').pluck('domain')) as string[];
    if (domains.length === 0) domains = (await workspace.emailDomains().pluck('domain')) as string[];

    if (req.expectsJson() && !req.header('x-inertia')) {
        return json({ message: `${workspace.name} asks you to sign in with Google using your company account.`, code: 'google_sign_in_required' }, 403);
    }

    return inertia('auth/GoogleSignInRequired', {
        workspace: workspace.name,
        domains,
        email: user.email,
        switchUrl: route(GOOGLE_SIGN_IN_SWITCH_ROUTE, { workspace: workspace.slug }),
    }).toResponse(req);
};
