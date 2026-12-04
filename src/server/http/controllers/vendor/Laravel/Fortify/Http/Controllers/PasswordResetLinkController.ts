/**
 * Laravel\Fortify\Http\Controllers\PasswordResetLinkController.
 *
 * create: the forgot-password page (Fortify::requestPasswordResetLinkView).
 * store:  SendPasswordResetLinkRequest, then the broker sends the link; both outcomes
 *         answer with the app's PasswordResetLinkResponse.
 */
import { Password } from '@/server/auth/passwords';
import { Fortify } from '@/server/fortify/Fortify';
import { passwordResetLinkResponse } from '@/server/fortify/PasswordResetLinkResponse';
import { formRequest } from '@/server/http/FormRequest';
import { inertia } from '@/server/http/inertia';
import type { Handler } from '@/server/http/types';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';

/** Laravel\Fortify\Http\Requests\SendPasswordResetLinkRequest. */
const SendPasswordResetLinkRequest = formRequest({
    rules: () => ({ [Fortify.email()]: 'required|email' }),
});

export const create: Handler = async (req) => {
    return inertia('auth/ForgotPassword', {
        status: req.session().get('status', null),
    });
};

export const store: Handler = async (req) => {
    await SendPasswordResetLinkRequest.resolve(req);

    if (config('fortify.lowercase_usernames') && req.has(Fortify.email())) {
        req.merge({ [Fortify.email()]: Str.lower(String(req.input(Fortify.email()) ?? '')) });
    }

    const status = await Password.broker(config<string | null>('fortify.passwords', null)).sendResetLink(req.only(Fortify.email()));

    return passwordResetLinkResponse(req, status);
};
