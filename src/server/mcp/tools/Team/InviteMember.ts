/** App\Mcp\Tools\Team\InviteMember (invite_member): invite someone by email with a role. */
import { sql } from 'kysely';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceInvitationSent } from '@/server/notifications/WorkspaceInvitationSent';
import { Edition } from '@/server/support/Edition';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Team } from './Team';

const PER_MINUTE = 20;

export class InviteMember extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\InviteMember';

    name(): string {
        return 'invite_member';
    }

    title(): string {
        return 'Invite someone';
    }

    description(): string {
        return (
            'Invites someone to the workspace by email: ServerOS emails them a link to join (it expires after 7 days), and they get the role when they accept, once they’ve signed in or signed up with that address. ' +
            'Inviting an address that already has a pending invite refreshes its link and role and emails it again. `role` is admin, member or viewer, or one of the workspace’s own roles on Scale (list_roles shows them and what each can do); Member and Viewer are on Pro and Scale, so on Essential people can only be invited as Admins. People already in the workspace can’t be invited. ' +
            'An admin can change settings and invite or remove people, so check the email address and role with the person first. Returns the pending invite; the link itself is only in the email.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object(
            {
                email: Schema.string('Their email address.', null, 255),
                role: Team.roleSchema(),
            },
            ['email', 'role'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMembers;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        if (typeof args.email === 'string') {
            args = { ...args, email: args.email.trim().toLowerCase() };
        }
        const data = await this.validate(args, {
            email: ['required', 'string', 'email', 'max:255'],
            role: ['required', 'string', 'max:60'],
        });
        const workspace = context.workspace;
        const [role, custom] = await Team.role(workspace, String(data.role));

        const problems: string[] = [];
        if (WorkspaceRole.isStaffRole(role) && !workspace.hasStaffRoles()) {
            problems.push('Member and Viewer roles are on Pro and Scale. Invite them as an Admin, or upgrade.');
        } else if (!(await workspace.canGrant(context.user, Workspace.permissionsFor(role, custom), await Edition.withoutBilling()))) {
            problems.push('You can’t give a role with more access than your own. list_roles shows what each role can do.');
        }
        if (await workspace.members().whereRaw(sql`lower(users.email) = ${String(data.email)}`).exists()) {
            problems.push('They’re already in this workspace.');
        }
        if (problems.length > 0) {
            throw new ToolError(problems.join(' '));
        }

        const key = `mcp:invite:${workspace.id}:${context.user.id}`;
        if (await RateLimiter.tooManyAttempts(key, PER_MINUTE)) {
            throw new ToolError(`That’s a lot of invites in a minute. Wait ${Math.max(1, await RateLimiter.availableIn(key))} seconds and try again.`);
        }
        await RateLimiter.hit(key, 60);

        const invitation = (await workspace.invitations().firstOrNew({ email: data.email })) as WorkspaceInvitation;
        const resent = invitation.exists;
        invitation.role = role;
        invitation.custom_role_id = custom?.id ?? null;
        invitation.sentBy(context.user);
        const plainToken = invitation.refreshToken();
        await invitation.save();

        await context.record('member.invite', invitation.email, null, { role: custom?.name ?? invitation.role });

        await Notification.route('mail', invitation.email).notify(new WorkspaceInvitationSent(invitation, plainToken));

        invitation.setRelation('inviter', context.user);
        const label = Team.label(role, custom);

        return {
            invitation: await Team.invitationRow(invitation, await Team.customRoles(workspace)),
            resent,
            note:
                (resent ? `Sent the invite to ${invitation.email} again, with a new link` : `Invite sent to ${invitation.email}`) +
                `. They’ll join as ${label} when they accept; the link expires in ${WorkspaceInvitation.EXPIRES_AFTER_DAYS} days. cancel_invitation cancels it.`,
            url: context.url(Team.PAGE),
        };
    }
}
