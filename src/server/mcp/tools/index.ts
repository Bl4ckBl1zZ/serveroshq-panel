/**
 * The MCP tool groups that are ported, by PHP class (config/mcp.php `groups`).
 * A domain that ports a group adds one line here; the registry skips groups
 * that aren't listed (their tools aren't ported yet).
 */
import type { ToolGroup } from '../ToolGroup';

export const toolGroupModules: Record<string, () => Promise<Record<string, unknown>>> = {
    'App\\Mcp\\Tools\\WorkspaceTools': () => import('./WorkspaceTools'),
    'App\\Mcp\\Tools\\ThemeTools': () => import('./ThemeTools'),
    'App\\Mcp\\Tools\\TeamTools': () => import('./TeamTools'),
    'App\\Mcp\\Tools\\TagTools': () => import('./TagTools'),
    'App\\Mcp\\Tools\\LogTools': () => import('./LogTools'),
    'App\\Mcp\\Tools\\MonitorTools': () => import('./MonitorTools'),
    'App\\Mcp\\Tools\\BackupTools': () => import('./BackupTools'),
    'App\\Mcp\\Tools\\StatusPageTools': () => import('./StatusPageTools'),
    'App\\Mcp\\Tools\\MachineTools': () => import('./MachineTools'),
    'App\\Mcp\\Tools\\DeployTools': () => import('./DeployTools'),
    'App\\Mcp\\Tools\\ProjectTools': () => import('./ProjectTools'),
    'App\\Mcp\\Tools\\ServiceTools': () => import('./ServiceTools'),
    'App\\Mcp\\Tools\\ExternalServiceTools': () => import('./ExternalServiceTools'),
    'App\\Mcp\\Tools\\ImportTools': () => import('./ImportTools'),
    'App\\Mcp\\Tools\\WorkflowTools': () => import('./WorkflowTools'),
    'App\\Mcp\\Tools\\AgentTools': () => import('./AgentTools'),
};

/** The group for a PHP class name, or null when it isn't ported. */
export async function loadToolGroup(phpClass: string): Promise<ToolGroup | null> {
    const load = toolGroupModules[phpClass];
    if (!load) return null;
    const mod = await load();
    const group = mod[phpClass.split('\\').pop() as string] as ToolGroup | undefined;
    return group ?? null;
}
