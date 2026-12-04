/**
 * Laravel\Fortify\Http\Controllers\TwoFactorAuthenticatedSessionController.
 *
 * create: the code prompt (Fortify::twoFactorChallengeView: auth/TwoFactorChallenge,
 *         no props), or back to sign-in when nobody is mid-challenge.
 * store:  a recovery code (swapped for a new one) or a code from the app, then the
 *         sign-in (`login.remember`) and LoginResponse (TwoFactorLoginResponse is
 *         bound to it). A wrong code fires TwoFactorAuthenticationFailed.
 */
import { Auth } from '@/server/auth';
import { Event } from '@/server/events';
import { TwoFactorAuthenticationFailed, ValidTwoFactorAuthenticationCodeProvided } from '@/server/events/framework';
import { loginResponse } from '@/server/fortify/responses';
import { TwoFactorLoginRequest } from '@/server/fortify/TwoFactorLoginRequest';
import { failedTwoFactorLoginResponse } from '@/server/fortify/twoFactorResponses';
import { inertia } from '@/server/http/inertia';
import { toRoute } from '@/server/http/redirect';
import { HttpResponseException } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';

export const create: Handler = async (req) => {
    const request = await TwoFactorLoginRequest.resolve(req);
    if (!(await request.hasChallengedUser())) {
        throw new HttpResponseException(toRoute('login'));
    }

    return inertia('auth/TwoFactorChallenge');
};

export const store: Handler = async (req) => {
    const request = await TwoFactorLoginRequest.resolve(req);
    const user = await request.challengedUser();

    const code = await request.validRecoveryCode();
    if (code) {
        await user.replaceRecoveryCode(code);
    } else if (!(await request.hasValidCode())) {
        await Event.dispatch(new TwoFactorAuthenticationFailed(user));

        return failedTwoFactorLoginResponse(req);
    }

    await Event.dispatch(new ValidTwoFactorAuthenticationCodeProvided(user));

    await Auth.guard().login(user, request.remember());

    await req.session().regenerate();

    return loginResponse(req);
};
