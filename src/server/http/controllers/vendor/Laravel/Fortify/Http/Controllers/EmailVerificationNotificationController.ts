/**
 * Laravel\Fortify\Http\Controllers\EmailVerificationNotificationController: sends the
 * VerifyEmail mail again, unless the address is already confirmed.
 */
import { Fortify } from '@/server/fortify/Fortify';
import { back, redirect } from '@/server/http/redirect';
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';
import { notify } from '@/server/notifications';
import { VerifyEmail } from '@/server/notifications/auth';

/** Fortify::VERIFICATION_LINK_SENT. */
export const VERIFICATION_LINK_SENT = 'verification-link-sent';

export const store: Handler = async (req) => {
    const user = req.user<User>()!;

    if (user.hasVerifiedEmail()) {
        return req.wantsJson() ? new JsonResponse('', 204) : redirect().intended(Fortify.redirects('email-verification')); // RedirectAsIntended
    }

    // $user->sendEmailVerificationNotification()
    await notify(user, new VerifyEmail());

    // EmailVerificationNotificationSentResponse
    return req.wantsJson() ? new JsonResponse('', 202) : back().with('status', VERIFICATION_LINK_SENT);
};
