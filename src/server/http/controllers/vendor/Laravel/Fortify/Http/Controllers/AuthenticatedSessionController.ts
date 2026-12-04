/**
 * Laravel\Fortify\Http\Controllers\AuthenticatedSessionController, bound to the app's
 * App\Http\Controllers\Auth\AuthenticatedSessionController (FortifyServiceProvider::register),
 * which overrides destroy().
 *
 * create: the sign-in page (Fortify::loginView in FortifyServiceProvider::configureViews).
 * store:  LoginRequest, then the login pipeline (fortify/login.ts), then LoginResponse.
 */
import { Auth } from '@/server/auth';
import { Features } from '@/server/fortify/Fortify';
import { runLoginPipeline } from '@/server/fortify/login';
import { loginResponse, logoutResponse, SIGN_OUT_REDIRECT } from '@/server/fortify/responses';
import { inertia } from '@/server/http/inertia';
import type { Handler } from '@/server/http/types';
import { SocialAccount } from '@/server/models/SocialAccount';
import { extensions } from '@/server/support/Extensions/Extensions';
import { LastSignIn } from '@/server/support/LastSignIn';

export const create: Handler = async (req) => {
    return inertia('auth/Login', {
        canResetPassword: Features.enabled(Features.resetPasswords()),
        status: req.session().get('status', null),
        error: req.session().get('oauth_error', null),
        oauthProviders: SocialAccount.enabled(),
        googleClientId: SocialAccount.googleIdentityClientId(req.getHost()),
        lastUsed: LastSignIn.fromRequest(req),
        ...(await extensions().pagePropsFor('auth/Login', req)),
    });
};

export const store: Handler = async (req) => {
    // Laravel\Fortify\Http\Requests\LoginRequest
    await req.validate({ email: 'required|string', password: 'required|string', remember: 'sometimes' });
    return runLoginPipeline(req, async (r) => loginResponse(r));
};

/** App\Http\Controllers\Auth\AuthenticatedSessionController::destroy. */
export const destroy: Handler = async (req) => {
    for (const hooks of extensions().signInHooks()) {
        const url = await hooks.signingOut(req);
        if (url !== null) req.attributes.set(SIGN_OUT_REDIRECT, url);
    }
    await Auth.guard().logoutCurrentDevice();
    if (req.hasSession()) {
        await req.session().invalidate();
        req.session().regenerateToken();
    }
    return logoutResponse(req);
};
