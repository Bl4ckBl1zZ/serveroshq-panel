/** App\Mcp\Tools\WorkspaceTools: the workspace itself, search, issues and activity. */
import type { ToolGroup } from '../ToolGroup';
import { DismissIssues } from './Workspace/DismissIssues';
import { GetActivity } from './Workspace/GetActivity';
import { GetWorkspace } from './Workspace/GetWorkspace';
import { ListIssues } from './Workspace/ListIssues';
import { Search } from './Workspace/Search';

export const WorkspaceTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\WorkspaceTools',
    tools: () => [GetWorkspace, Search, ListIssues, DismissIssues, GetActivity],
};
