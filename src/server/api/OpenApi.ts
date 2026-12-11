/**
 * App\Api\OpenApi (app/Api/OpenApi.php): the OpenAPI 3.1 document for /api/v1, built from
 * the routes and their tools' input schemas. Routes whose tool isn't registered are left out.
 */
import { config } from '@/server/laravel/config';
import { Scopes } from '@/server/mcp/Scopes';
import type { ToolRegistry } from '@/server/mcp/ToolRegistry';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { ApiRoutes } from './ApiRoutes';

type Json = Record<string, unknown>;

const dropNull = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

/** A property schema without its description (an empty one is a string). */
function loose(property: Json): Json {
    const { description: _description, ...rest } = property;
    return Object.keys(rest).length === 0 ? { type: 'string' } : rest;
}

function errorResponse(description: string): Json {
    return { description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
}

export const OpenApi = {
    async document(tools: ToolRegistry): Promise<Json> {
        const paths: Record<string, Record<string, Json>> = {};
        const seen = new Set<string>();
        for (const route of ApiRoutes.all()) {
            const tool = await tools.find(route.tool);
            if (tool === null || !(await tool.enabled())) continue;
            const schema = JSON.parse(JSON.stringify(tool.inputSchema())) as Json;
            const properties = (schema.properties ?? {}) as Record<string, Json>;
            const required = (schema.required ?? []) as string[];
            const inPath = ApiRoutes.parameters(route.path);
            const method = route.method.toLowerCase();

            let operationId = route.tool;
            if (seen.has(operationId)) operationId += '_' + route.path.replace(/\//g, '_').replace(/[{}]/g, '').replace(/-/g, '_');
            seen.add(operationId);

            const parameters: Json[] = inPath.map((name) => ({
                name,
                in: 'path',
                required: true,
                description: properties[name]?.description ?? null,
                schema: loose(properties[name] ?? { type: 'string' }),
            }));

            const rest = Object.fromEntries(Object.entries(properties).filter(([name]) => !inPath.includes(name)));
            const restRequired = required.filter((name) => !inPath.includes(name));
            const operation: Json = {
                operationId,
                summary: tool.title(),
                description: tool.description(),
                tags: [route.tag],
                'x-scope': tool.scope(),
                'x-destructive': tool.destructive(),
                'x-tool': tool.name(),
                security: [{ apiKey: [tool.scope()] }],
            };

            if (method === 'get') {
                for (const [name, property] of Object.entries(rest)) {
                    const isArray = (property.type ?? null) === 'array';
                    parameters.push(
                        dropNull({
                            name,
                            in: 'query',
                            required: restRequired.includes(name),
                            description: property.description ?? null,
                            schema: loose(property),
                            style: isArray ? 'form' : null,
                            explode: isArray ? false : null,
                        }),
                    );
                }
            } else if (Object.keys(rest).length > 0) {
                operation.requestBody = {
                    required: restRequired.length > 0,
                    content: {
                        'application/json': {
                            schema: dropNull({ type: 'object', properties: rest, required: restRequired.length === 0 ? null : restRequired, additionalProperties: false }),
                        },
                    },
                };
            }

            operation.parameters = parameters.map((p) => dropNull(p));
            operation.responses = {
                '200': { description: 'Done. What the tool answered is under data.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Data' } } } },
                '401': { $ref: '#/components/responses/Unauthenticated' },
                '403': { $ref: '#/components/responses/Forbidden' },
                '404': { $ref: '#/components/responses/NotFound' },
                '422': { $ref: '#/components/responses/Unprocessable' },
                '429': { $ref: '#/components/responses/RateLimited' },
            };

            (paths[`/${route.path}`] ??= {})[method] = operation;
        }

        return {
            openapi: '3.1.0',
            info: {
                title: 'ServerOS API',
                version: '1.0.0',
                description:
                    'Everything in a ServerOS workspace: machines, services, deploys, jobs, monitors, status pages, workflows, backups, logs and the team. Authenticate with a workspace API key from Settings › API as a bearer token. Every route runs the same tool an AI app connected over MCP would, with the same checks.',
                contact: { name: 'ServerOS support', email: String(config('mail.support.address') ?? ''), url: DocsUrl.page('guides', 'api') },
            },
            servers: [{ url: String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/v1' }],
            tags: Object.entries(ApiRoutes.TAGS).map(([name, description]) => ({ name, description })),
            paths,
            components: {
                securitySchemes: {
                    apiKey: {
                        type: 'http',
                        scheme: 'bearer',
                        description: `A workspace API key (sos_…). Its access decides what it may do: ${Scopes.ALL.join(', ')}.`,
                    },
                },
                schemas: {
                    Data: { type: 'object', required: ['data'], properties: { data: { description: 'What the tool answered.' } } },
                    Error: {
                        type: 'object',
                        required: ['error'],
                        properties: {
                            error: {
                                type: 'object',
                                required: ['type', 'message'],
                                properties: {
                                    type: { type: 'string', enum: ['unauthenticated', 'forbidden', 'plan_required', 'not_found', 'invalid_json', 'invalid_arguments', 'unprocessable', 'rate_limited', 'server_error'] },
                                    message: { type: 'string', description: 'What went wrong, in plain words.' },
                                },
                            },
                        },
                    },
                },
                responses: {
                    Unauthenticated: errorResponse('No API key, or one that’s invalid or revoked.'),
                    Forbidden: errorResponse('The key’s access or its owner’s role doesn’t allow this.'),
                    NotFound: errorResponse('It doesn’t exist in this workspace.'),
                    Unprocessable: errorResponse('The arguments are wrong, or it can’t be done right now; the message says which.'),
                    RateLimited: errorResponse('Too many requests this minute. Retry-After says when to try again.'),
                },
            },
        };
    },
};
