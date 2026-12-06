/**
 * App\Scim\ScimMembership (app/Scim/ScimMembership.php): what provisioning does to workspace
 * membership. Activating adds the person with their groups' role (or the workspace's
 * provisioning role); deactivating removes them, revokes their MCP tokens and keeps them from
 * asking to join again; recompute moves them to the role their groups give now. The owner is
 * never removed.
 */
import { sql } from 'kysely';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import type { ScimUser } from './Models/ScimUser';
import { ScimCeiling } from './ScimCeiling';
import { ScimException } from './ScimException';
import { ScimRoles } from './ScimRoles';

type Pivot = { getAttribute(key: string): unknown };

async function parts(scim: ScimUser): Promise<[Workspace, User]> {
    const workspace = (scim.relationLoaded('workspace') ? scim.getRelation('workspace') : await scim.related('workspace')) as Workspace;
    const user = (scim.relationLoaded('user') ? scim.getRelation('user') : await scim.related('user')) as User;

    return [workspace, user];
}

export const ScimMembership = {
    phpClass: 'App\\Scim\\ScimMembership',

    async guardOwner(scim: ScimUser, doing: string): Promise<void> {
        const [workspace, user] = await parts(scim);
        if (workspace.owner_id !== scim.user_id) return;

        await Activity.system(workspace, 'scim.owner_kept', user.name, null, { attempt: doing });

        throw new ScimException(
            403,
            `${user.email} owns ${workspace.name}, so provisioning can't remove them. Unassign them in your identity provider without deprovisioning, or move ownership to someone else first.`,
            'mutability',
        );
    },

    async activate(scim: ScimUser): Promise<void> {
        const [workspace, user] = await parts(scim);
        if (await workspace.hasMember(user)) {
            await ScimMembership.recompute(scim);

            return;
        }

        const choice = (await ScimMembership.groupRole(scim)) ?? (await ScimMembership.defaultRole(workspace));
        await ScimCeiling.require(choice.permissions(), `add people as ${choice.label()}`);
        await workspace.members().attach(user.id, { role: choice.role, custom_role_id: choice.custom?.id ?? null });
        await workspace
            .invitations()
            .whereRaw(sql`lower(email) = ${user.email.toLowerCase()}`)
            .delete();
        for (const request of await workspace.joinRequests().where('user_id', user.id).scope('pending').get()) {
            await request.decide(WorkspaceJoinRequest.APPROVED, null);
        }

        await Activity.system(workspace, 'member.join', user.name, null, { role: choice.label(), email: user.email });
    },

    async deactivate(scim: ScimUser, why: string): Promise<void> {
        const [workspace, user] = await parts(scim);
        const wasMember = await workspace.hasMember(user);

        if (wasMember) {
            await ScimCeiling.require(await workspace.permissionsOf(user), `remove ${user.email}`);
            await workspace.members().detach(user.id);
            await McpToken.revokeFor(workspace, user);
        }
        await WorkspaceJoinRequest.blockReturn(workspace, user, null);
        await workspace
            .invitations()
            .whereRaw(sql`lower(email) = ${user.email.toLowerCase()}`)
            .delete();

        let signedOut = false;
        if (scim.created_user && !(await user.workspaces().exists())) {
            await user.signOutEverywhere();
            signedOut = true;
        }

        if (wasMember) {
            const meta: Record<string, unknown> = { email: user.email, reason: why };
            if (signedOut) meta.signed_out = true;
            await Activity.system(workspace, 'member.remove', user.name, null, meta);
        }
    },

    async recompute(scim: ScimUser): Promise<void> {
        const [workspace, user] = await parts(scim);
        if (!scim.active || workspace.owner_id === user.id) return;
        const member = await workspace.members().whereKey(user.id).first();
        const membership = member ? (member.getRelation('pivot') as Pivot) : null;
        if (membership === null || membership.getAttribute('role') === WorkspaceRole.Owner) return;

        const choice = await ScimMembership.groupRole(scim);
        const rawCustom = membership.getAttribute('custom_role_id');
        const customRoleId = rawCustom === null || rawCustom === undefined ? null : Number(rawCustom);
        if (choice === null || (membership.getAttribute('role') === choice.role && customRoleId === (choice.custom?.id ?? null))) return;

        await ScimCeiling.require(await workspace.permissionsOf(user), `change the role of ${user.email}`);
        await ScimCeiling.require(choice.permissions(), `make people ${choice.label()}`);
        await workspace.members().updateExistingPivot(user.id, { role: choice.role, custom_role_id: choice.custom?.id ?? null });
        await Activity.system(workspace, 'member.role', user.name, null, { role: choice.label(), groups: await ScimMembership.groupNames(scim) });
    },

    async groupRole(scim: ScimUser): Promise<RoleChoice | null> {
        const [workspace] = await parts(scim);

        return ScimRoles.for(workspace, await ScimMembership.groupNames(scim));
    },

    async groupNames(scim: ScimUser): Promise<string[]> {
        return (await scim.groups().orderBy('display_name').pluck('display_name')).map(String);
    },

    async defaultRole(workspace: Workspace): Promise<RoleChoice> {
        for (const value of [RoleChoice.value(workspace.scim_default_role ?? 'member', workspace.scim_default_custom_role_id ?? null), 'member', 'admin']) {
            const choice = await RoleChoice.parse(workspace, value);
            if (choice instanceof RoleChoice) return choice;
        }

        throw new Error('Admin is always a role a workspace can give.');
    },
};
