/**
 * App\Sso\Http\EndSsoSessionsEndedElsewhere (app/Sso/Http/EndSsoSessionsEndedElsewhere.php):
 * an identity provider's logout (SAML SLO or OIDC back-channel) marks the tracked SSO session
 * ended; the next request from that browser signs it out here.
 */
import { Auth } from '@/server/auth';
import { config } from '@/server/laravel/config';
import { redirect } from '@/server/http/redirect';
import { json, response } from '@/server/http/responses';
import type { Middleware } from '@/server/http/types';
import { SsoSession } from '../SsoSession';
import { SsoSessionTracker } from '../SsoSessionTracker';

export const EndSsoSessionsEndedElsewhere: Middleware & { phpClass?: string } = async (req, next) => {
    const tracked: unknown = req.hasSession() ? req.session().get(SsoSession.TRACKED) : null;
    if (typeof tracked !== 'number' || !Number.isInteger(tracked) || !(await SsoSessionTracker.ended(tracked))) {
        return next(req);
    }

    await Auth.guard('web').logoutCurrentDevice();
    await req.session().invalidate();
    req.session().regenerateToken();

    const login = String(config('app.url') ?? '').replace(/\/+$/, '') + '/login';
    if (req.expectsJson() && !req.header('x-inertia')) {
        return json({ message: 'You were signed out by your identity provider.' }, 401);
    }

    return req.header('x-inertia') ? response('', 409, { 'X-Inertia-Location': login }) : redirect().away(login);
};

EndSsoSessionsEndedElsewhere.phpClass = 'App\Sso\Http\EndSsoSessionsEndedElsewhere';
