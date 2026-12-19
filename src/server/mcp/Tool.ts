/**
 * App\Mcp\Tool (app/Mcp/Tool.php): the base of every MCP tool (and of every /api/v1 route).
 *
 * One module per tool: `App\Mcp\Tools\Log\GetLogStats` -> `mcp/tools/Log/GetLogStats.ts`,
 * `export class GetLogStats extends Tool { static override phpClass = '...'; ... }`, listed in
 * its group (`mcp/tools/LogTools.ts`, `static tools()`), and the group in `mcp/tools/index.ts`.
 *
 * Differences from PHP: `handle()` is async (and so are `enabled()` overrides that need it).
 * `#[NotAudited('why')]` on `handle()` or the class is `static override notAudited = 'why'`.
 */
import type { WorkspacePermission as Permission } from '@/server/enums/WorkspacePermission';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Validator, type Messages, type Rules } from '@/server/laravel/validation';
import type { McpContext } from './McpContext';
import { Schema, type JsonSchema } from './Schema';
import { Scopes } from './Scopes';
import { ToolError } from './ToolError';

export type ToolResult = Record<string, unknown> | unknown[] | string;

export type ToolClass = (new () => Tool) & { phpClass: string; notAudited: string | null };

export abstract class Tool {
    static phpClass = 'App\\Mcp\\Tool';

    /** `#[NotAudited('why')]` on handle() or the class: a write tool that records nothing, and why. */
    static notAudited: string | null = null;

    abstract name(): string;

    abstract title(): string;

    callTitle(_args: Record<string, unknown>): string {
        return this.title();
    }

    abstract description(): string;

    abstract handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> | ToolResult;

    inputSchema(): JsonSchema {
        return Schema.object();
    }

    scope(): string {
        return Scopes.READ;
    }

    /** Whether the tool is switched on here at all: off, it isn't listed and can't be called. */
    enabled(): boolean | Promise<boolean> {
        return true;
    }

    permission(): Permission | null {
        return this.scope() === Scopes.READ ? null : WorkspacePermission.ManageMachines;
    }

    destructive(): boolean {
        return false;
    }

    idempotent(): boolean {
        return this.scope() === Scopes.READ;
    }

    openWorld(): boolean {
        return false;
    }

    definition(): Record<string, unknown> {
        return {
            name: this.name(),
            title: this.title(),
            description: this.description(),
            inputSchema: this.inputSchema(),
            annotations: {
                title: this.title(),
                readOnlyHint: this.scope() === Scopes.READ,
                destructiveHint: this.destructive(),
                idempotentHint: this.idempotent(),
                openWorldHint: this.openWorld(),
            },
        };
    }

    /** The PHP class name (`$tool::class`). */
    phpClass(): string {
        return (this.constructor as ToolClass).phpClass;
    }

    protected async validate(args: Record<string, unknown>, rules: Rules, messages: Messages = {}): Promise<Record<string, unknown>> {
        const validator = Validator.make(args, rules, messages);
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }
        return (await validator.validated()) as Record<string, unknown>;
    }
}
