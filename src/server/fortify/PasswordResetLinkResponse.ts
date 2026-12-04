/**
 * App\Http\Responses\PasswordResetLinkResponse (bound in FortifyServiceProvider::register
 * for both the successful and the failed reset-link request): the same message whether
 * or not the email has an account (or was asked for a minute ago), so the form can't be
 * used to find accounts. Other statuses are shown as an error on `email`.
 */
import { back } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { JsonResponse, type HttpResponse } from '@/server/http/responses';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { INVALID_USER, RESET_LINK_SENT, RESET_THROTTLED } from '@/server/auth/passwords';

export function passwordResetLinkResponse(req: Request, status: string): HttpResponse {
    if (![RESET_LINK_SENT, INVALID_USER, RESET_THROTTLED].includes(status)) {
        if (req.wantsJson()) {
            throw ValidationException.withMessages({ email: [__(status)] });
        }

        return back().withInput(req.only('email')).withErrors({ email: __(status) });
    }

    const message = __('If that email has an account, we’ve sent it a link to reset the password.');

    return req.wantsJson() ? new JsonResponse({ message }, 200) : back().with('status', message);
}
