/**
 * App\Mcp\Tools\Team\Team (app/Mcp/Tools/Team/Team.php): what the team tools share: finding a
 * member, an invite or a role from what the AI app said, and the rows list_members returns.
 */
import { sql } from 'kysely';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { BelongsToMany } from '@/server/orm/relations';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import type { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { Edition } from '@/server/support/Edition';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

type Pivot = { getAttribute(key: string): unknown };
type Fail = (message: string) => void;
type Member = User & { passkeys_count?: number };

const pivotOf = (member: User): Pivot => member.getRelation('pivot') as Pivot;

export const Team = {
    phpClass: 'App\\Mcp\\Tools\\Team\\Team',

    PAGE: '/settings/members',

    ALERT_EMAILS: { all: 'Everything', problems: 'Only problems', none: 'None' } as Record<string, string>,

    members(workspace: Workspace): BelongsToMany<User> {
        return workspace
            .members()
            .withCount('passkeys')
            .orderByRaw(sql`case user_workspace.role when ${'owner'} then 0 when ${'admin'} then 1 when ${'member'} then 2 else 3 end`)
            .orderBy('users.name');
    },

    async member(context: McpContext, reference: unknown): Promise<Member> {
        const ref = typeof reference === 'number' && Number.isInteger(reference) ? String(reference) : (typeof reference === 'string' ? reference : '').trim();
        if (ref === '') {
            throw new ToolError('Say which member: their email address or id (list_members shows them).');
        }

        const workspace = context.workspace;

        if (/^\d+$/.test(ref)) {
            const member = (await Team.members(workspace).whereKey(Number(ref)).first()) as Member | null;
            if (member !== null) return member;
        }
        if (ref.includes('@')) {
            const member = (await Team.members(workspace).whereRaw(sql`lower(users.email) = ${ref.toLowerCase()}`).first()) as Member | null;
            if (member !== null) return member;
        }

        const named = (await Team.members(workspace).whereRaw(sql`lower(users.name) = ${ref.toLowerCase()}`).get()) as Member[];
        if (named.length === 1) return named[0];
        if (named.length > 1) {
            throw new ToolError(`Several members are called “${ref}”: ` + named.map((u) => u.email).join(', ') + '. Use their email address.');
        }

        if (ref.includes('@') && (await workspace.invitations().whereRaw(sql`lower(email) = ${ref.toLowerCase()}`).exists())) {
            throw new ToolError(`${ref} has been invited to ${workspace.name} but hasn’t joined yet. cancel_invitation cancels the invite.`);
        }

        throw new ToolError(`No member “${ref}” in ${workspace.name}. list_members shows who’s in it.`);
    },

    async invitation(context: McpContext, reference: unknown): Promise<WorkspaceInvitation> {
        const ref = typeof reference === 'number' && Number.isInteger(reference) ? String(reference) : (typeof reference === 'string' ? reference : '').trim();
        if (ref === '') {
            throw new ToolError('Say which invite: its id or the email address it was sent to (list_members shows pending invites).');
        }

        const workspace = context.workspace;

        if (/^\d+$/.test(ref)) {
            const invitation = (await workspace.invitations().find(Number(ref))) as WorkspaceInvitation | null;
            if (invitation !== null) return invitation;
        }
        const byEmail = (await workspace.invitations().whereRaw(sql`lower(email) = ${ref.toLowerCase()}`).first()) as WorkspaceInvitation | null;
        if (byEmail !== null) return byEmail;

        if (ref.includes('@') && (await workspace.members().whereRaw(sql`lower(users.email) = ${ref.toLowerCase()}`).exists())) {
            throw new ToolError(`${ref} has already joined ${workspace.name}, so there’s no invite to cancel. remove_member removes people.`);
        }

        throw new ToolError(`No pending invite for “${ref}” in ${workspace.name}. list_members shows pending invites.`);
    },

    async role(workspace: Workspace, value: string): Promise<[WorkspaceRole, WorkspaceCustomRole | null]> {
        value = value.trim();
        const lower = value.toLowerCase();

        for (const role of WorkspaceRole.assignable()) {
            if (lower === role) return [role, null];
        }
        if (lower === WorkspaceRole.Owner) {
            throw new ToolError(
                'The Owner role can’t be given: a workspace has one owner. Pick admin, member or viewer, or one of the workspace’s own roles (list_roles shows them).',
            );
        }

        const noCustom = () => new ToolError(Edition.selfHosted() ? 'Custom roles need a ServerOS license (Settings › License).' : 'Custom roles are on Scale.');
        let custom: WorkspaceCustomRole | null;
        const m = /^custom:(\d+)$/.exec(lower);
        if (m !== null) {
            if (!workspace.hasCustomRoles()) throw noCustom();
            custom = (await workspace.customRoles().find(Number(m[1]))) as WorkspaceCustomRole | null;
            if (custom === null) {
                throw new ToolError('That role no longer exists. list_roles shows the roles there are.');
            }
        } else {
            custom = (await workspace.customRoles().whereRaw(sql`lower(name) = ${lower}`).first()) as WorkspaceCustomRole | null;
            if (custom === null) {
                throw new ToolError('Pick a role: admin, member or viewer, or one of the workspace’s own roles (list_roles shows them).');
            }
            if (!workspace.hasCustomRoles()) throw noCustom();
        }

        return [WorkspaceRole.Viewer, custom];
    },

    label(role: WorkspaceRole, custom: WorkspaceCustomRole | null | undefined): string {
        return custom?.name ?? WorkspaceRole.label(role);
    },

    async customRoles(workspace: Workspace): Promise<Map<number, WorkspaceCustomRole>> {
        if (!workspace.hasCustomRoles()) return new Map();
        return new Map(((await workspace.customRoles().get()) as WorkspaceCustomRole[]).map((role) => [role.id, role]));
    },

    async memberRow(member: Member, context: McpContext, customRoles: Map<number, WorkspaceCustomRole>, canManage: boolean): Promise<Record<string, unknown>> {
        const membership = pivotOf(member);
        const role = WorkspaceRole.tryFrom(String(membership.getAttribute('role') ?? '')) ?? WorkspaceRole.Viewer;
        const customId = membership.getAttribute('custom_role_id');
        const custom = customId === null || customId === undefined ? null : (customRoles.get(Number(customId)) ?? null);
        const passkeys = member.passkeys_count ?? (await member.passkeys().count());
        const twoFactor = member.two_factor_confirmed_at != null || Number(passkeys) > 0;
        const isYou = member.is(context.user);
        const joinedAt = membership.getAttribute('created_at') as { toIso8601String(): string } | null | undefined;

        return {
            id: member.id,
            name: member.name,
            email: member.email,
            role,
            roleLabel: Team.label(role, custom),
            customRole: custom === null ? null : { id: custom.id, name: custom.name },
            twoFactor,
            needsTwoFactor: Boolean(context.workspace.require_two_factor) && !twoFactor,
            joinedAt: joinedAt?.toIso8601String() ?? null,
            isYou,
            canChangeRole: canManage && role !== WorkspaceRole.Owner && !isYou,
            canRemove: canManage && role !== WorkspaceRole.Owner,
        };
    },

    async invitationRow(invitation: WorkspaceInvitation, customRoles: Map<number, WorkspaceCustomRole>): Promise<Record<string, unknown>> {
        const custom = invitation.custom_role_id == null ? null : (customRoles.get(invitation.custom_role_id) ?? null);

        return {
            id: invitation.id,
            email: invitation.email,
            role: invitation.role,
            roleLabel: Team.label(invitation.role, custom),
            customRole: custom === null ? null : { id: custom.id, name: custom.name },
            invitedBy: await invitation.inviterName(),
            sentAt: (invitation.updated_at ?? invitation.created_at)?.toIso8601String() ?? null,
            expiresAt: invitation.expires_at.toIso8601String(),
            expired: invitation.isExpired(),
        };
    },

    async notifications(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const member = (await workspace.members().withPivot('alert_emails', 'weekly_summary').whereKey(context.user.id).first()) as User | null;
        const membership = member === null ? null : pivotOf(member);
        const alertEmails = String(membership?.getAttribute('alert_emails') ?? 'all');
        const role = membership?.getAttribute('role') ?? null;
        const getsAlerts = role === WorkspaceRole.Owner || role === WorkspaceRole.Admin;
        const workspaceEmails = Boolean(workspace.alert_email ?? true);
        const weekly = membership?.getAttribute('weekly_summary');

        return {
            alertEmails,
            alertEmailsLabel: Team.ALERT_EMAILS[alertEmails] ?? alertEmails,
            weeklySummary: weekly === null || weekly === undefined ? true : Boolean(Number(weekly)),
            getsAlerts,
            workspaceSendsAlertEmails: workspaceEmails,
            notes: [
                getsAlerts
                    ? '“Only problems” skips the “it’s back” and “good news” emails. The workspace webhook still gets everything.'
                    : 'Alerts go to owners and admins; ask one to change your role if you need them.',
                getsAlerts && !workspaceEmails ? 'Alert emails are turned off for the whole workspace, so none are sent whatever is chosen here.' : null,
                'The weekly summary arrives on Monday morning: uptime, incidents, deploys, backups, and what needs attention.',
            ].filter((note): note is string => note !== null),
            url: context.url('/settings/profile'),
        };
    },

    reference() {
        return (attribute: string, value: unknown, fail: Fail): void => {
            if (!(typeof value === 'string' && value.trim() !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an email address or an id.`);
            }
        };
    },

    memberSchema(description = 'The member: their email address or user id (as list_members shows). A name works when only one member has it.'): JsonSchema {
        return Schema.string(description, null, 255);
    },

    roleSchema(): JsonSchema {
        return Schema.string(
            'The role: admin, member or viewer, or one of the workspace’s own roles (Scale) by its name or as custom:<id>. list_roles shows them and what each can do. The owner role can’t be given.',
            null,
            60,
        );
    },

    search(query: BelongsToMany<User>, search: string | null | undefined): void {
        const term = String(search ?? '').trim();
        if (term === '') return;
        const like = '%' + term.toLowerCase() + '%';
        query.where((q) => q.whereRaw(sql`lower(users.name) like ${like}`).orWhereRaw(sql`lower(users.email) like ${like}`));
    },
};
