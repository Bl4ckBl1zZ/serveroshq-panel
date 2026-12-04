/**
 * Laravel\Fortify\Http\Controllers\RegisteredUserController.
 *
 * create: the sign-up page (Fortify::registerView in FortifyServiceProvider::configureViews).
 * store:  CreateNewUser, the Registered event, sign in, then the RegisterResponse
 *         (the app's LoginResponse, fortify/responses.ts).
 */
import { CreateNewUser } from '@/server/actions/Fortify/CreateNewUser';
import { Auth } from '@/server/auth';
import { Event } from '@/server/events';
import { Registered } from '@/server/events/framework';
import { Fortify } from '@/server/fortify/Fortify';
import { loginResponse } from '@/server/fortify/responses';
import { inertia } from '@/server/http/inertia';
import type { Handler } from '@/server/http/types';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Password } from '@/server/laravel/validation';
import { SocialAccount } from '@/server/models/SocialAccount';
import { SignUps } from '@/server/support/Auth/SignUps';
import { Turnstile } from '@/server/support/Auth/Turnstile';
import { Edition } from '@/server/support/Edition';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';

export const create: Handler = async (req) => {
    return inertia('auth/Register', {
        passwordRules: Password.default().toPasswordRulesString(),
        workspaceDomain: Dashboard.host(),
        oauthProviders: SocialAccount.enabled(),
        googleClientId: SocialAccount.googleIdentityClientId(req.getHost()),
        turnstileSiteKey: Turnstile.siteKey(),
        ...(Edition.selfHosted() ? { selfHosted: true } : {}),
        ...((await SignUps.open()) ? {} : { inviteOnly: true }),
    });
};

export const store: Handler = async (req) => {
    if (config('fortify.lowercase_usernames') && req.has(Fortify.username())) {
        req.merge({ [Fortify.username()]: Str.lower(String(req.input(Fortify.username()) ?? '')) });
    }

    const user = await new CreateNewUser().create(req.all());
    await Event.dispatch(new Registered(user));

    await Auth.guard().login(user, req.boolean('remember'));

    if (req.hasSession()) await req.session().regenerate();

    return loginResponse(req);
};
