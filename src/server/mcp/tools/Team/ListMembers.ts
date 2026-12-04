/** App\Mcp\Tools\Team\ListMembers (list_members): the people in the workspace and the pending invites. */
import { sql } from 'kysely';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { User } from '@/server/models/User';
import type { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Tool } from '../../Tool';
import { Team } from './Team';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

export class ListMembers extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\ListMembers';

    name(): string {
        return 'list_members';
    }

    title(): string {
        return 'List members and invites';
    }

    description(): string {
        return (
            'Lists the people in the workspace as the Members page does: owner first, then admins, members and viewers, each by name. For each: id, name, email, `role` (owner, admin, member or viewer: the base role) and `roleLabel` (what the page shows, which is the custom role’s name for someone given one of the workspace’s own roles on Scale), when they joined, `twoFactor` (an authenticator app or a passkey is set up) and `needsTwoFactor` (the workspace requires two-factor sign-in and they haven’t set it up, so they’re locked out until they do), whether it’s you, and whether you may change their role or remove them. ' +
            'Also the pending invites (email, role, who sent it, when it expires and whether it already has). Use `search` to filter by name or email. To change someone’s role use change_member_role; to remove someone, remove_member; to invite, invite_member; list_roles explains the roles.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            search: Schema.string('Only people whose name or email contains this (any case).', null, 255),
            limit: Schema.integer(`Most members to return (default ${DEFAULT_LIMIT}).`, 1, MAX_LIMIT),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            search: ['nullable', 'string', 'max:255'],
            limit: ['nullable', 'integer', 'min:1', `max:${MAX_LIMIT}`],
        });
        const workspace = context.workspace;
        const limit = Math.trunc(Number(data.limit ?? DEFAULT_LIMIT));
        const customRoles = await Team.customRoles(workspace);
        const canManage = await context.can(WorkspacePermission.ManageMembers);

        const counting = Team.members(workspace);
        Team.search(counting, data.search as string | null | undefined);
        const total = await counting.count();
        const query = Team.members(workspace);
        Team.search(query, data.search as string | null | undefined);
        const members = [];
        for (const member of (await query.limit(limit).get()) as User[]) {
            members.push(await Team.memberRow(member, context, customRoles, canManage));
        }

        const invites = workspace.invitations().with({ inviter: (q) => q.select('id', 'name') }).latest().latest('id');
        const search = String(data.search ?? '').trim();
        if (search !== '') {
            invites.whereRaw(sql`lower(email) like ${'%' + search.toLowerCase() + '%'}`);
        }
        const invitations = [];
        for (const invitation of (await invites.limit(MAX_LIMIT).get()) as WorkspaceInvitation[]) {
            invitations.push(await Team.invitationRow(invitation, customRoles));
        }

        const withoutTwoFactor = await workspace.members().whereNull('users.two_factor_confirmed_at').doesntHave('passkeys').count();

        return {
            workspace: workspace.name,
            members,
            total,
            truncated: total > members.length,
            invitations,
            requireTwoFactor: workspace.require_two_factor,
            withoutTwoFactor,
            canManageMembers: canManage,
            url: context.url(Team.PAGE),
        };
    }
}
