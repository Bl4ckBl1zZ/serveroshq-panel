/**
 * App\Http\Middleware\AccountGuard (suspended accounts, View as limits),
 * App\Http\Middleware\StaffTwoFactor and App\Http\Middleware\RequirePasswordIfSet.
 */
import { Auth } from '@/server/auth';
import type { User } from '@/server/models/User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { SessionCutoff } from '@/server/support/Auth/SessionCutoff';
import { config } from '@/server/laravel/config';
import { offLimitsMessage } from '../../extensionHooks';
import { Impersonation } from '../../impersonation';
import { Inertia } from '../../inertia';
import { back, redirect } from '../../redirect';
import { HttpException, json } from '../../responses';
import { route } from '../../router';
import { requirePassword, shouldConfirmPassword } from '../framework/auth';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

type U = { getAttribute(k: string): unknown } | null;

const attr = (user: U, key: string): unknown => (user ? user.getAttribute(key) : null);

const NOT_WHILE_VIEWING_AS = [
    'mcp-terms.accept', 'profile.update', 'profile.destroy', 'user-password.update', 'security.edit',
    'password.confirm', 'password.confirm.store', 'passkey.confirm', 'passkey.store', 'passkey.registration-options',
    'passkey.destroy', 'two-factor.enable', 'two-factor.confirm', 'two-factor.disable', 'two-factor.qr-code',
    'two-factor.secret-key', 'two-factor.recovery-codes', 'two-factor.regenerate-recovery-codes', 'social.connect',
    'social.disconnect', 'oauth.callback', 'sessions.destroy', 'sessions.destroy-others', 'workspace.domains.go',
];
const KEYS = ['workspace.settings.mcp.keys.store', 'workspace.settings.api.keys.store', 'workspace.settings.scim.tokens.store', 'mcp.oauth.approve'];
const CONNECTIONS = ['workspace.github.connect', 'github.setup', 'workspace.github.destroy'];
const WORKFLOWS = ['workspace.workflows.store', 'workspace.workflows.update'];

async function signOut(req: Request, message: string, status = 403) {
    // A session cut off after a sign-out everywhere leaves the account's newer sessions and remember cookies alone.
    if (status === 401) await Auth.guard('web').logoutCurrentDevice();
    else await Auth.guard('web').logout();
    await req.session().invalidate();
    req.session().regenerateToken();
    return req.expectsJson()
        ? json({ message }, status)
        : redirect()
              .to(String(config('app.url') ?? '').replace(/\/+$/, '') + '/login')
              .with('status', message);
}

export const accountGuard: Middleware = async (req, next) => {
    const user = req.user<U>();
    const viewingAs = Impersonation.active(req);
    if (user && attr(user, 'suspended_at') !== null && attr(user, 'suspended_at') !== undefined && !viewingAs) {
        return signOut(req, `This account has been suspended. If you think that’s a mistake, email ${String(config('mail.support.address') ?? '')}.`);
    }
    if (user && !viewingAs && SessionCutoff.ended(req, user as unknown as User)) {
        AuditContext.nothingChanged();

        return signOut(req, 'You were signed out everywhere. Sign in again.', 401);
    }
    if (viewingAs && (await Impersonation.impersonator(req)) === null) {
        await Impersonation.stop(req);
        return signOut(req, 'Your View as session ended because your admin access was removed.');
    }
    const name = req.routeName();
    const offLimits = offLimitsMessage(name);
    if (viewingAs && (offLimits !== null || (name !== null && [...NOT_WHILE_VIEWING_AS, ...KEYS, ...CONNECTIONS, ...WORKFLOWS].includes(name)))) {
        const message =
            offLimits ??
            (WORKFLOWS.includes(name!)
                ? 'You’re viewing as this person, so saving workflows is off limits. They’d go on running as them.'
                : KEYS.includes(name!)
                  ? 'You’re viewing as this person, so keys and apps that act as them are off limits.'
                  : CONNECTIONS.includes(name!)
                    ? 'You’re viewing as this person, so their GitHub connection is off limits.'
                    : name === 'workspace.domains.go'
                      ? 'You’re viewing as this person, so their own domain is off limits: it would sign you in there as them, outside View as.'
                      : 'You’re viewing as this person, so their sign-in settings are off limits.');
        if (req.header('x-inertia') && !req.isMethod('GET')) {
            Inertia.flash('toast', { type: 'error', message });
            return back();
        }
        throw new HttpException(403, message);
    }
    return next(req);
};

export const STAFF_TWO_FACTOR_MESSAGE = 'The admin pages need two-factor on your account. Set up an authenticator app, then come back.';

/** StaffTwoFactor::missing. */
export function staffTwoFactorMissing(user: U): boolean {
    return user !== null && Boolean(attr(user, 'is_admin')) && attr(user, 'email_verified_at') != null && attr(user, 'two_factor_confirmed_at') == null;
}

export const staffTwoFactor: Middleware = async (req, next) => {
    if (!staffTwoFactorMissing(req.user<U>())) return next(req);
    if (req.expectsJson() && !req.header('x-inertia')) return json({ message: STAFF_TWO_FACTOR_MESSAGE }, 403);
    Inertia.flash('toast', { type: 'error', message: STAFF_TWO_FACTOR_MESSAGE });
    return Inertia.location(route('security.edit'));
};

/** RequirePasswordIfSet: accounts without a password (social / passkey only) skip confirmation. */
export const requirePasswordIfSet: Middleware = async (req, next, redirectToRoute, timeout) => {
    const user = req.user<U>();
    if (user !== null && attr(user, 'password_set_at') == null) return next(req);
    if (shouldConfirmPassword(req, timeout ? Number(timeout) : null) && !req.expectsJson()) req.session().reflash();
    return requirePassword(req, next, redirectToRoute, timeout);
};
