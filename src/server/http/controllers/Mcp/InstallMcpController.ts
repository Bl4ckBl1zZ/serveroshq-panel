/**
 * App\Http\Controllers\Mcp\InstallMcpController: serveros.com/mcp, the install MCP (no account,
 * not on self-hosted panels).
 *
 *   __invoke  POST            mcp   install.mcp
 *   stream    GET|DELETE      mcp
 */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { InstallMcpServer } from '@/server/mcp/Install/InstallMcpServer';
import { McpServer } from '@/server/mcp/McpServer';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { abortIf, json, response, type HttpResponse } from '../../responses';
import type { Handler } from '../../types';

export const audit: ControllerAudit = { class: NotAudited('Writes install steps and checks public DNS and ports; changes nothing') };

export const __invoke: Handler = async (req) => {
    abortIf(Edition.selfHosted(), 404);

    const key = `mcp-install:${req.ip()}`;
    if (await RateLimiter.tooManyAttempts(key, 120)) {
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

    const answer = await new InstallMcpServer().handle(payload, String(req.ip()));

    return answer === null ? response('', 202) : json(answer);
};

export const stream: Handler = (): HttpResponse => {
    abortIf(Edition.selfHosted(), 404);

    return json(McpServer.error(null, -32600, 'This server answers POST requests only.'), 405).header('Allow', 'POST');
};
