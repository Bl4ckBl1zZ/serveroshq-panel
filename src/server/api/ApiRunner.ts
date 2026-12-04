/**
 * App\Api\ApiRunner (app/Api/ApiRunner.php): runs a tool for an /api/v1 request, with the
 * same checks as MCP, and answers [status, body]. Calls are logged with `via = api`.
 * Unlike MCP, API calls don't count against the AI tool calls.
 */
import { now } from '@/server/laravel/clock';
import { ValidationException } from '@/server/laravel/validation';
import { AuthorizationException, HttpException } from '@/server/http/responses';
import { report } from '@/server/log';
import type { McpContext } from '@/server/mcp/McpContext';
import { McpServer } from '@/server/mcp/McpServer';
import type { Tool } from '@/server/mcp/Tool';
import { ToolError } from '@/server/mcp/ToolError';
import type { ToolRegistry } from '@/server/mcp/ToolRegistry';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { McpToolCall } from '@/server/models/McpToolCall';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { afterTool } from '@/server/support/Audit/AuditCoverage';
import { Visits } from '@/server/support/Stats/Visits';

export type ApiAnswer = [number, Record<string, unknown>];

export class ApiRunner {
    static phpClass = 'App\\Api\\ApiRunner';

    constructor(private readonly tools: ToolRegistry) {}

    async run(context: McpContext, tool: Tool, args: Record<string, unknown>): Promise<ApiAnswer> {
        const started = performance.now();
        context.startCall(tool.name());
        const [status, body] = await this.attempt(context, tool, args);
        const error = (body.error as { message?: string } | undefined)?.message ?? null;
        await this.log(context, tool.name(), args, status, error, started);

        return [status, body];
    }

    private async attempt(context: McpContext, tool: Tool, args: Record<string, unknown>): Promise<ApiAnswer> {
        const denied = await this.tools.denial(tool, context);
        if (denied !== null) return ApiRunner.error(403, 'forbidden', denied);

        try {
            AuditContext.forgetRecorded();
            const data = await context.within(() => tool.handle(context, args));
            afterTool(tool);

            const empty = Array.isArray(data) ? data.length === 0 : typeof data !== 'string' && Object.keys(data).length === 0;
            const shown = typeof data === 'string' ? { text: data } : empty ? {} : data;
            return [200, { data: shown }];
        } catch (e) {
            if (e instanceof NotPortedError) throw e;
            if (e instanceof ToolError) {
                return e.message.startsWith('Invalid arguments') ? ApiRunner.error(422, 'invalid_arguments', e.message) : ApiRunner.error(422, 'unprocessable', e.message);
            }
            if (e instanceof ValidationException) return ApiRunner.error(422, 'invalid_arguments', 'Invalid arguments: ' + Object.values(e.errors).flat().join(' '));
            if (e instanceof ModelNotFoundException) return ApiRunner.error(404, 'not_found', 'That doesn’t exist in this workspace.');
            if (e instanceof AuthorizationException) return ApiRunner.error(403, 'forbidden', 'Your role doesn’t allow that.');
            if (e instanceof HttpException) {
                if (e.status === 404) return ApiRunner.error(404, 'not_found', 'That doesn’t exist in this workspace.');
                if (e.status === 403) return ApiRunner.error(403, 'forbidden', 'Your role doesn’t allow that.');
                return ApiRunner.error(e.status, 'error', e.message || 'That didn’t work.');
            }
            report(e);
            return ApiRunner.error(500, 'server_error', 'Something went wrong. It’s been logged; try again, or do it in the ServerOS dashboard.');
        }
    }

    static error(status: number, type: string, message: string): ApiAnswer {
        return [status, { error: { type, message } }];
    }

    /** Query strings are strings: turn them into the types the tool's schema asks for. */
    static coerce(tool: Tool, values: Record<string, unknown>): Record<string, unknown> {
        const properties = (tool.inputSchema().properties ?? {}) as Record<string, { type?: unknown }>;
        const out: Record<string, unknown> = { ...values };
        for (const [key, value] of Object.entries(values)) {
            const type = properties[key]?.type ?? null;
            if (typeof value !== 'string' || type === null) continue;
            switch (type) {
                case 'integer':
                    out[key] = /^-?\d+$/.test(value) ? parseInt(value, 10) : value;
                    break;
                case 'number':
                    out[key] = isNumeric(value) ? Number(value) : value;
                    break;
                case 'boolean': {
                    const lower = value.toLowerCase();
                    out[key] = ['true', '1', 'yes'].includes(lower) ? true : ['false', '0', 'no'].includes(lower) ? false : value;
                    break;
                }
                case 'array':
                    out[key] = value
                        .split(',')
                        .map((v) => v.trim())
                        .filter((v) => v !== '');
                    break;
                default:
                    break;
            }
        }
        return out;
    }

    private async log(context: McpContext, tool: string, args: Record<string, unknown>, status: number, error: string | null, started: number): Promise<void> {
        try {
            await McpToolCall.query().create({
                workspace_id: context.workspace.id,
                user_id: context.user.id,
                mcp_token_id: context.token?.id ?? null,
                via: 'api',
                call_id: context.callId,
                tool: Array.from(tool).slice(0, 64).join(''),
                arguments: McpServer.redact(args),
                ok: status < 400,
                status,
                error: error === null ? null : Array.from(error).slice(0, 500).join(''),
                duration_ms: Math.trunc(Math.min(4_000_000_000, performance.now() - started)),
                created_at: now(),
            });
            if (status < 400) await Visits.record(context.workspace.id, context.user.id, 'api');
        } catch (e) {
            report(e);
        }
    }
}

/** is_numeric() for a string. */
function isNumeric(value: string): boolean {
    return /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value);
}
