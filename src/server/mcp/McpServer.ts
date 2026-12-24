/**
 * App\Mcp\McpServer (app/Mcp/McpServer.php): stateless JSON-RPC over POST. One message or a
 * batch in, the answers out (null when there is nothing to answer: notifications, responses).
 */
import { Str } from '@/server/laravel/str';
import { ValidationException } from '@/server/laravel/validation';
import { now } from '@/server/laravel/clock';
import { AuthorizationException, HttpException } from '@/server/http/responses';
import { report } from '@/server/log';
import { McpToolCall } from '@/server/models/McpToolCall';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { afterTool } from '@/server/support/Audit/AuditCoverage';
import { extensions } from '@/server/support/Extensions/Extensions';
import { McpAnalytics } from '@/server/support/Mcp/McpAnalytics';
import { McpUsage } from '@/server/support/Mcp/McpUsage';
import { Visits } from '@/server/support/Stats/Visits';
import type { McpContext } from './McpContext';
import { Scopes } from './Scopes';
import type { Tool, ToolResult } from './Tool';
import { ToolError } from './ToolError';
import type { ToolRegistry } from './ToolRegistry';

type Message = Record<string, unknown>;
type Answer = Record<string, unknown>;

const SECRET_ARGUMENTS = ['env', 'extra_env', 'set', 'password', 'secret', 'token', 'authorization', 'headers', 'access_key', 'secret_key', 'webhook', 'webhook_url', 'origin_ca_key', 'origin_ca_cert', 'values'];
const SECRET_NAME = /(pass(word|wd)?|secret|token|api_?key|private_?key|credential|auth)/i;

/** PHP's is_array(): a JSON object or array. */
const isArray = (v: unknown): v is Record<string, unknown> | unknown[] => typeof v === 'object' && v !== null;
/** array_is_list() for decoded JSON. */
const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const has = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
/** isset($a[$k]): present and not null. */
const isset = (o: object, key: string): boolean => has(o, key) && (o as Record<string, unknown>)[key] !== null;

