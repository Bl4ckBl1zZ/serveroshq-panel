/**
 * Laravel\Fortify\InteractsWithTwoFactorState::ensureStateIsValid(), the trait
 * App\Http\Requests\Settings\TwoFactorAuthenticationRequest uses (a request with no
 * rules). With `confirm` on, a setup that was started on one visit and not
 * confirmed by the next one is cleared, through the bound (app's)
 * DisableTwoFactorAuthentication action:
 *
 *   await ensureStateIsValid(req);   // SecurityController::props, WorkspaceSettingsController::security
 *
 * time() is PHP's real clock, not the test clock (see TwoFactorAuthenticationProvider).
 */
import { DisableTwoFactorAuthentication } from '@/server/actions/Fortify/DisableTwoFactorAuthentication';
import type { Request } from '@/server/http/Request';
import type { User } from '@/server/models/User';
import { Fortify } from './Fortify';

export async function ensureStateIsValid(req: Request): Promise<void> {
    if (!Fortify.confirmsTwoFactorAuthentication()) return;

    const currentTime = Math.floor(Date.now() / 1000);
    const user = req.user<User>() as User;
    const session = req.session();

    if (!user.hasEnabledTwoFactorAuthentication()) {
        session.put('two_factor_empty_at', currentTime);
    }

    if (hasJustBegunConfirmingTwoFactorAuthentication(req)) {
        session.put('two_factor_confirming_at', currentTime);
    }

    if (neverFinishedConfirmingTwoFactorAuthentication(req, currentTime)) {
        await DisableTwoFactorAuthentication(user);

        session.put('two_factor_empty_at', currentTime);
        session.remove('two_factor_confirming_at');
    }
}

function hasJustBegunConfirmingTwoFactorAuthentication(req: Request): boolean {
    const user = req.user<User>() as User;
    return user.two_factor_secret != null && user.two_factor_confirmed_at == null && req.session().has('two_factor_empty_at') && req.session().get('two_factor_confirming_at', null) == null;
}

function neverFinishedConfirmingTwoFactorAuthentication(req: Request, currentTime: number): boolean {
    const user = req.user<User>() as User;
    // `!= $currentTime`: PHP's loose comparison.
    return !req.session().hasOldInput('code') && user.two_factor_confirmed_at == null && req.session().get<unknown>('two_factor_confirming_at', 0) != currentTime;
}
