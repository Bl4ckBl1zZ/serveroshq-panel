/**
 * App\Http\Controllers\Settings\SecurityController: the Security page
 * (security.edit, behind RequirePasswordIfSet) and setting or changing the
 * password (user-password.update).
 */
import { ensureStateIsValid } from '@/server/fortify/TwoFactorAuthenticationRequest';
import { Features } from '@/server/fortify/Fortify';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Password } from '@/server/laravel/validation';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { Passkey } from '@/server/models/Passkey';
import { SocialAccount } from '@/server/models/SocialAccount';
import type { User } from '@/server/models/User';
import { passkeyAuthenticator } from '@/server/passkeys/authenticator';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { Impersonation } from '../../impersonation';
import { Inertia, inertia, type Props } from '../../inertia';
import { back } from '../../redirect';
import type { Request } from '../../Request';
import { PasswordUpdateRequest } from '../../requests/Settings/PasswordUpdateRequest';
import type { Handler } from '../../types';
import { devices, signOutOthers } from './SessionController';

export const audit = { update: Audited };

/** edit(TwoFactorAuthenticationRequest): that request has no rules, so it is the plain request here. */
export const edit: Handler = async (req) => {
    return inertia('settings/Security', await props(req));
};

/** SecurityController::props(): also used by the workspace security settings page. */
export async function props(req: Request): Promise<Props> {
    const user = req.user<User>()!;
    const result: Props = {
        canManageTwoFactor: Features.canManageTwoFactorAuthentication(),
        canManagePasskeys: Features.canManagePasskeys(),
        passkeys: Features.canManagePasskeys()
            ? ((await user.passkeys().select('id', 'name', 'credential', 'created_at', 'last_used_at').latest().get()) as Passkey[]).map((passkey) => ({
                  id: passkey.id,
                  name: passkey.name,
                  authenticator: passkeyAuthenticator(passkey),
                  created_at_diff: passkey.created_at!.diffForHumans(),
                  last_used_at_diff: passkey.last_used_at?.diffForHumans() ?? null,
              }))
            : [],
        passwordRules: (Password.defaults() as Password).toPasswordRulesString(),
        hasPassword: user.password_set_at != null,
        connectedAccounts: await connectedAccounts(user),
        devices: Impersonation.active(req) ? null : await devices(req),
        securityEvents: await AccountEvent.forPerson(user),
    };

    if (Features.canManageTwoFactorAuthentication()) {
        await ensureStateIsValid(req);

        result.twoFactorEnabled = user.hasEnabledTwoFactorAuthentication();
        result.requiresConfirmation = Features.optionEnabled(Features.twoFactorAuthentication(), 'confirm');
    }

    return result;
}

async function connectedAccounts(user: User): Promise<{ provider: string; label: string; connected: boolean; email: string | null; connectedAt: string | null; canDisconnect: boolean }[]> {
    // keyBy('provider'): the last account per provider wins.
    const accounts = new Map<string, SocialAccount>();
    for (const account of (await user.socialAccounts().get()) as SocialAccount[]) accounts.set(account.provider, account);
    const waysIn = accounts.size + (user.password_set_at != null ? 1 : 0);

    return [...new Set([...SocialAccount.enabled(), ...accounts.keys()])].map((provider) => ({
        provider,
        label: provider === 'github' ? 'GitHub' : 'Google',
        connected: accounts.has(provider),
        email: accounts.get(provider)?.email ?? null,
        connectedAt: accounts.get(provider)?.created_at?.toIso8601String() ?? null,
        canDisconnect: accounts.has(provider) && waysIn > 1,
    }));
}

export const update: Handler = async (req) => {
    await PasswordUpdateRequest.resolve(req);
    const user = req.user<User>()!;
    const first = user.password_set_at == null;
    await user
        .forceFill({
            password: req.input('password'),
            password_set_at: now(),
        })
        .save();
    await AccountEvent.record(user, first ? 'password.set' : 'password.changed');
    if (!first) {
        await signOutOthers(req, user);
    }

    Inertia.flash('toast', { type: 'success', message: first ? 'Password set. You can sign in with it now.' : __('Password updated.') });

    return back();
};
