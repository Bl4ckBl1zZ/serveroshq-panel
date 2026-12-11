/**
 * App\Http\Controllers\Api\V1\ApiController: the REST API. Every /api/v1 route runs an MCP
 * tool through ApiRunner (route()), any tool runs by name (tool()), and the OpenAPI document
 * describes them. AuthenticateApiKey puts the McpContext on the request (`api.context`).
 */
import { ApiRoutes } from '@/server/api/ApiRoutes';
import { ApiRunner, type ApiAnswer } from '@/server/api/ApiRunner';
import { OpenApi } from '@/server/api/OpenApi';
import type { McpContext } from '@/server/mcp/McpContext';
import { McpServer } from '@/server/mcp/McpServer';
import type { Tool } from '@/server/mcp/Tool';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import type { Request } from '@/server/http/Request';
import { json, JsonResponse } from '@/server/http/responses';
import { url } from '@/server/http/router';
import type { Handler } from '@/server/http/types';

/** rawurldecode(): %XX sequences only ('+' stays), malformed ones left as they are. */
function rawurldecode(value: string): string {
    return value.replace(/(%[0-9A-Fa-f]{2})+/g, (run) => {
        try {
            return decodeURIComponent(run);
        } catch {
            return Buffer.from(run.replace(/%/g, ''), 'hex').toString('latin1');
        }
    });
}

function context(req: Request): McpContext {
    return req.attributes.get('api.context') as McpContext;
}

function answer([status, body]: ApiAnswer): JsonResponse {
    return json(body, status);
}

/** The JSON object body, `{}` when empty, or the 400 answer. */
function body(req: Request): Record<string, unknown> | JsonResponse {
    const raw = req.getContent();
    if (raw.trim() === '') return {};
    let decoded: unknown;
    try {
        decoded = JSON.parse(raw);
    } catch {
        decoded = null;
    }
    if (typeof decoded !== 'object' || decoded === null || (Array.isArray(decoded) && decoded.length > 0)) {
        return answer(ApiRunner.error(400, 'invalid_json', 'Send a JSON object as the body, with Content-Type: application/json.'));
    }
    return Array.isArray(decoded) ? {} : (decoded as Record<string, unknown>);
}

/** The first secret, like secret_key or a password, sent in the query string instead of the body. */
function secretInQuery(tool: Tool, req: Request): string | null {
    const properties = (tool.inputSchema().properties ?? {}) as Record<string, { type?: unknown } | undefined>;
    for (const key of Object.keys((req.query ?? {}) as Record<string, unknown>)) {
        // A PHP array key that looks like an integer is an int, not a string.
        if (/^(0|-?[1-9]\d*)$/.test(key)) continue;
        if (McpServer.isSecret(key) && properties[key]?.type !== 'boolean') return key;
    }

    return null;
}

/** The /api/v1 closures (`defaults.tool`): the route's tool, with query, body and path as arguments. */
export async function route(req: Request): Promise<JsonResponse> {
    const name = String(req.route?.def.defaults.tool ?? '');
    const registry = toolRegistry();
    const tool = await registry.find(name);
    // In PHP every routed tool exists (ApiTest checks it); here a missing one is a group not ported yet.
    if (tool === null) throw new NotPortedError(`MCP tool ${name} (its group isn't ported yet)`);

    const parsed = body(req);
    if (parsed instanceof JsonResponse) return parsed;
    const secret = secretInQuery(tool, req);
    if (secret !== null) {
        return answer(ApiRunner.error(400, 'secret_in_query', `Send ${secret} in the JSON body, not the query string: query strings end up in access logs.`));
    }
    const path = Object.fromEntries(
        Object.entries(req.route?.parameters ?? {})
            .filter(([key]) => key !== 'tool')
            .map(([key, value]) => [key, typeof value === 'string' ? rawurldecode(value) : value]),
    );
    const args = ApiRunner.coerce(tool, { ...(req.query as Record<string, unknown>), ...parsed, ...path });

    return answer(await new ApiRunner(registry).run(context(req), tool, args));
}

export const tools: Handler = async (req) => {
    const ctx = context(req);
    const registry = toolRegistry();
    const routes = new Map<string, string[]>();
    for (const r of ApiRoutes.all()) routes.set(r.tool, [...(routes.get(r.tool) ?? []), `${r.method} /v1/${r.path}`]);

    const data: Record<string, unknown>[] = [];
    for (const tool of (await registry.all()).values()) {
        data.push({
            name: tool.name(),
            title: tool.title(),
            description: tool.description(),
            scope: tool.scope(),
            destructive: tool.destructive(),
            allowed: (await registry.denial(tool, ctx)) === null,
            routes: routes.get(tool.name()) ?? [],
            inputSchema: tool.inputSchema(),
        });
    }

    return json({ data });
};

export const tool: Handler = async (req) => {
    const name = String(req.routeParameter<string>('name') ?? '');
    const registry = toolRegistry();
    const found = await registry.find(name);
    if (found === null) return answer(ApiRunner.error(404, 'not_found', `There’s no tool called ${name}. GET /v1/tools lists them.`));
    const parsed = body(req);
    if (parsed instanceof JsonResponse) return parsed;

    return answer(await new ApiRunner(registry).run(context(req), found, parsed));
};

export const index: Handler = async (req) => {
    const ctx = context(req);

    return json({
        data: {
            workspace: { id: ctx.workspace.id, name: ctx.workspace.name, slug: ctx.workspace.slug },
            user: { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email },
            key: { name: ctx.token?.name ?? null, scopes: ctx.scopes() },
            docs: DocsUrl.page('guides', 'api'),
            openapi: url('/api/v1/openapi.json'),
        },
    });
};

export const openapi: Handler = async () => json(await OpenApi.document(toolRegistry()), 200, { 'Access-Control-Allow-Origin': '*' });
