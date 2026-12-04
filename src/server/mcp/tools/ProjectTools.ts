/** App\Mcp\Tools\ProjectTools: projects, their parts and connections. */
import type { ToolGroup } from '../ToolGroup';
import { AddProjectResource } from './Project/AddProjectResource';
import { AddToProject } from './Project/AddToProject';
import { ConnectProjectApp } from './Project/ConnectProjectApp';
import { CreateProject } from './Project/CreateProject';
import { GetProject } from './Project/GetProject';
import { ListProjects } from './Project/ListProjects';

export const ProjectTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\ProjectTools',
    tools: () => [ListProjects, GetProject, CreateProject, AddToProject, AddProjectResource, ConnectProjectApp],
};
