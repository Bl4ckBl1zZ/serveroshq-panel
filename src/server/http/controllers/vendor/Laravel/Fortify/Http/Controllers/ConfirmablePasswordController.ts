/**
 * Laravel\Fortify\Http\Controllers\ConfirmablePasswordController.
 *
 * show:  the confirm-password page (Fortify::confirmPasswordView).
 * store: checks the password on the guard (Fortify's ConfirmPassword action; the app
 *        sets no confirmPasswordsUsing callback) and stamps auth.password_confirmed_at.
 */
import { Auth } from '@/server/auth';
import { Fortify } from '@/server/fortify/Fortify';
import { inertia } from '@/server/http/inertia';
import { back, redirect } from '@/server/http/redirect';
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';

export const show: Handler = async () => {
    return inertia('auth/ConfirmPassword');
};

export const store: Handler = async (req) => {
    const user = req.user<User>()!;
    const username = Fortify.username();
    const password = req.input<unknown>('password', null);

    const confirmed = await Auth.guard().validate({
        [username]: user.getAttribute(username),
        password,
    });

    if (confirmed) {
        req.session().put('auth.password_confirmed_at', now().getTimestamp());
    }

    if (confirmed) {
        // PasswordConfirmedResponse
        return req.wantsJson() ? new JsonResponse('', 201) : redirect().intended(Fortify.redirects('password-confirmation'));
    }

    // FailedPasswordConfirmationResponse
    const message = __('The provided password was incorrect.');
    if (req.wantsJson()) {
        throw ValidationException.withMessages({ password: [message] });
    }

    return back().withErrors({ password: message });
};
