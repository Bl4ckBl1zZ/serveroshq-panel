/**
 * App\Http\Controllers\InvitationController (app/Http/Controllers/InvitationController.php):
 * the invite link someone was emailed.
 *
 *   show    GET   invitations/{token}         invitations.show    (auth/AcceptInvitation)
 *   accept  POST  invitations/{token}/accept  invitations.accept  #[Audited]
 */
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Inertia, inertia } from '../inertia';
import type { Request } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { accept: Audited };

type Status = 'valid' | 'invalid' | 'expired' | 'wrong-account';

export const show: Handler = async (req, params) => {
    const token = String(params.token ?? req.routeParameter('token'));
    const invitation = await WorkspaceInvitation.findByToken(token);
    const workspace = invitation === null ? null : (await invitation.related<Workspace>('workspace'))!;

    const user = req.user<User>()!;
    if (invitation !== null && workspace !== null && (await workspace.hasMember(user))) {
        if (invitation.isFor(user)) await invitation.delete();

        return Inertia.location(workspace.url());
    }

    return inertia('auth/AcceptInvitation', {
        token,
        status: statusOf(invitation, req),
        invitation:
            invitation === null || workspace === null
                ? null
                : {
                      email: invitation.email,
                      role: WorkspaceRole.label(invitation.role),
                      workspace: workspace.name,
                      host: workspace.address(),
                      invitedBy: await invitation.inviterName(),
                  },
    });
};

export const accept: Handler = async (req, params) => {
    const token = String(params.token ?? req.routeParameter('token'));
    const invitation = await WorkspaceInvitation.findByToken(token);

    abortUnless(statusOf(invitation, req) === 'valid', 403);

    const workspace = (await invitation!.related<Workspace>('workspace'))!;
    const user = req.user<User>()!;

    if (!(await workspace.hasMember(user))) {
        await workspace.members().attach(user.id, {
            role: invitation!.role,
            custom_role_id: invitation!.custom_role_id,
        });
        const custom = invitation!.custom_role_id === null ? null : ((await WorkspaceCustomRole.query().find(invitation!.custom_role_id)) as WorkspaceCustomRole | null);
        await Activity.record(workspace, 'member.join', null, null, null, { role: custom?.name ?? WorkspaceRole.label(invitation!.role) });
    } else {
        AuditContext.nothingChanged();
    }

    await invitation!.delete();

    return Inertia.location(workspace.url());
};

function statusOf(invitation: WorkspaceInvitation | null, req: Request): Status {
    if (invitation === null) return 'invalid';
    if (invitation.isExpired()) return 'expired';
    if (!invitation.isFor(req.user<User>()!)) return 'wrong-account';
    return 'valid';
}
