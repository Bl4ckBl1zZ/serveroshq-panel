/** App\Mcp\Tools\StatusPageTools: status pages, the fleet page and their incidents. */
import type { ToolGroup } from '../ToolGroup';
import { ArrangeStatusPage } from './StatusPage/ArrangeStatusPage';
import { GetFleetStatusPage } from './StatusPage/GetFleetStatusPage';
import { GetStatusPage } from './StatusPage/GetStatusPage';
import { ListStatusIncidents } from './StatusPage/ListStatusIncidents';
import { ListStatusPages } from './StatusPage/ListStatusPages';
import { PostStatusIncident } from './StatusPage/PostStatusIncident';
import { PreviewStatusPage } from './StatusPage/PreviewStatusPage';
import { UpdateFleetStatusPage } from './StatusPage/UpdateFleetStatusPage';
import { UpdateStatusIncident } from './StatusPage/UpdateStatusIncident';
import { UpdateStatusPage } from './StatusPage/UpdateStatusPage';

export const StatusPageTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\StatusPageTools',
    tools: () => [
        ListStatusPages,
        GetStatusPage,
        UpdateStatusPage,
        ArrangeStatusPage,
        PreviewStatusPage,
        GetFleetStatusPage,
        UpdateFleetStatusPage,
        ListStatusIncidents,
        PostStatusIncident,
        UpdateStatusIncident,
    ],
};
