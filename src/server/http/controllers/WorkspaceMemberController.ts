/**
 * App\Http\Controllers\WorkspaceMemberController (app/Http/Controllers/WorkspaceMemberController.php).
 *
 *   index    GET    {workspace}/settings/members           workspace.members.index  (workspace/settings/Members)
 *   update   PATCH  {workspace}/settings/members/{member}  #[Audited]
 *   destroy  DELETE {workspace}/settings/members/{member}  #[Audited] (removing someone, or leaving)
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { config } from '@/server/laravel/config';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import type { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import { chosenCustomRole, chosenRole, UpdateMemberRoleRequest } from '../requests/UpdateMemberRoleRequest';
import { abortUnless } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, destroy: Audited };

type Pivot = { getAttribute(key: string): unknown };

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const customRoles = workspace.hasCustomRoles();
    const withoutBilling = await Edition.withoutBilling();

    const members = (await workspace
        .members()
        .withCount('passkeys')
        .orderByRaw(sql`case user_workspace.role when ${'owner'} then 0 when ${'admin'} then 1 when ${'member'} then 2 else 3 end`)
        .orderBy('name')
        .get()) as (User & { passkeys_count: number })[];
    const added = await extensions().memberPropsFor(
        workspace,
        members.map((member) => member.id),
    );

    const memberRows = members.map((member) => {
        const membership = member.getRelation('pivot') as Pivot;
        const joinedAt = membership.getAttribute('created_at') as { toIso8601String(): string } | null;

        return {
            id: member.id,
            name: member.name,
            email: member.email,
            avatar: member.avatar,
            role: membership.getAttribute('role'),
            customRoleId: customRoles ? (membership.getAttribute('custom_role_id') ?? null) : null,
            twoFactor: member.two_factor_confirmed_at != null || Number(member.passkeys_count) > 0,
            joinedAt: joinedAt?.toIso8601String() ?? null,
            isYou: member.is(user),
            ...(added[member.id] ?? {}),
        };
    });

    const invitations = [];
    for (const invitation of (await workspace
        .invitations()
        .with({ inviter: (q) => q.select('id', 'name') })
        .latest()
        .get()) as WorkspaceInvitation[]) {
        invitations.push({
            id: invitation.id,
            email: invitation.email,
            role: invitation.role,
            customRoleId: customRoles ? (invitation.custom_role_id ?? null) : null,
            invitedBy: await invitation.inviterName(),
            expiresAt: invitation.expires_at.toIso8601String(),
            expired: invitation.isExpired(),
        });
    }

    const canManage = await Gate.forUser(user).allows('manageMembers', workspace);
    const joinRequests = [];
    if (canManage) {
        for (const joinRequest of (await workspace
            .joinRequests()
            .scope('pending')
            .with({ user: (q) => q.select('id', 'name', 'email', 'avatar_path') })
            .oldest()
            .get()) as WorkspaceJoinRequest[]) {
            const requester = (await joinRequest.related<User>('user'))!;
            joinRequests.push({
                id: joinRequest.id,
                name: requester.name,
                email: requester.email,
                avatar: requester.avatar,
                domain: joinRequest.domain,
                askedAt: joinRequest.created_at?.toIso8601String() ?? null,
            });
        }
    }

    return inertia('workspace/settings/Members', {
        workspace: await workspace.toPageProps(),
        members: memberRows,
        invitations,
        roles: WorkspaceRole.cases().map((role) => WorkspaceRole.toPageProps(role, withoutBilling)),
        canManageMembers: canManage,
        joinRequests,
        joinRole: RoleChoice.value(workspace.domain_join_role, customRoles ? workspace.domain_join_custom_role_id : null),
        hasStaffRoles: workspace.hasStaffRoles(),
        hasCustomRoles: customRoles,
        customRoles: ((await workspace.customRoles().get()) as WorkspaceCustomRole[]).map((role) => role.toPageProps()),
        permissions: WorkspacePermission.offered(withoutBilling).map((p) => ({ value: p, label: WorkspacePermission.label(p) })),
        requireTwoFactor: workspace.require_two_factor,
        ...(await extensions().pagePropsFor('workspace/settings/Members', req, workspace)),
    });
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const member = req.routeParameter<User>('member');
    await UpdateMemberRoleRequest.resolve(req);
    abortUnless(await workspace.hasMember(member), 404);

    const custom = await chosenCustomRole(req);
    await workspace.members().updateExistingPivot(member.id, {
        role: chosenRole(req),
        custom_role_id: custom?.id ?? null,
    });
    const label = custom?.name ?? WorkspaceRole.label(chosenRole(req));
    await Activity.record(workspace, 'member.role', member.name, null, null, { role: label });

    Inertia.flash('toast', { type: 'success', message: `${member.name} now has the ${label} role.` });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const member = req.routeParameter<User>('member');
    const user = req.user<User>()!;
    abortUnless(await workspace.hasMember(member), 404);

    const leaving = member.is(user);

    if (!leaving) {
        await Gate.authorize('manageMembers', workspace);
    }

    if ((await workspace.roleOf(member)) === WorkspaceRole.Owner) {
        throw ValidationException.withMessages({
            member: leaving ? 'Owners can’t leave their own workspace.' : 'The owner can’t be removed.',
        });
    }
    if (!leaving && !(await workspace.canGrant(user, await workspace.permissionsOf(member), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ member: 'They have access you don’t, so you can’t remove them.' });
    }

    await workspace.members().detach(member.id);
    await McpToken.revokeFor(workspace, member);
    await WorkspaceJoinRequest.blockReturn(workspace, member, user);
    await Activity.record(workspace, leaving ? 'member.leave' : 'member.remove', member.name);

    if (leaving) {
        return Inertia.location(String(config('app.url') ?? '').replace(/\/+$/, '') + route('dashboard', {}, false));
    }

    Inertia.flash('toast', { type: 'success', message: `${member.name} was removed.` });

    return back();
};
