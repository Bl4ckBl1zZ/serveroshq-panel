/**
 * App\Http\Controllers\Mcp\McpController: a workspace's MCP endpoint
 * (`{workspace}/mcp` on the dashboard host, and the legacy `mcp` on `{workspace}.APP_DOMAIN`).
 * Stateless: POST only, an OAuth access token or an MCP key as the Bearer token.
 */
import { Auth } from '@/server/auth';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { McpContext } from '@/server/mcp/McpContext';
import { McpServer, mcpServer } from '@/server/mcp/McpServer';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Request } from '@/server/http/Request';
import { json, response, type HttpResponse, type JsonResponse } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Handler } from '@/server/http/types';

/** addslashes() */
const addslashes = (s: string): string => s.replace(/([\\'"])/g, '\\$1').replace(/\0/g, '\\0');

async function token(req: Request): Promise<McpToken | null> {
    const secret = req.bearerToken();
    if (typeof secret !== 'string' || secret === '' || secret.length > 200) return null;
    const found = await McpToken.findActive(secret);
    if (found !== null) await found.loadMissing('user', 'client');
    return found;
}

function unauthorized(req: Request, workspace: Workspace, problem: string | null): JsonResponse {
    const metadata = route(req.routeIs('mcp.legacy') ? 'mcp.legacy.resource-metadata' : 'mcp.resource-metadata', { workspace: workspace.slug });
    const header = `Bearer resource_metadata="${metadata}"` + (problem === null ? '' : `, error="invalid_token", error_description="${addslashes(problem)}"`);

    return json(
        McpServer.error(
            null,
            -32001,
            problem ?? 'Sign in: this MCP server needs an access token. Connect through OAuth, or send an API key from Settings › AI and MCP as a Bearer token.',
        ),
        401,
    ).header('WWW-Authenticate', header);
}

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const found = await token(req);
    if (found === null) {
        return unauthorized(req, workspace, req.bearerToken() === null ? null : 'The access token is invalid, expired or revoked.');
    }
    if (found.audience !== McpToken.WORKSPACE || found.workspace_id !== workspace.id) {
        return unauthorized(req, workspace, 'This token is for a different workspace.');
    }

    const user = (await found.related<User>('user'))!;
    let refusal: string | null = null;
    if (user.suspended_at != null) refusal = 'This account is suspended.';
    else if ((await workspace.roleOf(user)) === null) refusal = `You’re no longer a member of ${workspace.name}.`;
    else if (!(await workspace.satisfiesTwoFactor(user))) {
        refusal = `${workspace.name} requires two-factor sign-in. Set up an authenticator app or a passkey in ServerOS first.`;
    } else refusal = await workspace.signInRefusal(user);
    if (refusal !== null) return json(McpServer.error(null, -32001, refusal), 403);

    const key = `mcp:${found.id}`;
    if (await RateLimiter.tooManyAttempts(key, Math.trunc(Number(config('mcp.rate_limit') ?? 120)))) {
        return json(McpServer.error(null, -32002, 'Too many requests. Slow down and try again in a minute.'), 429).header('Retry-After', String(await RateLimiter.availableIn(key)));
    }
    await RateLimiter.hit(key, 60);

    const version = req.header('Mcp-Protocol-Version');
    if (typeof version === 'string' && version !== '' && !McpServer.VERSIONS.includes(version)) {
        return json(McpServer.error(null, -32600, `Unsupported MCP protocol version ${version}.`), 400);
    }

    let payload: unknown;
    try {
        payload = JSON.parse(req.getContent());
    } catch {
        payload = null;
    }
    if (typeof payload !== 'object' || payload === null) {
        return json(McpServer.error(null, -32700, 'Parse error: send a JSON-RPC message.'), 400);
    }

    if (found.last_used_at == null || found.last_used_at.lt(now().subMinute())) {
        await found.forceFill({ last_used_at: now(), last_used_ip: req.ip() }).saveQuietly();
    }

    Auth.setUser(user);
    const answer = await (await mcpServer()).handle(payload, new McpContext(workspace, user, found));

    return answer === null ? response('', 202) : json(answer);
};

export const legacy: Handler = (req, params) => __invoke(req, params);

export const stream: Handler = (): HttpResponse => json(McpServer.error(null, -32600, 'This server answers POST requests only.'), 405).header('Allow', 'POST');

export const close: Handler = (req, params) => stream(req, params);
