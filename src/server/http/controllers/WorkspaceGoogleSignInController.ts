/**
 * App\Http\Controllers\WorkspaceGoogleSignInController (app/Http/Controllers/WorkspaceGoogleSignInController.php):
 * joining by a verified Google Workspace domain, and requiring Google sign-in.
 *
 *   updateJoin     PUT  {workspace}/settings/domain-join     #[Audited]
 *   updateRequire  PUT  {workspace}/settings/require-google  #[Audited]
 *   signInAgain    POST {workspace}/sign-in/google           #[Audited] (signs out, then off to Google)
 *
 * `props(req, workspace)` feeds the workspace security settings page.
 */
import { Auth } from '@/server/auth';
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { Edition } from '@/server/support/Edition';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import type { Request } from '../Request';
import { route } from '../router';
import type { Handler } from '../types';
import { GOOGLE_DOMAIN_HINT } from './Auth/SocialLoginController';

export const audit: ControllerAudit = { updateJoin: Audited, updateRequire: Audited, signInAgain: Audited };

/** A value the `boolean` rule accepted, read the way PHP's `if ($value)` does. */
function truthy(value: unknown): boolean {
    return value === true || value === 1 || value === '1';
}

async function verifiedDomains(workspace: Workspace): Promise<string[]> {
    return (await workspace.emailDomains().whereNotNull('verified_at').pluck('domain')) as string[];
}

export async function props(req: Request, workspace: Workspace): Promise<Record<string, unknown>> {
    const session = req.hasSession() ? req.session() : null;
    const via = session?.get(GoogleTeamAccess.VIA) ?? null;
    const hd = session?.get(GoogleTeamAccess.HD) ?? null;
    const verified = await verifiedDomains(workspace);
    const customRoles = workspace.hasCustomRoles() ? ((await workspace.customRoles().get()) as WorkspaceCustomRole[]) : [];

    return {
        available: workspace.hasGoogleTeamAccess(),
        verifiedDomains: verified,
        join: workspace.domain_join,
        joinRole: RoleChoice.value(workspace.domain_join_role, workspace.domain_join_custom_role_id),
        requireGoogle: workspace.require_google_sign_in,
        isOwner: workspace.owner_id === req.user<User>()!.id,
        signedInWithDomain: via === 'google' && typeof hd === 'string' && verified.includes(hd) ? hd : null,
        hasStaffRoles: workspace.hasStaffRoles(),
        hasCustomRoles: workspace.hasCustomRoles(),
        customRoles: customRoles.map((role) => ({ id: role.id, name: role.name })),
    };
}

export const updateJoin: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({
        mode: ['required', Rule.in(['off', 'auto', 'request'])],
        role: ['nullable', 'string'],
    });

    if (data.mode !== 'off' && !workspace.hasGoogleTeamAccess()) {
        throw ValidationException.withMessages({ mode: 'Joining with a verified domain needs a plan. Choose one first.' });
    }

    let choice: RoleChoice | string | null = await RoleChoice.parse(workspace, data.role ?? RoleChoice.value(workspace.domain_join_role, workspace.domain_join_custom_role_id));
    if (typeof choice === 'string') {
        if (data.mode !== 'off') {
            throw ValidationException.withMessages({ role: choice });
        }
        choice = null;
    }
    if (choice !== null && data.mode !== 'off' && !(await workspace.canGrant(user, choice.permissions(), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: 'You can’t give a role with more access than your own.' });
    }

    workspace.forceFill({ domain_join: data.mode });
    if (choice !== null) {
        workspace.forceFill({ domain_join_role: choice.role, domain_join_custom_role_id: choice.custom?.id ?? null });
    }

    if (!workspace.isDirty()) {
        AuditContext.nothingChanged();

        return back();
    }

    await workspace.save();
    const meta: Record<string, unknown> = { mode: workspace.domain_join };
    const role = workspace.domain_join === 'off' ? null : (choice?.label() ?? null);
    if (role) meta.role = role;
    await Activity.record(workspace, 'sign_in.domain_join', null, null, null, meta);
    Inertia.flash('toast', {
        type: 'success',
        message:
            workspace.domain_join === 'auto'
                ? 'People on your domains can join now.'
                : workspace.domain_join === 'request'
                  ? 'People on your domains can ask to join now.'
                  : 'Only people you invite can join now.',
    });

    return back();
};

export const updateRequire: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.authorize('manageSettings', workspace);
    const require = truthy((await req.validate({ require: ['required', 'boolean'] })).require);

    if (require) {
        if (!workspace.hasGoogleTeamAccess()) {
            throw ValidationException.withMessages({ require: 'Requiring Google sign-in needs a plan. Choose one first.' });
        }
        const verified = await verifiedDomains(workspace);
        if (verified.length === 0) {
            throw ValidationException.withMessages({ require: 'Verify a domain first.' });
        }
        if (workspace.require_sso) {
            throw ValidationException.withMessages({ require: 'Turn off Require SSO first. Members can only be held to one.' });
        }
        const hd = req.session().get(GoogleTeamAccess.HD);
        const signedIn = req.session().get(GoogleTeamAccess.VIA) === 'google' && typeof hd === 'string' && verified.includes(hd);
        if (workspace.owner_id !== user.id && !signedIn) {
            throw ValidationException.withMessages({ require: `Sign in with Google on ${verified.join(' or ')} first, so you can still get in.` });
        }
    }

    if (workspace.require_google_sign_in === require) {
        AuditContext.nothingChanged();

        return back();
    }

    await workspace.forceFill({ require_google_sign_in: require }).save();
    if (require) {
        const tokens = (await McpToken.query().scope('active').where('workspace_id', workspace.id).where('kind', 'oauth').where('user_id', '!=', workspace.owner_id).get()) as McpToken[];
        for (const token of tokens) await token.revoke();
    }
    await Activity.record(workspace, require ? 'sign_in.require_google_on' : 'sign_in.require_google_off');
    Inertia.flash('toast', { type: 'success', message: require ? 'Google sign-in is now required.' : 'Google sign-in is no longer required.' });

    return back();
};

export const signInAgain: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const verified = await verifiedDomains(workspace);

    await Auth.logout();
    await req.session().invalidate();
    req.session().regenerateToken();
    AuditContext.nothingChanged();

    req.session().put('url.intended', workspace.url());
    req.session().put(GOOGLE_DOMAIN_HINT, verified.length === 1 ? verified[0] : '*');

    return Inertia.location(String(config('app.url') ?? '').replace(/\/+$/, '') + route('oauth.redirect', { provider: 'google' }, false));
};
