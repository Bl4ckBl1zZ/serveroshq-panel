/**
 * App\Mcp\ToolRegistry (app/Mcp/ToolRegistry.php): the tools of `config('mcp.groups')`.
 * Not a singleton in PHP (each resolve builds its own list), so `toolRegistry()` gives a
 * new one: a test that changes `mcp.groups` sees it on the next request.
 *
 * A group is a PHP class name (resolved through `mcp/tools/index.ts`; unported groups are
 * skipped) or a ToolGroup object (tests, packages).
 */
import { LogicException } from '@/server/models/exceptions';
import { config } from '@/server/laravel/config';
import { extensions } from '@/server/support/Extensions/Extensions';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { McpContext } from './McpContext';
import { Scopes } from './Scopes';
import type { Tool } from './Tool';
import type { ToolGroup } from './ToolGroup';
import { loadToolGroup } from './tools';

export class ToolRegistry {
    static phpClass = 'App\\Mcp\\ToolRegistry';

    private tools: Map<string, Tool> | null = null;

    async all(): Promise<Map<string, Tool>> {
        if (this.tools !== null) return this.tools;

        const tools = new Map<string, Tool>();
        for (const entry of (config<unknown[]>('mcp.groups') ?? []) as (string | ToolGroup)[]) {
            const group = typeof entry === 'string' ? await loadToolGroup(entry) : entry;
            if (group === null) continue;
            for (const cls of group.tools()) {
                const tool = new cls();
                if (tools.has(tool.name())) throw new LogicException(`Two MCP tools are called ${tool.name()}.`);
                tools.set(tool.name(), tool);
            }
        }

        return (this.tools = tools);
    }

    async find(name: string): Promise<Tool | null> {
        return (await this.all()).get(name) ?? null;
    }

    async for(context: McpContext): Promise<Tool[]> {
        const allowed: Tool[] = [];
        for (const tool of (await this.all()).values()) {
            if ((await this.access(tool, context)) === null) allowed.push(tool);
        }
        return allowed;
    }

    async denial(tool: Tool, context: McpContext): Promise<string | null> {
        return (await this.access(tool, context)) ?? (await extensions().toolRefusal(tool, context));
    }

    private async access(tool: Tool, context: McpContext): Promise<string | null> {
        if (!(await tool.enabled())) return 'That tool isn’t available here.';
        if (!context.allows(tool.scope())) {
            if (tool.scope() === Scopes.WRITE) return 'This connection is read-only. To let it make changes, reconnect and allow “Make changes”, or use an API key that allows them.';
            if (tool.scope() === Scopes.COMMANDS) return 'This connection can’t run commands. Reconnect and allow “Run commands” (it needs two-factor authentication).';
            return 'This connection can’t use that tool.';
        }
        const permission = tool.permission();
        if (permission !== null && !(await context.can(permission))) {
            return `Your role in ${context.workspace.name} doesn’t allow that (${WorkspacePermission.label(permission)}).`;
        }
        return null;
    }
}

/** app(ToolRegistry::class) */
export function toolRegistry(): ToolRegistry {
    return new ToolRegistry();
}
