/** config/mcp.php: the MCP tool groups (class names) and the per-token rate limit. */
import { intval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const mcpConfig = (): Cfg => ({
    groups: [
        'App\\Mcp\\Tools\\WorkspaceTools',
        'App\\Mcp\\Tools\\ThemeTools',
        'App\\Mcp\\Tools\\MachineTools',
        'App\\Mcp\\Tools\\TagTools',
        'App\\Mcp\\Tools\\ServiceTools',
        'App\\Mcp\\Tools\\ExternalServiceTools',
        'App\\Mcp\\Tools\\DeployTools',
        'App\\Mcp\\Tools\\ProjectTools',
        'App\\Mcp\\Tools\\ImportTools',
        'App\\Mcp\\Tools\\MonitorTools',
        'App\\Mcp\\Tools\\StatusPageTools',
        'App\\Mcp\\Tools\\WorkflowTools',
        'App\\Mcp\\Tools\\AgentTools',
        'App\\Mcp\\Tools\\BackupTools',
        'App\\Mcp\\Tools\\LogTools',
        'App\\Mcp\\Tools\\TeamTools',
    ],
    rate_limit: intval(env('MCP_RATE_LIMIT', 120)),
});

export default mcpConfig;
