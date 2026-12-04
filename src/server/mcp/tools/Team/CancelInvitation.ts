/** App\Mcp\Tools\Team\CancelInvitation (cancel_invitation): revoke a pending invite. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Team } from './Team';

export class CancelInvitation extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\CancelInvitation';

    name(): string {
        return 'cancel_invitation';
    }

    title(): string {
        return 'Cancel an invite';
    }

    description(): string {
        return 'Cancels a pending invite (Revoke on the Members page): the link in the email stops working. Say which by its id or the email address it was sent to (list_members shows pending invites). To undo, invite them again with invite_member. People who already joined are removed with remove_member instead.';
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({ invitation: Schema.string('The invite: its id, or the email address it was sent to.', null, 255) }, ['invitation']);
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
        const data = await this.validate(args, { invitation: ['required', Team.reference()] });
        const invitation = await Team.invitation(context, data.invitation);

        await invitation.delete();
        await context.record('member.uninvite', invitation.email);

        return {
            cancelled: { id: invitation.id, email: invitation.email },
            note: `Cancelled the invite for ${invitation.email}. Its link no longer works.`,
        };
    }
}
