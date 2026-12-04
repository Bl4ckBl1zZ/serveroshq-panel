/**
 * App\Actions\Fortify\ResetUserPassword (app/Actions/Fortify/ResetUserPassword.php):
 * Fortify's ResetsUserPasswords. Sets the new password and signs the account out
 * everywhere. For an unconfirmed address it also drops passkeys and two-factor,
 * since whoever signed up with it may not own it.
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { validate } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { passwordRules } from '@/server/concerns/PasswordValidationRules';

export class ResetUserPassword {
    static phpClass = 'App\\Actions\\Fortify\\ResetUserPassword';

    async reset(user: User, input: Record<string, unknown>): Promise<void> {
        await validate(input, {
            password: passwordRules(),
        });

        await transaction(async () => {
            // Whoever signed up with an unconfirmed address may not own it,
            // so the reset link (which does reach the owner) also drops any
            // passkeys and two-factor set up before the address was confirmed.
            if (!user.hasVerifiedEmail()) {
                await user.passkeys().delete();
                user.forceFill({
                    two_factor_secret: null,
                    two_factor_recovery_codes: null,
                    two_factor_confirmed_at: null,
                });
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
