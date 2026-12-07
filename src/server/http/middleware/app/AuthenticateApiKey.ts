/**
 * App\Http\Middleware\AuthenticateApiKey: an /api/v1 request needs a workspace API key
 * (audience `api`) as its Bearer token. Puts the McpContext on the request (`api.context`)
 * and the RateLimit-* headers on the answer.
 */
import { Auth } from '@/server/auth';
import { ApiRunner } from '@/server/api/ApiRunner';
import { Limit } from '@/server/enums/Limit';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { McpContext } from '@/server/mcp/McpContext';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { json, type HttpResponse, type JsonResponse } from '../../responses';
import type { Middleware } from '../../types';

function fail(status: number, type: string, message: string): JsonResponse {
    return json(ApiRunner.error(status, type, message)[1], status);
}

function limits(response: HttpResponse, limit: number, remaining: number, reset: number): HttpResponse {
    response.headers.set('RateLimit-Limit', String(limit));
    response.headers.set('RateLimit-Remaining', String(Math.max(0, remaining)));
    response.headers.set('RateLimit-Reset', String(Math.max(0, reset)));
    return response;
}

export const authenticateApiKey: Middleware = async (req, next) => {
    const secret = req.bearerToken();
    const token =
        secret === null
            ? null
            : await McpToken.query().where('token_hash', McpToken.hash(secret)).where('audience', McpToken.API).scope('active').with('workspace', 'user').first();

    if (token === null || token.workspace_id === null || (token.expires_at != null && token.expires_at.isPast())) {
        return fail(
            401,
            'unauthenticated',
            secret === null ? 'Send an API key as a bearer token: Authorization: Bearer sos_… Make one in Settings › API.' : 'That API key is invalid or has been revoked.',
        ).header('WWW-Authenticate', 'Bearer');
    }

    const workspace = (await token.related<Workspace>('workspace'))!;
    const user = (await token.related<User>('user'))!;
    let refusal: string | null = null;
    if (user.suspended_at != null) refusal = 'This account is suspended.';
    else if ((await workspace.roleOf(user)) === null) refusal = `The key’s owner is no longer a member of ${workspace.name}.`;
    else if (!(await workspace.satisfiesTwoFactor(user))) refusal = `${workspace.name} requires two-factor sign-in, and the key’s owner hasn’t set it up.`;
    else refusal = await workspace.signInRefusal(user);
    if (refusal !== null) return fail(403, 'forbidden', refusal);

    if (!workspace.isActive()) {
        return fail(402, 'plan_required', `${workspace.name} has no plan, so its API is off. An owner can choose one in Billing.`);
    }

    const limit = workspace.limitOf(Limit.ApiRequestsPerMinute) ?? Number.MAX_SAFE_INTEGER;
    const key = `api:${token.id}`;
    if (await RateLimiter.tooManyAttempts(key, limit)) {
        const retry = await RateLimiter.availableIn(key);
        const response = limits(fail(429, 'rate_limited', `Too many requests: this key may make ${limit} a minute. Try again in ${retry} seconds.`), limit, 0, retry);
        response.headers.set('Retry-After', String(retry));
        return response;
    }
    await RateLimiter.hit(key, 60);

    if (token.last_used_at == null || token.last_used_at.lt(now().subMinute())) {
        await token.forceFill({ last_used_at: now(), last_used_ip: req.ip() }).saveQuietly();
    }

    Auth.setUser(user);
    req.attributes.set('api.context', new McpContext(workspace, user, token, 'api'));

    return limits(await next(req), limit, await RateLimiter.remaining(key, limit), await RateLimiter.availableIn(key));
};
