/** App\Mcp\Tools\Team\ChangeMemberRole (change_member_role): give someone another role. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Edition } from '@/server/support/Edition';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Team } from './Team';

type Pivot = { getAttribute(key: string): unknown };

export class ChangeMemberRole extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\ChangeMemberRole';

    name(): string {
        return 'change_member_role';
    }

    title(): string {
        return 'Change a member’s role';
    }

    description(): string {
        return (
            'Changes what someone in the workspace may do, by giving them another role: admin, member or viewer, or one of the workspace’s own roles (list_roles shows them and what each can do). The owner’s role can’t be changed, nobody can change their own, and Member and Viewer are on Pro and Scale only. ' +
            'Making someone an Admin lets them change settings and invite or remove people, so check with the person before granting more access. Takes effect at once, including for that member’s own MCP connections. Returns the member as list_members shows them.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({ member: Team.memberSchema(), role: Team.roleSchema() }, ['member', 'role']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMembers;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            member: ['required', Team.reference()],
            role: ['required', 'string', 'max:60'],
        });
        const workspace = context.workspace;
        const member = await Team.member(context, data.member);
        const [role, custom] = await Team.role(workspace, String(data.role));
        const withoutBilling = await Edition.withoutBilling();

        const current = await workspace.roleOf(member);
        if (current === WorkspaceRole.Owner) {
            throw new ToolError('The owner’s role can’t be changed.');
        }
        if (member.is(context.user)) {
            throw new ToolError('You can’t change your own role.');
        }
        if (WorkspaceRole.isStaffRole(role) && !workspace.hasStaffRoles()) {
            throw new ToolError('Member and Viewer roles need a plan. Choose one first.');
        }
        if (!(await workspace.canGrant(context.user, await workspace.permissionsOf(member), withoutBilling))) {
            throw new ToolError(`${member.name} has access you don’t, so you can’t change their role.`);
        }
        if (!(await workspace.canGrant(context.user, Workspace.permissionsFor(role, custom), withoutBilling))) {
            throw new ToolError('You can’t give a role with more access than your own. list_roles shows what each role can do.');
        }

        const customRoles = await Team.customRoles(workspace);
        const before = await Team.memberRow(member, context, customRoles, true);
        const label = Team.label(role, custom);

        const currentCustom = Math.trunc(Number((member.getRelation('pivot') as Pivot).getAttribute('custom_role_id') ?? 0)) || 0;
        const unchanged = current === role && currentCustom === (custom?.id ?? 0);
        if (!unchanged) {
            await workspace.members().updateExistingPivot(member.id, { role, custom_role_id: custom?.id ?? null });
            await context.record('member.role', member.name, null, { role: label });
        } else {
            AuditContext.nothingChanged();
        }

        return {
            member: await Team.memberRow(await Team.member(context, member.id), context, customRoles, true),
            previousRole: before.roleLabel,
            changed: !unchanged,
            note: unchanged ? `${member.name} already has the ${label} role.` : `${member.name} now has the ${label} role.`,
        };
    }
}
