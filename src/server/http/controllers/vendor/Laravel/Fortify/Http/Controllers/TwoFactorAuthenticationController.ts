/**
 * Laravel\Fortify\Http\Controllers\TwoFactorAuthenticationController.
 *
 * store:   two-factor.enable (POST user/two-factor-authentication), `force` makes a new secret.
 * destroy: two-factor.disable (DELETE), through the app's DisableTwoFactorAuthentication,
 *          which asks for a code once two-factor is confirmed.
 */
import { DisableTwoFactorAuthentication } from '@/server/actions/Fortify/DisableTwoFactorAuthentication';
import { EnableTwoFactorAuthentication } from '@/server/fortify/actions/EnableTwoFactorAuthentication';
import { Fortify } from '@/server/fortify/Fortify';
import { statusResponse, TWO_FACTOR_AUTHENTICATION_DISABLED, TWO_FACTOR_AUTHENTICATION_ENABLED } from '@/server/fortify/twoFactorResponses';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';

export const store: Handler = async (req) => {
    const user = req.user<User>() as User;

    await EnableTwoFactorAuthentication(user, req.boolean('force', false));

    if (Fortify.confirmsTwoFactorAuthentication() && user.two_factor_secret != null && user.two_factor_confirmed_at == null) {
        req.session().remove('two_factor_confirming_at');
    }

    return statusResponse(req, TWO_FACTOR_AUTHENTICATION_ENABLED);
};

export const destroy: Handler = async (req) => {
    await DisableTwoFactorAuthentication(req.user<User>() as User);

    return statusResponse(req, TWO_FACTOR_AUTHENTICATION_DISABLED);
};
