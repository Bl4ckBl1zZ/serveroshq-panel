/**
 * App\Http\Controllers\WorkspaceJoinRequestController (app/Http/Controllers/WorkspaceJoinRequestController.php):
 * people on a verified domain who asked to join, and the admins who decide.
 *
 *   approve  POST {workspace}/settings/join-requests/{joinRequest}/approve  #[Audited]
 *   deny     POST {workspace}/settings/join-requests/{joinRequest}/deny     #[Audited]
 *   show     GET  join-requests  (auth/JoinRequested: the workspaces you're waiting on)
 */
import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { approve: Audited, deny: Audited };

export const approve: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const joinRequest = req.routeParameter<WorkspaceJoinRequest>('joinRequest');
    const actor = req.user<User>()!;
    await Gate.authorize('manageMembers', workspace);
    abortUnless(joinRequest.workspace_id === workspace.id && joinRequest.state === WorkspaceJoinRequest.PENDING, 404);

    const choice = await RoleChoice.parse(workspace, req.input('role'));
    if (typeof choice === 'string') {
        throw ValidationException.withMessages({ role: choice });
    }
    if (!(await workspace.canGrant(actor, choice.permissions(), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: 'You can’t give a role with more access than your own.' });
    }

    const user = (await joinRequest.related<User>('user'))!;
    await transaction(async () => {
        if (!(await workspace.hasMember(user))) {
            await workspace.members().attach(user.id, { role: choice.role, custom_role_id: choice.custom?.id ?? null });
        }
        await joinRequest.decide(WorkspaceJoinRequest.APPROVED, actor);
    });

    await Activity.record(workspace, 'member.request_approve', user.name, null, null, {
        role: choice.label(),
        via: 'google_domain_request',
        domain: joinRequest.domain,
    });
    Inertia.flash('toast', { type: 'success', message: `${user.name} is in, as ${choice.label()}.` });

    return back();
};

export const deny: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const joinRequest = req.routeParameter<WorkspaceJoinRequest>('joinRequest');
    await Gate.authorize('manageMembers', workspace);
    abortUnless(joinRequest.workspace_id === workspace.id && joinRequest.state === WorkspaceJoinRequest.PENDING, 404);

    await joinRequest.decide(WorkspaceJoinRequest.DENIED, req.user<User>());
    await Activity.record(workspace, 'member.request_deny', (await joinRequest.related<User>('user'))!.name, null, null, { domain: joinRequest.domain });

    return back();
};

export const show: Handler = async (req) => {
    const requests = (await WorkspaceJoinRequest.query()
        .where('user_id', req.user<User>()!.id)
        .scope('pending')
        .with({ workspace: (q) => q.select('id', 'name') })
        .latest()
        .get()) as WorkspaceJoinRequest[];

    const names: string[] = [];
    for (const request of requests) {
        const name = (await request.related<Workspace>('workspace'))!.name;
        if (!names.includes(name)) names.push(name);
    }

    return inertia('auth/JoinRequested', { workspaces: names });
};
