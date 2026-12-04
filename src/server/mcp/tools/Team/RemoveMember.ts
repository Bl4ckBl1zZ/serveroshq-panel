/** App\Mcp\Tools\Team\RemoveMember (remove_member): remove someone, or leave. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { McpToken } from '@/server/models/McpToken';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Edition } from '@/server/support/Edition';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Team } from './Team';

export class RemoveMember extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\RemoveMember';

    name(): string {
        return 'remove_member';
    }

    title(): string {
        return 'Remove a member';
    }

    description(): string {
        return (
            'Removes someone from the workspace: they lose access at once, and their API keys and MCP connections for it stop working. Nothing they did is undone, and their account stays (they may be in other workspaces). The owner can’t be removed. If it’s you, you leave the workspace and this connection stops working. ' +
            'To bring them back, invite them again with invite_member. Ask the person first, then pass confirm set to the member’s email address exactly (list_members shows it).'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({ member: Team.memberSchema(), confirm: Schema.confirm('the member’s email address') }, ['member', 'confirm']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMembers;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            member: ['required', Team.reference()],
            confirm: ['nullable', 'string', 'max:255'],
        });
        const workspace = context.workspace;
        const member = await Team.member(context, data.member);
        const leaving = member.is(context.user);

        if ((await workspace.roleOf(member)) === WorkspaceRole.Owner) {
            throw new ToolError(leaving ? 'Owners can’t leave their own workspace.' : 'The owner can’t be removed.');
        }
        if (!leaving && !(await workspace.canGrant(context.user, await workspace.permissionsOf(member), await Edition.withoutBilling()))) {
            throw new ToolError(`${member.name} has access you don’t, so you can’t remove them.`);
        }

        const given = String(data.confirm ?? '').trim();
        if (given === '') {
            throw new ToolError(
                `This can’t be undone. Check with the person first, then call again with confirm set to the member’s email address exactly: “${member.email}”.`,
            );
        }
        if (given.toLowerCase() !== member.email.toLowerCase()) {
            throw new ToolError(`confirm doesn’t match. It must be the member’s email address exactly: “${member.email}”. Nothing was changed.`);
        }

        await workspace.members().detach(member.id);
        await McpToken.revokeFor(workspace, member);
        await WorkspaceJoinRequest.blockReturn(workspace, member, context.user);
        await context.record(leaving ? 'member.leave' : 'member.remove', member.name);

        return {
            removed: { id: member.id, name: member.name, email: member.email },
            left: leaving,
            note: leaving
                ? `You’ve left ${workspace.name}. This connection no longer works; someone who manages members has to invite you again for you to come back.`
                : `${member.name} was removed from ${workspace.name}. invite_member invites them again.`,
        };
    }
}
