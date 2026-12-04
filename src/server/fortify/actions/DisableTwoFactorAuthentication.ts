/**
 * Laravel\Fortify\Actions\DisableTwoFactorAuthentication: clears the 2FA columns
 * (two_factor_confirmed_at too when `confirm` is on or it was set), then
 * TwoFactorAuthenticationDisabled. The container binds this to the app's
 * App\Actions\Fortify\DisableTwoFactorAuthentication (actions/Fortify), which asks
 * for a code first; call that one, not this.
 */
import { Event } from '@/server/events';
import { TwoFactorAuthenticationDisabled } from '@/server/events/framework';
import type { User } from '@/server/models/User';
import { Fortify } from '../Fortify';

export async function DisableTwoFactorAuthentication(user: User): Promise<void> {
    if (user.two_factor_secret != null || user.two_factor_recovery_codes != null || user.two_factor_confirmed_at != null) {
        await user
            .forceFill({
                two_factor_secret: null,
                two_factor_recovery_codes: null,
                ...(Fortify.confirmsTwoFactorAuthentication() || user.two_factor_confirmed_at != null ? { two_factor_confirmed_at: null } : {}),
            })
            .save();

        await Event.dispatch(new TwoFactorAuthenticationDisabled(user));
    }
}
