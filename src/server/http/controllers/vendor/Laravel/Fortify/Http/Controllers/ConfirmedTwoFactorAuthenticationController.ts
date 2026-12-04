/** Laravel\Fortify\Http\Controllers\ConfirmedTwoFactorAuthenticationController: two-factor.confirm. */
import { ConfirmTwoFactorAuthentication } from '@/server/fortify/actions/ConfirmTwoFactorAuthentication';
import { statusResponse, TWO_FACTOR_AUTHENTICATION_CONFIRMED } from '@/server/fortify/twoFactorResponses';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';

export const store: Handler = async (req) => {
    await ConfirmTwoFactorAuthentication(req.user<User>() as User, req.input('code'));

    return statusResponse(req, TWO_FACTOR_AUTHENTICATION_CONFIRMED);
};
