/** App\Mcp\Tools\ThemeTools: the dashboard theme (draft, publish). */
import type { ToolGroup } from '../ToolGroup';
import { GetDashboardTheme } from './Theme/GetDashboardTheme';
import { PublishDashboardTheme } from './Theme/PublishDashboardTheme';
import { UpdateDashboardTheme } from './Theme/UpdateDashboardTheme';

export const ThemeTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\ThemeTools',
    tools: () => [GetDashboardTheme, UpdateDashboardTheme, PublishDashboardTheme],
};
