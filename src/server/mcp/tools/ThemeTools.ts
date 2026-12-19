/** App\Mcp\Tools\ThemeTools: the dashboard theme (draft, publish). */
import type { ToolGroup } from '../ToolGroup';
import { GetAppearanceMode } from './Theme/GetAppearanceMode';
import { GetDashboardTheme } from './Theme/GetDashboardTheme';
import { PublishDashboardTheme } from './Theme/PublishDashboardTheme';
import { SetAppearanceMode } from './Theme/SetAppearanceMode';
import { UpdateDashboardTheme } from './Theme/UpdateDashboardTheme';

export const ThemeTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\ThemeTools',
    tools: () => [GetDashboardTheme, UpdateDashboardTheme, PublishDashboardTheme, GetAppearanceMode, SetAppearanceMode],
};
