/**
 * Laravel\Fortify\Http\Controllers\NewPasswordController.
 *
 * create: the choose-a-new-password page (Fortify::resetPasswordView).
 * store:  checks the token with the broker, then ResetUserPassword and
 *         CompletePasswordReset; PasswordResetResponse / FailedPasswordResetResponse.
 */
import { resetUserPassword } from '@/server/actions/Fortify/ResetUserPassword';
import { Password, PASSWORD_RESET } from '@/server/auth/passwords';
import { Event } from '@/server/events';
import { PasswordReset } from '@/server/events/framework';
import { Fortify } from '@/server/fortify/Fortify';
import { inertia } from '@/server/http/inertia';
import { back, redirect } from '@/server/http/redirect';
import { JsonResponse } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Handler } from '@/server/http/types';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Password as PasswordRule, ValidationException } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';

export const create: Handler = async (req) => {
    return inertia('auth/ResetPassword', {
        email: req.input('email', null),
        token: req.routeParameter('token', null),
        passwordRules: PasswordRule.default().toPasswordRulesString(),
    });
};

export const store: Handler = async (req) => {
    if (config('fortify.lowercase_usernames') && req.has(Fortify.email())) {
        req.merge({ [Fortify.email()]: Str.lower(String(req.input(Fortify.email()) ?? '')) });
    }

    await req.validate({
        token: 'required',
        [Fortify.email()]: 'required|email',
        password: 'required',
    });

    const status = await Password.broker(config<string | null>('fortify.passwords', null)).reset(req.only(Fortify.email(), 'password', 'password_confirmation', 'token'), async (user) => {
        await resetUserPassword().reset(user as unknown as User, req.all());

        // Laravel\Fortify\Actions\CompletePasswordReset
        user.forceFill({ remember_token: Str.random(60) });
        await user.save();
        await Event.dispatch(new PasswordReset(user));
    });

    if (status === PASSWORD_RESET) {
        // PasswordResetResponse
        return req.wantsJson()
            ? new JsonResponse({ message: __(status) }, 200)
            : redirect(Fortify.redirects('password-reset', config('fortify.views', true) ? route('login') : null)).with('status', __(status));
    }

    // FailedPasswordResetResponse
    if (req.wantsJson()) {
        throw ValidationException.withMessages({ email: [__(status)] });
    }

    return back().withInput(req.only('email')).withErrors({ email: __(status) });
};
