/**
 * App\Scim\Http\AuthenticateScimToken (app/Scim/Http/AuthenticateScimToken.php): a SCIM
 * request needs an active SCIM token for the workspace in its URL, as a bearer token. Wrong
 * tokens are throttled per IP; each token may make Scim.RATE_LIMIT requests a minute. Puts the
 * workspace and token on the request (`scim.workspace`, `scim.token`) and records what follows
 * as done via SCIM by the token.
 */
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { Middleware } from '@/server/http/types';
import { WorkspaceScimToken } from '../Models/WorkspaceScimToken';
import { Scim } from '../Scim';
import { ScimCeiling } from '../ScimCeiling';

export const FAILURES_PER_MINUTE = 30;

export const authenticateScimToken: Middleware = async (req, next) => {
    const failures = 'scim-fail:' + req.ip();
    if (await RateLimiter.tooManyAttempts(failures, FAILURES_PER_MINUTE)) {
        return Scim.error(429, 'Too many requests with a wrong token. Try again in a minute.', null, { 'Retry-After': String(await RateLimiter.availableIn(failures)) });
    }

    const secret = req.bearerToken();
    const token = secret === null || secret === '' ? null : await WorkspaceScimToken.findActive(secret);
    if (token === null || String(token.workspace_id) !== String(req.route?.parameters.tenant ?? '')) {
        await RateLimiter.hit(failures, 60);

        return Scim.error(
            401,
            secret === null ? 'Send the workspace’s SCIM token as a bearer token: Authorization: Bearer scim_…' : 'That SCIM token is invalid, has been revoked, or is for another workspace.',
            null,
            { 'WWW-Authenticate': 'Bearer realm="ServerOS SCIM"' },
        );
    }

    const workspace = (await token.related<Workspace>('workspace'))!;
    if (!workspace.hasScim()) {
        return Scim.error(403, `Provisioning with SCIM needs a plan, and ${workspace.name} doesn’t have one now. Nothing was changed.`);
    }

    const key = 'scim:' + token.id;
    if (await RateLimiter.tooManyAttempts(key, Scim.RATE_LIMIT)) {
        const retry = await RateLimiter.availableIn(key);

        return Scim.error(429, `This token may make ${Scim.RATE_LIMIT} requests a minute. Try again in ${retry} seconds.`, null, { 'Retry-After': String(retry) });
    }
    await RateLimiter.hit(key, 60);

    if (token.last_used_at == null || token.last_used_at.lt(now().subMinute())) {
        await token.forceFill({ last_used_at: now(), last_used_ip: req.ip() }).saveQuietly();
    }

    req.attributes.set('scim.workspace', workspace);
    req.attributes.set('scim.token', token);

    return ScimCeiling.within(token, () => AuditContext.within({ via: 'scim', client: token.name }, () => next(req)));
};
