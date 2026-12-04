/**
 * Laravel\Fortify\Http\Controllers\EmailVerificationPromptController: the "confirm your
 * email" page (Fortify::verifyEmailView), or on to the intended page when it already is.
 */
import { Fortify } from '@/server/fortify/Fortify';
import { inertia } from '@/server/http/inertia';
import { redirect } from '@/server/http/redirect';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';

export const __invoke: Handler = async (req) => {
    return req.user<User>()!.hasVerifiedEmail()
        ? redirect().intended(Fortify.redirects('email-verification')) // RedirectAsIntended
        : inertia('auth/VerifyEmail', {
              status: req.session().get('status', null),
          });
};
