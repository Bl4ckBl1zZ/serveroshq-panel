/**
 * Laravel\Fortify\Actions\ConfirmTwoFactorAuthentication: a valid code from the
 * authenticator app sets two_factor_confirmed_at, then TwoFactorAuthenticationConfirmed.
 * A missing secret or a wrong code throws in the `confirmTwoFactorAuthentication` bag.
 */
import { Event } from '@/server/events';
import { TwoFactorAuthenticationConfirmed } from '@/server/events/framework';
import { now } from '@/server/laravel/clock';
import { decrypt } from '@/server/laravel/encrypter';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { phpEmpty } from '../TwoFactorAuthenticatable';
import { twoFactorProvider } from '../TwoFactorAuthenticationProvider';

export async function ConfirmTwoFactorAuthentication(user: User, code: unknown): Promise<void> {
    if (phpEmpty(user.two_factor_secret) || phpEmpty(code) || !(await twoFactorProvider().verify(String(decrypt(user.two_factor_secret)), String(code)))) {
        throw ValidationException.withMessages({
            code: [__('The provided two factor authentication code was invalid.')],
        }).setErrorBag('confirmTwoFactorAuthentication');
    }

    await user.forceFill({ two_factor_confirmed_at: now() }).save();

    await Event.dispatch(new TwoFactorAuthenticationConfirmed(user));
}
