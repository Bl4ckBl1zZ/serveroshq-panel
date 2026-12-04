/**
 * App\Http\Controllers\WorkspaceInvitationController (app/Http/Controllers/WorkspaceInvitationController.php).
 *
 *   store    POST    {workspace}/settings/invitations               workspace.invitations.store    #[Audited]
 *   destroy  DELETE  {workspace}/settings/invitations/{invitation}  workspace.invitations.destroy  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceInvitationSent } from '@/server/notifications/WorkspaceInvitationSent';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { chosenCustomRole, chosenRole, InviteMemberRequest } from '../requests/InviteMemberRequest';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, destroy: Audited };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await InviteMemberRequest.resolve(req);
    const custom = await chosenCustomRole(req);

    const invitation = (await workspace.invitations().firstOrNew({ email: data.email })) as WorkspaceInvitation;
    invitation.role = chosenRole(req);
    invitation.custom_role_id = custom?.id ?? null;
    invitation.sentBy(req.user<User>()!);
    const plainToken = invitation.refreshToken();
    await invitation.save();

    await Activity.record(workspace, 'member.invite', invitation.email, null, null, { role: custom?.name ?? invitation.role });

    await Notification.route('mail', invitation.email).notify(new WorkspaceInvitationSent(invitation, plainToken));

    Inertia.flash('toast', { type: 'success', message: `Invite sent to ${invitation.email}.` });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const invitation = req.routeParameter<WorkspaceInvitation>('invitation');
    // ->scopeBindings() on the route: an invitation of another workspace isn't found.
    abortUnless(invitation.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMembers', workspace);

    await invitation.delete();
    await Activity.record(workspace, 'member.uninvite', invitation.email);

    return back();
};
