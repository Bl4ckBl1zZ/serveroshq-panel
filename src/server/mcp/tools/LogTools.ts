/** App\Mcp\Tools\LogTools: the workspace's service logs. */
import type { ToolGroup } from '../ToolGroup';
import { GetLogStats } from './Log/GetLogStats';
import { SearchLogs } from './Log/SearchLogs';

export const LogTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\LogTools',
    tools: () => [SearchLogs, GetLogStats],
};
