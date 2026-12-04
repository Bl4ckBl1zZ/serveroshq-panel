/**
 * Laravel\Fortify\Http\Controllers\VerifyEmailController: the signed link from the
 * VerifyEmail mail. VerifyEmailRequest only lets the signed-in user verify their own
 * address (route id and sha1 of the email); the Verified event fires once.
 */
import { Event } from '@/server/events';
import { Verified } from '@/server/events/framework';
import { Fortify } from '@/server/fortify/Fortify';
import { formRequest } from '@/server/http/FormRequest';
import { redirect } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { JsonResponse, type HttpResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { hashEquals, sha1 } from '@/server/laravel/hmac';
import type { User } from '@/server/models/User';

/** Laravel\Fortify\Http\Requests\VerifyEmailRequest. */
const VerifyEmailRequest = formRequest({
    authorize: (req) => {
        const user = req.user<User>()!;
        if (!hashEquals(String(user.getKey()), String(req.routeParameter('id', '') ?? ''))) return false;
        if (!hashEquals(sha1(user.getEmailForVerification()), String(req.routeParameter('hash', '') ?? ''))) return false;
        return true;
    },
    rules: () => ({}),
});

/** Laravel\Fortify\Http\Responses\VerifyEmailResponse. */
function verifyEmailResponse(req: Request): HttpResponse {
    return req.wantsJson() ? new JsonResponse('', 204) : redirect().intended(Fortify.redirects('email-verification') + '?verified=1');
}

export const __invoke: Handler = async (req) => {
    await VerifyEmailRequest.resolve(req);
    const user = req.user<User>()!;

    if (user.hasVerifiedEmail()) return verifyEmailResponse(req);

    if (await user.markEmailAsVerified()) {
        await Event.dispatch(new Verified(user));
    }

    return verifyEmailResponse(req);
};
