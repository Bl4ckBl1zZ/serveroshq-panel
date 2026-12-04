/** App\Mcp\Tools\TeamTools: the people in the workspace, their roles, and the workspace's name and logo. */
import type { ToolGroup } from '../ToolGroup';
import { CancelInvitation } from './Team/CancelInvitation';
import { ChangeMemberRole } from './Team/ChangeMemberRole';
import { GetMyNotifications } from './Team/GetMyNotifications';
import { InviteMember } from './Team/InviteMember';
import { ListMembers } from './Team/ListMembers';
import { ListRoles } from './Team/ListRoles';
import { RemoveMember } from './Team/RemoveMember';
import { UpdateMyNotifications } from './Team/UpdateMyNotifications';
import { UpdateWorkspace } from './Team/UpdateWorkspace';

export const TeamTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\TeamTools',
    tools: () => [ListMembers, ListRoles, InviteMember, CancelInvitation, ChangeMemberRole, RemoveMember, UpdateWorkspace, GetMyNotifications, UpdateMyNotifications],
};
