/**
 * Laravel\Fortify\Actions\EnableTwoFactorAuthentication: a new secret (secret-length
 * from fortify-options, 16 by default) and eight recovery codes, both written with
 * encrypt() (PHP-serialised, like Fortify::currentEncrypter()->encrypt), then
 * TwoFactorAuthenticationEnabled. Nothing happens when a secret exists, unless forced.
 */
import { Event } from '@/server/events';
import { TwoFactorAuthenticationEnabled } from '@/server/events/framework';
import { config } from '@/server/laravel/config';
import { encrypt } from '@/server/laravel/encrypter';
import type { User } from '@/server/models/User';
import { eightRecoveryCodes } from '../RecoveryCode';
import { twoFactorProvider } from '../TwoFactorAuthenticationProvider';

export async function EnableTwoFactorAuthentication(user: User, force = false): Promise<void> {
    if (!user.two_factor_secret || force === true) {
        const secretLength = Math.trunc(Number(config('fortify-options.two-factor-authentication.secret-length', 16)));

        await user
            .forceFill({
                two_factor_secret: encrypt(twoFactorProvider().generateSecretKey(secretLength)),
                two_factor_recovery_codes: encrypt(JSON.stringify(eightRecoveryCodes())),
            })
            .save();

        await Event.dispatch(new TwoFactorAuthenticationEnabled(user));
    }
}
