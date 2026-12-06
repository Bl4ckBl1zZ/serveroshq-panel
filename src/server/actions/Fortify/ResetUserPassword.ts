/**
 * App\Actions\Fortify\ResetUserPassword (app/Actions/Fortify/ResetUserPassword.php):
 * Fortify's ResetsUserPasswords. Sets the new password and signs the account out
 * everywhere. For an unconfirmed address it also drops every way in set up before
 * (WaysIn), since whoever signed up with it may not own it.
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { validate } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { WaysIn } from '@/server/support/Auth/WaysIn';
import { passwordRules } from '@/server/concerns/PasswordValidationRules';

export class ResetUserPassword {
    static phpClass = 'App\\Actions\\Fortify\\ResetUserPassword';

    async reset(user: User, input: Record<string, unknown>): Promise<void> {
        await validate(input, {
            password: passwordRules(),
        });

        // Whoever put the account on an address it never confirmed may not own it,
        // so the reset link (which does reach the owner) also drops every way in
        // set up before: passkeys, two-factor, connected accounts, SSO links and keys.
        const unconfirmed = !user.hasVerifiedEmail();

        await transaction(async () => {
            if (unconfirmed) {
                await WaysIn.clear(user, 'password_reset');
            }

            user.forceFill({
                password: input.password,
                password_set_at: now(),
            });
            await user.save();
        });

        await user.signOutEverywhere();
    }
}

/** app(ResetsUserPasswords::class). */
export function resetUserPassword(): ResetUserPassword {
    return new ResetUserPassword();
}