/** number_format(n): thousands with commas, no decimals. */
const numberFormat = (n: number): string => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export class McpServer {
    static phpClass = 'App\\Mcp\\McpServer';

    static readonly VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
    static readonly NAME = 'serveros';
    static readonly VERSION = '1.0.0';

    constructor(private readonly tools: ToolRegistry) {}

    async handle(payload: unknown, context: McpContext): Promise<Answer | Answer[] | null> {
        if (isList(payload) && payload.length > 0) {
            const answers: Answer[] = [];
            for (const message of payload) {
                const answer = await this.message(message, context);
                if (answer !== null) answers.push(answer);
            }
            return answers.length === 0 ? null : answers;
        }

        return this.message(payload, context);
    }

    private async message(message: unknown, context: McpContext): Promise<Answer | null> {
        if (!isArray(message) || isList(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
            // A JSON array is a PHP array too: `$message['id'] ?? null` on a list is null.
            const object = isArray(message) && !isList(message) ? (message as Message) : null;
            if (isArray(message) && (isList(message) ? false : isset(message, 'result') || isset(message, 'error'))) return null;
            return McpServer.error(object?.id ?? null, -32600, 'Invalid request.');
        }

        const id = message.id ?? null;
        const isNotification = !has(message, 'id');
        const params = isArray(message.params) && !isList(message.params) ? (message.params as Message) : {};

        if (isNotification) return null;

        switch (message.method) {
            case 'initialize':
                return McpServer.result(id, this.initialize(params));
            case 'ping':
                return McpServer.result(id, {});
            case 'tools/list':
                return McpServer.result(id, { tools: (await this.tools.for(context)).map((tool) => tool.definition()) });
            case 'tools/call':
                return this.call(id, params, context);
            case 'resources/list':
                return McpServer.result(id, { resources: [] });
            case 'resources/templates/list':
                return McpServer.result(id, { resourceTemplates: [] });
            case 'prompts/list':
                return McpServer.result(id, { prompts: [] });
            default:
                return McpServer.error(id, -32601, `Method not found: ${message.method}`);
        }
    }

    private initialize(params: Message): Record<string, unknown> {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : null;

        return {
            protocolVersion: asked !== null && McpServer.VERSIONS.includes(asked) ? asked : McpServer.VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: McpServer.NAME, title: 'ServerOS', version: McpServer.VERSION },
            instructions: McpServer.instructions(),
        };
    }

    static instructions(): string {
        return [
            "ServerOS manages the person's real servers: machines, the services on them, deploys, monitors, status pages, workflows, backups and logs. This MCP server is EXPERIMENTAL: tools can fail halfway or do the wrong thing, so:",
            "- Start with get_workspace to see what's here and what this connection may do.",
            "- Before anything that deletes, stops, removes, reboots or deploys, say exactly what you'll do and get the person's go-ahead. Tools that can't be undone need a confirm argument.",
            "- Refer to machines and services by the ids and keys tools return; names work too when they're unique.",
            "- Work on servers runs as jobs. Tools that start one return its id and state; call get_job to follow it until it's finished, and report failures as they are.",
            "- Everything you do is recorded in the workspace's activity, credited to the person, as done through MCP.",
            "- Each tool call that works counts as one of the workspace's AI tool calls for the month; get_workspace says how many are left. Don't poll more than you need to.",
        ].join('\n');
    }

    private async call(id: unknown, params: Message, context: McpContext): Promise<Answer> {
        const started = performance.now();
        const client = McpAnalytics.enabled() && context.token?.kind === 'oauth' ? await context.token.label() : null;
        const name = typeof params.name === 'string' ? params.name : '';
        const args = isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
        const tool = await this.tools.find(name);
        if (tool === null) {
            const answer = McpServer.error(id, -32602, `Unknown tool: ${name}`);
            await McpAnalytics.record(McpServer.NAME, McpServer.VERSION, params, answer, started, null, client);

            return answer;
        }

        const [ok, data, code] = await this.execute(tool, args, context);
        const answer = McpServer.result(id, McpServer.content(ok ? data : { error: data }, !ok));
        await McpAnalytics.record(McpServer.NAME, McpServer.VERSION, params, answer, started, code, client);

        return answer;
    }

    /** Whether it worked, then its result or what went wrong, and a code to group failures by. */
    async execute(tool: Tool, args: Record<string, unknown>, context: McpContext): Promise<[true, ToolResult, null] | [false, string, string]> {
        const name = tool.name();
        const started = performance.now();
        context.startCall(name);
        const denied = await this.tools.denial(tool, context);
        let claimed: string | null = null;
        let message: string;
        let code: string | null = null;
        try {
            if (denied !== null) {
                code = 'forbidden';
                throw new ToolError(denied);
            }
            if (!(context.via === 'assistant' && tool.scope() === Scopes.READ)) {
                claimed = await McpUsage.claim(context.workspace);
                if (claimed === null) {
                    code = 'limit_reached';
                    throw new ToolError(await McpServer.outOfCalls(context));
                }
            }
            AuditContext.forgetRecorded();
            const data = await context.within(() => tool.handle(context, args));
            afterTool(tool);
            await this.log(context, name, args, true, null, started);

            return [true, data, null];
        } catch (e) {
            if (e instanceof NotPortedError) {
                if (claimed !== null) await this.giveBack(context, claimed);
                await this.log(context, name, args, false, e.message, started);
                throw e;
            }
            const [why, kind] = McpServer.failure(e);
            message = why;
            code = e instanceof ToolError ? (code ?? kind) : kind;
        }

        if (claimed !== null) await this.giveBack(context, claimed);
        await this.log(context, name, args, false, message, started);

        return [false, message, code];
    }

    /** The catch blocks of execute(), shared with ApiRunner's order. */
    private static failure(e: unknown): [message: string, code: string] {
        if (e instanceof ToolError) return [e.message, 'tool_error'];
        if (e instanceof ValidationException) return ['Invalid arguments: ' + Object.values(e.errors).flat().join(' '), 'invalid_arguments'];
        if (e instanceof ModelNotFoundException) return ['That doesn’t exist in this workspace.', 'not_found'];
        if (e instanceof AuthorizationException) return ['Your role doesn’t allow that.', 'forbidden'];
        if (e instanceof HttpException) {
            if (e.status === 404) return ['That doesn’t exist in this workspace.', 'not_found'];
            if (e.status === 403) return ['Your role doesn’t allow that.', 'forbidden'];
            return [e.message || 'That didn’t work.', 'tool_error'];
        }
        report(e);
        return ['Something went wrong running this tool. It’s been logged; try again, or do it in the ServerOS dashboard.', 'internal_error'];
    }

    private static async outOfCalls(context: McpContext): Promise<string> {
        const workspace = context.workspace;
        const upgrade = extensions().upgradeLink();
        const where = upgrade === null ? '.' : ` in ${upgrade.label}: ${upgrade.url(workspace)}`;
        if (!workspace.isActive() && workspace.mcp_call_limit_override == null) {
            return `${workspace.name} has no plan, so AI apps can't use it. An owner can choose one${where}`;
        }

        const limit = numberFormat(Math.trunc((await McpUsage.limit(workspace)) ?? 0));
        const resets = McpUsage.resetsAt().format('j F');

        return `${workspace.name} has used all ${limit} of its AI tool calls this month. They reset on ${resets}. ` + `An owner can add more calls or upgrade the plan${where}`;
    }

    private async giveBack(context: McpContext, period: string): Promise<void> {
        try {
            await McpUsage.release(context.workspace, period);
        } catch (e) {
            report(e);
        }
    }

    static content(data: ToolResult, isError: boolean): Record<string, unknown> {
        if (typeof data === 'string') {
            return { content: [{ type: 'text', text: data }], isError };
        }

        const structured = Array.isArray(data) && data.length > 0 ? { items: data } : Array.isArray(data) || Object.keys(data).length === 0 ? {} : data;

        return {
            content: [{ type: 'text', text: JSON.stringify(structured) ?? '{}' }],
            structuredContent: structured,
            isError,
        };
    }

    private async log(context: McpContext, tool: string, args: Record<string, unknown>, ok: boolean, error: string | null, started: number): Promise<void> {
        try {
            await McpToolCall.query().create({
                workspace_id: context.workspace.id,
                user_id: context.user.id,
                mcp_token_id: context.token?.id ?? null,
                call_id: context.callId,
                tool: Array.from(tool).slice(0, 64).join(''),
                arguments: McpServer.redact(args),
                ok,
                error: error === null ? null : Array.from(error).slice(0, 500).join(''),
                duration_ms: Math.trunc(Math.min(4_000_000_000, performance.now() - started)),
                created_at: now(),
            });
            if (ok) await Visits.record(context.workspace.id, context.user.id, 'mcp');
        } catch (e) {
            report(e);
        }
    }

    /** Secret-looking arguments as [hidden], credentials in URLs too; 40 keys, 3 levels, 500 characters at most. */
    static redact(args: Record<string, unknown> | unknown[], depth = 0): Record<string, unknown> | unknown[] {
        const list = Array.isArray(args);
        const entries = (list ? args.map((v, i) => [i, v] as const) : Object.entries(args)).slice(0, 40);
        const out: [string | number, unknown][] = [];
        for (const [key, value] of entries) {
            // A PHP array key that looks like an integer is an int, not a string.
            const stringKey = typeof key === 'string' && !/^(0|-?[1-9]\d*)$/.test(key);
            if (stringKey && McpServer.isSecret(key)) {
                out.push([key, '[hidden]']);
            } else if (isArray(value)) {
                out.push([key, depth >= 3 ? '[…]' : McpServer.redact(value as Record<string, unknown> | unknown[], depth + 1)]);
            } else if (typeof value === 'string') {
                out.push([key, Str.limit(value.replace(/(:\/\/)[^/@\s]+@/g, '$1[hidden]@'), 500)]);
            } else {
                out.push([key, value]);
            }
        }

        return list ? out.map(([, v]) => v) : Object.fromEntries(out);
    }

    /** Whether an argument with this name holds a secret, and so is never logged or shown. */
    static isSecret(key: string): boolean {
        return SECRET_ARGUMENTS.includes(key.toLowerCase()) || SECRET_NAME.test(key);
    }

    static result(id: unknown, result: unknown): Answer {
        return { jsonrpc: '2.0', id, result };
    }

    static error(id: unknown, code: number, message: string): Answer {
        return { jsonrpc: '2.0', id, error: { code, message } };
    }
}

/** app(McpServer::class) */
export async function mcpServer(): Promise<McpServer> {
    const { toolRegistry } = await import('./ToolRegistry');
    return new McpServer(toolRegistry());
}
