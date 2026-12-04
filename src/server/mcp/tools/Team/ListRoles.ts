/** App\Mcp\Tools\Team\ListRoles (list_roles): the built-in and custom roles and what each may do. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { User } from '@/server/models/User';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Edition } from '@/server/support/Edition';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { Team } from './Team';

type Pivot = { getAttribute(key: string): unknown };

export class ListRoles extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\ListRoles';

    name(): string {
        return 'list_roles';
    }

    title(): string {
        return 'List roles';
    }

    description(): string {
        return (
            'Lists the roles in the workspace and what each may do. Built-in: Owner (everything, including billing; one per workspace, can’t be given), Admin, Member and Viewer, each with its description, permissions, whether the plan offers it (`available`: Member and Viewer are on Pro and Scale, so on Essential people join as Admins) and how many people have it. ' +
            'Then the workspace’s own roles (`customRoles`, a Scale feature) with their permissions and how many people have each; off Scale they’re kept but not in use, and the people given them have Viewer access. Everyone in a workspace can view it; permissions are what a role may change. Pass a role’s `value` as the role to invite_member or change_member_role.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const hasStaff = workspace.hasStaffRoles();
        const hasCustom = workspace.hasCustomRoles();
        const withoutBilling = await Edition.withoutBilling();
        const offered = WorkspacePermission.offered(withoutBilling);
        const permission = (p: WorkspacePermission) => ({ value: p, label: WorkspacePermission.label(p) });

        const memberships = ((await workspace.members().select('users.id').get()) as User[]).map((m) => {
            const pivot = m.getRelation('pivot') as Pivot;
            const custom = pivot.getAttribute('custom_role_id');
            return { role: String(pivot.getAttribute('role')), custom: custom === null || custom === undefined ? null : Number(custom) };
        });
        const customCounts = new Map<number, number>();
        for (const m of memberships) if (m.custom !== null) customCounts.set(m.custom, (customCounts.get(m.custom) ?? 0) + 1);
        const builtInCounts = new Map<string, number>();
        for (const m of memberships.filter((m) => !hasCustom || m.custom === null)) builtInCounts.set(m.role, (builtInCounts.get(m.role) ?? 0) + 1);

        const roles = WorkspaceRole.cases().map((role) => ({
            value: role,
            label: WorkspaceRole.label(role),
            description: WorkspaceRole.description(role, withoutBilling),
            permissions: WorkspaceRole.permissions(role)
                .filter((p) => offered.includes(p))
                .map(permission),
            assignable: role !== WorkspaceRole.Owner,
            available: role === WorkspaceRole.Owner || !WorkspaceRole.isStaffRole(role) || hasStaff,
            members: builtInCounts.get(role) ?? 0,
        }));

        const customRoles = ((await workspace.customRoles().get()) as WorkspaceCustomRole[]).map((role) => ({
            value: `custom:${role.id}`,
            id: role.id,
            name: role.name,
            description: role.description ?? null,
            permissions: WorkspacePermission.cases()
                .filter((p) => role.grants(p))
                .map(permission),
            inUse: hasCustom,
            members: customCounts.get(role.id) ?? 0,
        }));

        const notes = ['Everyone in a workspace can view everything in it; a role’s permissions are what it may change.'];
        if (!hasStaff) {
            notes.push('Member and Viewer roles are on Pro and Scale. On this plan, people join as Admins.');
        }
        if (hasCustom && Edition.selfHosted()) {
            notes.push('Custom roles replace the base role’s permissions. If the workspace’s license is removed, people with them become Viewers.');
        } else if (hasCustom) {
            notes.push('Custom roles replace the base role’s permissions. If the workspace leaves Scale, people with them become Viewers.');
        } else {
            notes.push(
                (Edition.selfHosted() ? 'Custom roles need a ServerOS license (Settings › License).' : 'Custom roles are on Scale.') +
                    (customRoles.length === 0 ? '' : ' The ones listed are kept, but not in use: people given them have Viewer access.'),
            );
        }

        const yours = (await workspace.roleOf(context.user)) ?? WorkspaceRole.Viewer;

        return {
            roles,
            customRoles,
            hasStaffRoles: hasStaff,
            hasCustomRoles: hasCustom,
            permissions: offered.map(permission),
            you: {
                role: yours,
                roleLabel: Team.label(yours, await workspace.customRoleOf(context.user)),
                canManageMembers: await context.can(WorkspacePermission.ManageMembers),
            },
            notes,
            url: context.url(Team.PAGE),
        };
    }
}
