/**
 * App\Support\Auth\WaysIn (app/Support/Auth/WaysIn.php): whoever set an account up on an
 * address it never confirmed may not own that address. When its real owner turns up (a
 * password reset link, their company's single sign-on or directory), everything that lets
 * anyone else in goes: passkeys, two-factor, connected accounts, SSO links, keys and app
 * connections, and every session.
 *
 *   await WaysIn.clear(user, 'password_reset');
 *   await WaysIn.clear(user, 'scim', { password: true });   // the password goes too
 */
import { transaction } from '@/server/db';
import { Str } from '@/server/laravel/str';
import { AccountEvent } from '@/server/models/AccountEvent';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { TrackedSsoSession } from '@/server/sso/models/TrackedSsoSession';

export class WaysIn {
    static phpClass = 'App\\Support\\Auth\\WaysIn';

    static async clear(user: User, why: string, options: { password?: boolean } = {}): Promise<void> {
        const password = options.password ?? false;
        await transaction(async () => {
            await user.passkeys().delete();
            await user.socialAccounts().delete();
            await SsoIdentity.query().where('user_id', user.id).delete();
            await TrackedSsoSession.query().where('user_id', user.id).delete();
            for (const token of (await McpToken.query().scope('active').where('user_id', user.id).get()) as McpToken[]) await token.revoke();
            await McpOAuthCode.query().where('user_id', user.id).delete();

            await user
                .forceFill({
                    two_factor_secret: null,
                    two_factor_recovery_codes: null,
                    two_factor_confirmed_at: null,
                    ...(password ? { password: Str.password(64), password_set_at: null } : {}),
                })
                .save();
        });

        await user.signOutEverywhere();
        await AccountEvent.record(user, 'sign_in_methods.cleared', { reason: why });
    }
}
