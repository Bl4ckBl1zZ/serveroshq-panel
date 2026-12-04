/** tests/Feature/Mcp/TeamToolsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { AnonymousNotifiable } from '@/server/notifications/Notification';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceInvitationSent } from '@/server/notifications/WorkspaceInvitationSent';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest, Storage, matchArray } from '@tests/harness';

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\TeamTools'] });
});

const TEAM_TOOLS_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

type Row = Record<string, unknown>;
type Data = Record<string, unknown>;

async function teamToolsJoin(workspace: Workspace, role: string, attributes: Record<string, unknown> = {}, custom: WorkspaceCustomRole | null = null): Promise<User> {
    const user = await UserFactory.new().create(attributes);
    await workspace.members().attach(user.id, { role, custom_role_id: custom?.id ?? null });

    return user;
}

async function teamToolsActivity(workspace: Workspace): Promise<Activity | null> {
    return (await Activity.query().where('workspace_id', workspace.id).latest('id').first()) as Activity | null;
}

function teamToolsImages(): void {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                return host.includes('internal') ? [] : ['93.184.215.14'];
            }
        })(),
    );
    Http.fake({
        'https://cdn.example.com/logo.png': Http.response(Buffer.from(TEAM_TOOLS_PNG, 'base64'), 200, { 'Content-Type': 'image/png' }),
        'https://cdn.example.com/logo.svg': Http.response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 200, { 'Content-Type': 'image/svg+xml' }),
    });
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function customRole(workspace: Workspace, attributes: Record<string, unknown>): Promise<WorkspaceCustomRole> {
    return (await workspace.customRoles().create(attributes)) as WorkspaceCustomRole;
}

const sorted = (values: unknown[]) => [...values].map(String).sort();
const data = (result: { data: unknown }) => result.data as Data;
const rows = (value: unknown) => value as Row[];
const pluck = (list: unknown, key: string) => rows(list).map((row) => row[key]);
const keyBy = (list: unknown, key: string) => Object.fromEntries(rows(list).map((row) => [String(row[key]), row]));

test('tools are listed by what the connection and role allow', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const names = async (key: string) => pluck((await mcpRequest(workspace, key, 'tools/list')).json('result.tools'), 'name');

    const all = ['list_members', 'list_roles', 'invite_member', 'cancel_invitation', 'change_member_role', 'remove_member', 'update_workspace', 'get_my_notifications', 'update_my_notifications'];
    expect(sorted(await names(await mcpKey(workspace)))).toEqual(sorted(all));
    expect(sorted(await names(await mcpKey(workspace, await teamToolsJoin(workspace, 'admin'))))).toEqual(sorted(all));
    expect(sorted(await names(await mcpKey(workspace, await teamToolsJoin(workspace, 'member'))))).toEqual(sorted(['list_members', 'list_roles', 'get_my_notifications', 'update_my_notifications']));
    expect(sorted(await names(await mcpKey(workspace, await teamToolsJoin(workspace, 'viewer'))))).toEqual(sorted(['list_members', 'list_roles', 'get_my_notifications', 'update_my_notifications']));
    expect(sorted(await names(await mcpKey(workspace, null, [Scopes.READ])))).toEqual(sorted(['list_members', 'list_roles', 'get_my_notifications']));

    const tools = keyBy((await mcpRequest(workspace, await mcpKey(workspace), 'tools/list')).json('result.tools'), 'name') as Record<string, { annotations: Row; inputSchema: { required: string[]; properties: Row } }>;
    expect(tools.remove_member.annotations.destructiveHint).toBe(true);
    expect(tools.remove_member.inputSchema.required).toEqual(['member', 'confirm']);
    expect(tools.list_members.annotations.readOnlyHint).toBe(true);
    expect(tools.invite_member.annotations.readOnlyHint).toBe(false);
    expect(tools.invite_member.annotations.idempotentHint).toBe(false);
    expect(tools.update_workspace.annotations.openWorldHint).toBe(true);
    expect(tools.update_workspace.inputSchema.properties).not.toHaveProperty('slug');
});

test('a custom role that grants managing members can use the member tools', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const role = await customRole(workspace, { name: 'People ops', permissions: [WorkspacePermission.ManageMembers] });
    const sam = await teamToolsJoin(workspace, 'viewer', {}, role);
    const names = pluck((await mcpRequest(workspace, await mcpKey(workspace, sam), 'tools/list')).json('result.tools'), 'name');

    expect(names).toEqual(expect.arrayContaining(['invite_member', 'change_member_role', 'remove_member', 'cancel_invitation']));
    expect(names).not.toContain('update_workspace');

    await workspace.forceFill({ plan: Plan.Pro }).save();
    expect(pluck((await mcpRequest(workspace, await mcpKey(workspace, sam), 'tools/list')).json('result.tools'), 'name')).not.toContain('invite_member');
});

test('list_members lists members by role, then invites, as the Members page does', async () => {
    const owner = await UserFactory.new().withTwoFactor().create({ name: 'Olive', email: 'olive@example.com' });
    const workspace = await WorkspaceFactory.new().for(owner, 'owner').create({ name: 'Acme' });
    await teamToolsJoin(workspace, 'viewer', { name: 'Vera', email: 'vera@example.com' });
    await teamToolsJoin(workspace, 'admin', { name: 'Ada', email: 'ada@example.com' });
    await teamToolsJoin(workspace, 'member', { name: 'Bea', email: 'bea@example.com' });
    await teamToolsJoin(workspace, 'admin', { name: 'Abe', email: 'abe@example.com' });
    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'new@example.com', role: 'viewer', invited_by: owner.id });
    await WorkspaceInvitationFactory.new().for(workspace).expired().create({ email: 'old@example.com', role: 'admin' });
    await WorkspaceInvitationFactory.new().create({ email: 'elsewhere@example.com' });

    const result = await mcpCall(workspace, await mcpKey(workspace), 'list_members');
    expect(result.error).toBe(false);
    const d = data(result);

    const members = rows(d.members);
    expect(pluck(members, 'name')).toEqual(['Olive', 'Abe', 'Ada', 'Bea', 'Vera']);
    expect(d.total).toBe(5);
    expect(d.truncated).toBe(false);
    expect(d.canManageMembers).toBe(true);
    expect(d.url).toBe(workspace.url() + '/settings/members');
    expect(members[0]).toMatchObject({
        name: 'Olive',
        email: 'olive@example.com',
        role: 'owner',
        roleLabel: 'Owner',
        customRole: null,
        twoFactor: true,
        needsTwoFactor: false,
        isYou: true,
        canChangeRole: false,
        canRemove: false,
    });
    expect(typeof members[0].joinedAt).toBe('string');
    expect(members[4]).toMatchObject({ name: 'Vera', role: 'viewer', roleLabel: 'Viewer', twoFactor: false, isYou: false, canChangeRole: true, canRemove: true });

    const invites = keyBy(d.invitations, 'email');
    expect(sorted(Object.keys(invites))).toEqual(sorted(['new@example.com', 'old@example.com']));
    expect(invites['new@example.com']).toMatchObject({ role: 'viewer', roleLabel: 'Viewer', invitedBy: 'Olive', expired: false });
    expect(invites['old@example.com']).toMatchObject({ role: 'admin', roleLabel: 'Admin', expired: true });
    expect(result.text).not.toContain('token');

    const found = data(await mcpCall(workspace, await mcpKey(workspace), 'list_members', { search: 'AD' }));
    expect(pluck(found.members, 'name')).toEqual(['Ada']);
    expect(found.invitations).toEqual([]);
    const limited = data(await mcpCall(workspace, await mcpKey(workspace), 'list_members', { limit: 2 }));
    expect(limited.members).toHaveLength(2);
    expect(limited.total).toBe(5);
    expect(limited.truncated).toBe(true);
    expect((await mcpCall(workspace, await mcpKey(workspace), 'list_members', { limit: 0 })).text).toContain('Invalid arguments');
});

test('list_members shows two-factor as the Members page does when the workspace requires it', async () => {
    const owner = await UserFactory.new().withTwoFactor().create();
    const workspace = await WorkspaceFactory.new().for(owner, 'owner').create();
    await workspace.forceFill({ require_two_factor: true }).save();
    await teamToolsJoin(workspace, 'admin', { name: 'Ada' });
    await (await teamToolsJoin(workspace, 'member', { name: 'Bea' })).forceFill({ two_factor_confirmed_at: now() }).save();

    const d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_members'));
    const members = keyBy(d.members, 'name');

    expect(d.requireTwoFactor).toBe(true);
    expect(d.withoutTwoFactor).toBe(1);
    expect(members.Ada).toMatchObject({ twoFactor: false, needsTwoFactor: true });
    expect(members.Bea).toMatchObject({ twoFactor: true, needsTwoFactor: false });
});

test('list_members shows custom role names on Scale, and the base role off it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const role = await customRole(workspace, { name: 'Billing manager', permissions: ['manage-billing'] });
    await teamToolsJoin(workspace, 'viewer', { name: 'Sam' }, role);
    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'kim@example.com', role: 'viewer', custom_role_id: role.id });

    let d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_members'));
    const sam = rows(d.members).find((m) => m.name === 'Sam');
    matchArray(sam, { role: 'viewer', roleLabel: 'Billing manager', customRole: { id: role.id, name: 'Billing manager' } });
    matchArray(rows(d.invitations)[0], { roleLabel: 'Billing manager', customRole: { id: role.id, name: 'Billing manager' } });

    await workspace.forceFill({ plan: Plan.Pro }).save();
    d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_members'));
    expect(rows(d.members).find((m) => m.name === 'Sam')).toMatchObject({ roleLabel: 'Viewer', customRole: null });
    expect(rows(d.invitations)[0].roleLabel).toBe('Viewer');
});

test('viewers can list members but may not change anything', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await teamToolsJoin(workspace, 'viewer');
    const member = await teamToolsJoin(workspace, 'member');
    const key = await mcpKey(workspace, viewer);

    const d = data(await mcpCall(workspace, key, 'list_members'));
    expect(d.canManageMembers).toBe(false);
    expect(rows(d.members).every((m) => !m.canChangeRole && !m.canRemove)).toBe(true);

    expect((await mcpCall(workspace, key, 'change_member_role', { member: member.email, role: 'admin' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, key, 'remove_member', { member: member.email, confirm: member.email })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'sam@example.com', role: 'viewer' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, key, 'update_workspace', { name: 'Hijacked' })).text).toContain('doesn’t allow that');
    expect(await workspace.roleOf(member)).toBe('member');
    expect((await workspace.fresh())!.name).not.toBe('Hijacked');
    expect(await workspace.invitations().count()).toBe(0);
});

test('list_roles explains the built-in roles and what the plan offers', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await teamToolsJoin(workspace, 'admin');
    await teamToolsJoin(workspace, 'viewer');
    await teamToolsJoin(workspace, 'viewer');

    let d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_roles'));
    let roles = keyBy(d.roles, 'value');

    expect(Object.keys(roles)).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect(roles.owner).toMatchObject({ label: 'Owner', description: 'Full access, including billing.', assignable: false, available: true, members: 1 });
    expect(pluck(roles.owner.permissions, 'value')).toEqual(['manage-billing', 'manage-settings', 'manage-members', 'manage-machines']);
    expect(pluck(roles.admin.permissions, 'value')).toEqual(['manage-settings', 'manage-members', 'manage-machines']);
    expect(roles.member.permissions).toEqual([{ value: 'manage-machines', label: 'Connect and manage machines' }]);
    expect(roles.viewer).toMatchObject({ description: 'Read-only access.', permissions: [], available: true, members: 2 });
    expect(d.hasStaffRoles).toBe(true);
    expect(d.hasCustomRoles).toBe(false);
    expect(d.customRoles).toEqual([]);
    expect(d.you).toEqual({ role: 'owner', roleLabel: 'Owner', canManageMembers: true });
    expect(d.permissions).toHaveLength(4);

    const essential = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    d = data(await mcpCall(essential, await mcpKey(essential), 'list_roles'));
    roles = keyBy(d.roles, 'value');
    expect(roles.admin.available).toBe(true);
    expect(roles.member.available).toBe(false);
    expect(roles.viewer.available).toBe(false);
    expect(d.hasStaffRoles).toBe(false);
    expect((d.notes as string[]).join(' ')).toContain('Member and Viewer roles are on Pro and Scale');
});

test('list_roles lists the workspace’s own roles, and says when the plan no longer uses them', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const ops = await customRole(workspace, { name: 'Ops', description: 'Runs the servers', permissions: ['manage-machines', 'manage-settings'] });
    await customRole(workspace, { name: 'Auditor', permissions: [] });
    await teamToolsJoin(workspace, 'viewer', {}, ops);
    await teamToolsJoin(workspace, 'viewer', {}, ops);
    await teamToolsJoin(workspace, 'viewer');

    let d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_roles'));
    const custom = keyBy(d.customRoles, 'name');
    expect(d.hasCustomRoles).toBe(true);
    expect(Object.keys(custom)).toEqual(['Auditor', 'Ops']);
    expect(custom.Ops).toMatchObject({ value: `custom:${ops.id}`, id: ops.id, description: 'Runs the servers', inUse: true, members: 2 });
    expect(pluck(custom.Ops.permissions, 'value')).toEqual(['manage-settings', 'manage-machines']);
    expect(custom.Auditor).toMatchObject({ permissions: [], members: 0 });
    expect(rows(d.roles).find((r) => r.value === 'viewer')!.members).toBe(1);

    await workspace.forceFill({ plan: Plan.Pro }).save();
    d = data(await mcpCall(workspace, await mcpKey(workspace), 'list_roles'));
    expect(d.hasCustomRoles).toBe(false);
    expect(rows(d.customRoles).every((r) => r.inUse === false)).toBe(true);
    expect(rows(d.roles).find((r) => r.value === 'viewer')!.members).toBe(3);
    expect((d.notes as string[]).join(' ')).toContain('Custom roles are on Scale');
});

test('invite_member invites by email with a role, sends the email and records it', async () => {
    const fake = Notification.fake();
    const workspace = await WorkspaceFactory.new().create({ name: 'Northwind' });
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'invite_member', { email: ' Sam@Example.com ', role: 'Viewer' });
    expect(result.error).toBe(false);

    const invitation = (await workspace.invitations().sole()) as WorkspaceInvitation;
    const owner = await ownerOf(workspace);
    expect(invitation.email).toBe('sam@example.com');
    expect(invitation.role).toBe('viewer');
    expect(invitation.custom_role_id).toBeNull();
    expect((await invitation.inviter().first())!.is(owner)).toBe(true);
    expect(data(result).invitation).toMatchObject({ id: invitation.id, email: 'sam@example.com', role: 'viewer', roleLabel: 'Viewer', invitedBy: owner.name, expired: false });
    expect(data(result).resent).toBe(false);
    expect(data(result).note).toContain('Invite sent to sam@example.com');

    let plainToken: string | null = null;
    for (const notification of fake.sent(new AnonymousNotifiable(), WorkspaceInvitationSent, (_n, _c, notifiable) => (notifiable as AnonymousNotifiable).routes.mail === 'sam@example.com')) {
        const mail = await notification.toMail();
        if (mail.subjectValue === 'Join Northwind on ServerOS' && ((await WorkspaceInvitation.findByToken(notification.plainToken))?.is(invitation) ?? false)) {
            plainToken = notification.plainToken;
        }
    }
    expect(plainToken, 'The expected [App\\Notifications\\WorkspaceInvitationSent] notification was not sent.').not.toBeNull();
    expect(result.text).not.toContain(plainToken);
    expect(result.text).not.toContain(invitation.token);

    const activity = (await teamToolsActivity(workspace))!;
    expect(activity.action).toBe('member.invite');
    expect(activity.subject).toBe('sam@example.com');
    expect(activity.user_id).toBe(workspace.owner_id);
    expect(activity.meta).toMatchObject({ role: 'viewer', via: 'mcp' });
});

test('inviting the same email again refreshes the invite and sends it again', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    await mcpCall(workspace, key, 'invite_member', { email: 'sam@example.com', role: 'viewer' });
    const first = (await workspace.invitations().sole()) as WorkspaceInvitation;
    await first.forceFill({ expires_at: now().addDays(1) }).save();

    const result = await mcpCall(workspace, key, 'invite_member', { email: 'SAM@example.com', role: 'admin' });
    const invitation = (await workspace.invitations().sole()) as WorkspaceInvitation;

    expect(data(result).resent).toBe(true);
    expect(data(result).note).toContain('again');
    expect(invitation.id).toBe(first.id);
    expect(invitation.token).not.toBe(first.token);
    expect(invitation.role).toBe('admin');
    expect(invitation.expires_at.isAfter(now().addDays(6))).toBe(true);
    Notification.assertSentOnDemandTimes(WorkspaceInvitationSent, 2);
});

test('invite_member follows the plan’s role rules and refuses existing members', async () => {
    Notification.fake();
    const essential = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const key = await mcpKey(essential);
    const owner = await ownerOf(essential);

    expect((await mcpCall(essential, key, 'invite_member', { email: 'sam@example.com', role: 'member' })).text).toContain(
        'Member and Viewer roles are on Pro and Scale. Invite them as an Admin, or upgrade.',
    );
    expect((await mcpCall(essential, key, 'invite_member', { email: 'sam@example.com', role: 'viewer' })).error).toBe(true);
    expect(await essential.invitations().count()).toBe(0);

    expect((await mcpCall(essential, key, 'invite_member', { email: 'sam@example.com', role: 'admin' })).error).toBe(false);
    expect(((await essential.invitations().sole()) as WorkspaceInvitation).role).toBe('admin');

    const result = await mcpCall(essential, key, 'invite_member', { email: owner.email.toUpperCase(), role: 'admin' });
    expect(result.text).toContain('They’re already in this workspace.');

    const both = (await mcpCall(essential, key, 'invite_member', { email: owner.email, role: 'viewer' })).text;
    expect(both).toContain('Member and Viewer roles');
    expect(both).toContain('already in this workspace');

    Notification.assertSentOnDemandTimes(WorkspaceInvitationSent, 1);
});

test('invite_member checks its arguments', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'invite_member', { email: 'not-an-email', role: 'viewer' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'invite_member', { role: 'viewer' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'sam@example.com' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'sam@example.com', role: 'owner' })).text).toContain('The Owner role can’t be given');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'sam@example.com', role: 'superuser' })).text).toContain('Pick a role');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'a'.repeat(250) + '@example.com', role: 'admin' })).error).toBe(true);
    expect(await workspace.invitations().count()).toBe(0);
    Notification.assertNothingSent();
});

test('invite_member gives custom roles on Scale only, and only this workspace’s', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const role = await customRole(workspace, { name: 'Billing manager', permissions: ['manage-billing'] });
    const other = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const theirs = await customRole(other, { name: 'Theirs', permissions: ['manage-machines'] });
    const key = await mcpKey(workspace);

    const byName = await mcpCall(workspace, key, 'invite_member', { email: 'kim@example.com', role: 'billing MANAGER' });
    expect(byName.error).toBe(false);
    expect(data(byName).invitation).toMatchObject({ role: 'viewer', roleLabel: 'Billing manager' });
    expect(((await WorkspaceInvitation.query().where('email', 'kim@example.com').sole()) as WorkspaceInvitation).custom_role_id).toBe(role.id);
    expect(((await teamToolsActivity(workspace))!.meta as Row).role).toBe('Billing manager');

    const byId = await mcpCall(workspace, key, 'invite_member', { email: 'lee@example.com', role: `custom:${role.id}` });
    expect(byId.error).toBe(false);
    expect(((await WorkspaceInvitation.query().where('email', 'lee@example.com').sole()) as WorkspaceInvitation).custom_role_id).toBe(role.id);

    expect((await mcpCall(workspace, key, 'invite_member', { email: 'max@example.com', role: `custom:${theirs.id}` })).text).toContain('That role no longer exists');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'max@example.com', role: 'Theirs' })).text).toContain('Pick a role');

    await workspace.forceFill({ plan: Plan.Pro }).save();
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'max@example.com', role: `custom:${role.id}` })).text).toContain('Custom roles are on Scale.');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'max@example.com', role: 'Billing manager' })).text).toContain('Custom roles are on Scale.');
    expect(await WorkspaceInvitation.query().where('email', 'max@example.com').exists()).toBe(false);
});

test('invite_member is limited to 20 invites a minute', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    for (let i = 1; i <= 20; i++) {
        expect((await mcpCall(workspace, key, 'invite_member', { email: `p${i}@example.com`, role: 'viewer' })).error).toBe(false);
    }
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'p21@example.com', role: 'viewer' })).text).toContain('a lot of invites');
    expect(await workspace.invitations().count()).toBe(20);
});

test('read-only connections cannot invite', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();

    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'invite_member', { email: 'sam@example.com', role: 'viewer' })).text).toContain('read-only');
    expect(await workspace.invitations().count()).toBe(0);
});

test('cancel_invitation revokes an invite by id or email, only in this workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const first = await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'sam@example.com' });
    const second = await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'kim@example.com' });
    const elsewhere = await WorkspaceInvitationFactory.new().create({ email: 'lee@example.com' });
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'cancel_invitation', { invitation: String(first.id) });
    expect(result.error).toBe(false);
    expect(data(result).cancelled).toEqual({ id: first.id, email: 'sam@example.com' });
    expect(await WorkspaceInvitation.find(first.id)).toBeNull();
    const activity = (await teamToolsActivity(workspace))!;
    expect(activity.action).toBe('member.uninvite');
    expect(activity.subject).toBe('sam@example.com');
    expect((activity.meta as Row).via).toBe('mcp');

    expect((await mcpCall(workspace, key, 'cancel_invitation', { invitation: 'KIM@example.com' })).error).toBe(false);
    expect(await WorkspaceInvitation.find(second.id)).toBeNull();

    expect((await mcpCall(workspace, key, 'cancel_invitation', { invitation: elsewhere.id })).text).toContain('No pending invite');
    expect((await mcpCall(workspace, key, 'cancel_invitation', { invitation: 'lee@example.com' })).text).toContain('No pending invite');
    expect(await WorkspaceInvitation.find(elsewhere.id)).not.toBeNull();

    expect((await mcpCall(workspace, key, 'cancel_invitation', { invitation: (await ownerOf(workspace)).email })).text).toContain('already joined');
    expect((await mcpCall(workspace, key, 'cancel_invitation', {})).text).toContain('Invalid arguments');
});

test('members cannot cancel invites', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const invitation = await WorkspaceInvitationFactory.new().for(workspace).create();

    expect((await mcpCall(workspace, await mcpKey(workspace, await teamToolsJoin(workspace, 'member')), 'cancel_invitation', { invitation: invitation.id })).text).toContain(
        'doesn’t allow that',
    );
    expect(await WorkspaceInvitation.find(invitation.id)).not.toBeNull();
});

test('change_member_role changes a member’s role and records it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await teamToolsJoin(workspace, 'admin');
    const member = await teamToolsJoin(workspace, 'member', { name: 'Bea', email: 'bea@example.com' });
    const key = await mcpKey(workspace, admin);

    const result = await mcpCall(workspace, key, 'change_member_role', { member: 'BEA@example.com', role: 'viewer' });
    expect(result.error).toBe(false);
    expect(data(result).member).toMatchObject({ id: member.id, role: 'viewer', roleLabel: 'Viewer' });
    expect(data(result).previousRole).toBe('Member');
    expect(data(result).changed).toBe(true);
    expect(data(result).note).toBe('Bea now has the Viewer role.');
    expect(await workspace.roleOf(member)).toBe('viewer');

    const activity = (await teamToolsActivity(workspace))!;
    expect(activity.action).toBe('member.role');
    expect(activity.subject).toBe('Bea');
    expect(activity.user_id).toBe(admin.id);
    expect(activity.meta).toMatchObject({ role: 'Viewer', via: 'mcp' });

    expect((data(await mcpCall(workspace, key, 'change_member_role', { member: member.id, role: 'admin' })).member as Row).role).toBe('admin');
    expect((data(await mcpCall(workspace, key, 'change_member_role', { member: 'bea', role: 'member' })).member as Row).role).toBe('member');
    const count = await Activity.query().where('action', 'member.role').count();
    const again = await mcpCall(workspace, key, 'change_member_role', { member: 'bea@example.com', role: 'member' });
    expect(data(again).changed).toBe(false);
    expect(data(again).note).toContain('already has');
    expect(await Activity.query().where('action', 'member.role').count()).toBe(count);
});

test('change_member_role protects the owner and your own role', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await teamToolsJoin(workspace, 'admin');
    const key = await mcpKey(workspace, admin);
    const owner = await ownerOf(workspace);

    expect((await mcpCall(workspace, key, 'change_member_role', { member: owner.email, role: 'viewer' })).text).toContain('The owner’s role can’t be changed.');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: admin.email, role: 'viewer' })).text).toContain('You can’t change your own role.');
    expect((await mcpCall(workspace, await mcpKey(workspace), 'change_member_role', { member: admin.email, role: 'owner' })).text).toContain('The Owner role can’t be given');
    expect(await workspace.roleOf(owner)).toBe('owner');
    expect(await workspace.roleOf(admin)).toBe('admin');
});

test('change_member_role follows the plan and keeps to this workspace', async () => {
    const essential = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const admin = await teamToolsJoin(essential, 'admin');
    expect((await mcpCall(essential, await mcpKey(essential), 'change_member_role', { member: admin.email, role: 'member' })).text).toContain(
        'Member and Viewer roles are on Pro and Scale.',
    );
    expect(await essential.roleOf(admin)).toBe('admin');

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const sam = await teamToolsJoin(workspace, 'member', { name: 'Sam' });
    const role = await customRole(workspace, { name: 'Billing manager', permissions: ['manage-billing'] });
    const other = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const theirs = await customRole(other, { name: 'Ops', permissions: ['manage-machines'] });
    const stranger = await teamToolsJoin(other, 'admin', { email: 'stranger@example.com' });
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'change_member_role', { member: sam.email, role: `custom:${role.id}` });
    expect(data(result).member).toMatchObject({ role: 'viewer', roleLabel: 'Billing manager' });
    expect(((await teamToolsActivity(workspace))!.meta as Row).role).toBe('Billing manager');
    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageBilling)).toBe(true);
    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageMachines)).toBe(false);

    await mcpCall(workspace, key, 'change_member_role', { member: sam.email, role: 'member' });
    const pivot = ((await workspace.members().whereKey(sam.id).first()) as User).getRelation('pivot') as { getAttribute(key: string): unknown };
    expect(pivot.getAttribute('custom_role_id')).toBeNull();

    expect((await mcpCall(workspace, key, 'change_member_role', { member: sam.email, role: `custom:${theirs.id}` })).text).toContain('That role no longer exists');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: String(stranger.id), role: 'viewer' })).text).toContain('No member');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: 'stranger@example.com', role: 'viewer' })).text).toContain('No member');
    expect(await other.roleOf(stranger)).toBe('admin');

    await workspace.forceFill({ plan: Plan.Pro }).save();
    expect((await mcpCall(workspace, key, 'change_member_role', { member: sam.email, role: 'Billing manager' })).text).toContain('Custom roles are on Scale.');
});

test('change_member_role says when the person has only been invited, or names several people', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'kim@example.com' });
    await teamToolsJoin(workspace, 'member', { name: 'Alex', email: 'alex1@example.com' });
    await teamToolsJoin(workspace, 'viewer', { name: 'Alex', email: 'alex2@example.com' });
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'change_member_role', { member: 'kim@example.com', role: 'admin' })).text).toContain('hasn’t joined yet');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: 'alex', role: 'admin' })).text).toContain('Several members are called');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: '', role: 'admin' })).error).toBe(true);
});

test('remove_member needs the member’s email to confirm, and records the removal', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const admin = await teamToolsJoin(workspace, 'admin');
    const member = await teamToolsJoin(workspace, 'member', { name: 'Bea', email: 'bea@example.com' });
    const memberKey = await mcpKey(workspace, member);
    const key = await mcpKey(workspace, admin);

    expect((await mcpCall(workspace, key, 'remove_member', { member: 'bea@example.com' })).text).toContain(
        'confirm set to the member’s email address exactly: “bea@example.com”',
    );
    expect((await mcpCall(workspace, key, 'remove_member', { member: 'bea@example.com', confirm: 'Bea' })).text).toContain('confirm doesn’t match');
    expect(await workspace.hasMember(member)).toBe(true);

    const result = await mcpCall(workspace, key, 'remove_member', { member: String(member.id), confirm: ' BEA@example.com ' });
    expect(result.error).toBe(false);
    expect(data(result).removed).toEqual({ id: member.id, name: 'Bea', email: 'bea@example.com' });
    expect(data(result).left).toBe(false);
    expect(await workspace.hasMember(member)).toBe(false);
    expect(await member.fresh()).not.toBeNull();

    const activity = (await teamToolsActivity(workspace))!;
    expect(activity.action).toBe('member.remove');
    expect(activity.subject).toBe('Bea');
    expect(activity.user_id).toBe(admin.id);
    expect((activity.meta as Row).via).toBe('mcp');

    (await mcpRequest(workspace, memberKey, 'tools/list')).assertUnauthorized();
});

test('the owner cannot be removed and cannot leave', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await teamToolsJoin(workspace, 'admin');
    const owner = await ownerOf(workspace);

    expect((await mcpCall(workspace, await mcpKey(workspace, admin), 'remove_member', { member: owner.email, confirm: owner.email })).text).toContain('The owner can’t be removed.');
    expect((await mcpCall(workspace, await mcpKey(workspace), 'remove_member', { member: owner.email, confirm: owner.email })).text).toContain('Owners can’t leave their own workspace.');
    expect((await mcpCall(workspace, await mcpKey(workspace, admin), 'remove_member', { member: owner.email })).text).toContain('The owner can’t be removed.');
    expect(await workspace.hasMember(owner)).toBe(true);
});

test('removing yourself is leaving the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const admin = await teamToolsJoin(workspace, 'admin', { name: 'Ada', email: 'ada@example.com' });
    const key = await mcpKey(workspace, admin);

    const result = await mcpCall(workspace, key, 'remove_member', { member: 'ada@example.com', confirm: 'ada@example.com' });
    expect(result.error).toBe(false);
    expect(data(result).left).toBe(true);
    expect(data(result).note).toContain('You’ve left Acme');
    expect(await workspace.hasMember(admin)).toBe(false);
    expect((await teamToolsActivity(workspace))!.action).toBe('member.leave');

    (await mcpRequest(workspace, key, 'tools/list')).assertUnauthorized();
});

test('remove_member keeps to this workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const stranger = await teamToolsJoin(other, 'member', { email: 'stranger@example.com' });

    expect((await mcpCall(workspace, await mcpKey(workspace), 'remove_member', { member: String(stranger.id), confirm: 'stranger@example.com' })).text).toContain('No member');
    expect((await mcpCall(workspace, await mcpKey(workspace), 'remove_member', { member: 'stranger@example.com', confirm: 'stranger@example.com' })).text).toContain('No member');
    expect(await other.hasMember(stranger)).toBe(true);
});

test('update_workspace renames the workspace like the General tab', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Old', slug: 'old-co' });
    const admin = await teamToolsJoin(workspace, 'admin');
    const key = await mcpKey(workspace, admin);

    const result = await mcpCall(workspace, key, 'update_workspace', { name: '  Northwind  ' });
    expect(result.error).toBe(false);
    expect(data(result).workspace).toMatchObject({ name: 'Northwind', slug: 'old-co', logoUrl: null });
    expect(data(result).changed).toEqual(['name']);
    expect((await workspace.fresh())!.name).toBe('Northwind');
    const rename = (await Activity.query().where('action', 'workspace.rename').sole()) as Activity;
    expect({ subject: rename.subject, meta: rename.meta, source: rename.source }).toMatchObject({ subject: 'Northwind', source: 'mcp' });
    expect(rename.meta).toMatchObject({ from: 'Old', via: 'mcp' });

    expect(data(await mcpCall(workspace, key, 'update_workspace', { name: 'Northwind' })).changed).toEqual([]);
    expect((await mcpCall(workspace, key, 'update_workspace', { name: '   ' })).text).toContain('The name can’t be empty.');
    expect((await mcpCall(workspace, key, 'update_workspace', { name: 'a'.repeat(256) })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'update_workspace', {})).text).toContain('Say what to change');
    expect((await mcpCall(workspace, key, 'update_workspace', { name: 'X', slug: 'new-co' })).text).toContain('address can’t be changed');
    const fresh = (await workspace.fresh())!;
    expect({ name: fresh.name, slug: fresh.slug }).toEqual({ name: 'Northwind', slug: 'old-co' });
});

test('members and read-only connections cannot change the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Old' });

    expect((await mcpCall(workspace, await mcpKey(workspace, await teamToolsJoin(workspace, 'member')), 'update_workspace', { name: 'Hijacked' })).text).toContain('Edit workspace settings');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'update_workspace', { name: 'Hijacked' })).text).toContain('read-only');
    expect((await workspace.fresh())!.name).toBe('Old');
});

test('update_workspace sets the logo from a public image and removes it', async () => {
    Storage.fake('public');
    teamToolsImages();
    const workspace = await WorkspaceFactory.new().create({ logo_path: 'workspace-logos/old.png' });
    await Storage.disk('public').put('workspace-logos/old.png', 'old');
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'update_workspace', { logo_url: 'https://cdn.example.com/logo.png', name: 'Northwind' });
    expect(result.error).toBe(false);
    const path = (await workspace.fresh())!.logo_path as string;
    expect(path.startsWith('workspace-logos/')).toBe(true);
    expect(path).not.toBe('workspace-logos/old.png');
    expect(data(result).changed).toEqual(['name', 'logo']);
    expect((data(result).workspace as Row).logoUrl).toBe(Storage.disk('public').url(path));
    Storage.disk('public').assertExists(path);
    Storage.disk('public').assertMissing('workspace-logos/old.png');

    expect((await mcpCall(workspace, key, 'update_workspace', { logo_url: 'https://cdn.example.com/logo.svg', name: 'Other' })).text).toContain('isn’t a PNG');
    expect((await mcpCall(workspace, key, 'update_workspace', { logo_url: 'https://internal.example.com/logo.png' })).text).toContain('private network');
    expect((await mcpCall(workspace, key, 'update_workspace', { logo_url: 'http://cdn.example.com/logo.png' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'update_workspace', { logo_url: 'https://cdn.example.com/logo.png', remove_logo: true })).text).toContain('not both');
    const fresh = (await workspace.fresh())!;
    expect({ name: fresh.name, logo_path: fresh.logo_path }).toEqual({ name: 'Northwind', logo_path: path });

    const removed = await mcpCall(workspace, key, 'update_workspace', { remove_logo: true });
    expect(data(removed).changed).toEqual(['logo']);
    expect((data(removed).workspace as Row).logoUrl).toBeNull();
    expect((await workspace.fresh())!.logo_path).toBeNull();
    Storage.disk('public').assertMissing(path);
    expect(data(await mcpCall(workspace, key, 'update_workspace', { remove_logo: true })).changed).toEqual([]);
});

test('get_my_notifications shows the person’s own email choices', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await teamToolsJoin(workspace, 'viewer');

    const owner = data(await mcpCall(workspace, await mcpKey(workspace), 'get_my_notifications'));
    expect(owner).toMatchObject({
        alertEmails: 'all',
        alertEmailsLabel: 'Everything',
        weeklySummary: true,
        getsAlerts: true,
        workspaceSendsAlertEmails: true,
        url: workspace.url() + '/settings/profile',
    });

    await workspace.members().updateExistingPivot(viewer.id, { alert_emails: 'none', weekly_summary: false });
    const mine = data(await mcpCall(workspace, await mcpKey(workspace, viewer, [Scopes.READ]), 'get_my_notifications'));
    expect(mine).toMatchObject({ alertEmails: 'none', alertEmailsLabel: 'None', weeklySummary: false, getsAlerts: false });
    expect((mine.notes as string[]).join(' ')).toContain('Alerts go to owners and admins');

    await workspace.forceFill({ alert_email: false }).save();
    const off = data(await mcpCall(workspace, await mcpKey(workspace), 'get_my_notifications'));
    expect(off.workspaceSendsAlertEmails).toBe(false);
    expect((off.notes as string[]).join(' ')).toContain('turned off for the whole workspace');
});

test('update_my_notifications changes only the person’s own choices, in this workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const viewer = await teamToolsJoin(workspace, 'viewer');
    await other.members().attach(viewer.id, { role: 'admin' });
    const key = await mcpKey(workspace, viewer);

    let result = await mcpCall(workspace, key, 'update_my_notifications', { weekly_summary: false });
    expect(result.error).toBe(false);
    expect(data(result)).toMatchObject({ alertEmails: 'all', weeklySummary: false, getsAlerts: false });

    result = await mcpCall(workspace, key, 'update_my_notifications', { alert_emails: 'problems' });
    expect(data(result)).toMatchObject({ alertEmails: 'problems', alertEmailsLabel: 'Only problems', weeklySummary: false });

    const pivot = async (w: Workspace, u: User) =>
        (((await w.members().withPivot('alert_emails', 'weekly_summary').whereKey(u.id).first()) as User).getRelation('pivot') as { getAttribute(key: string): unknown });
    const truthy = (value: unknown) => Boolean(Number(value));
    expect((await pivot(workspace, viewer)).getAttribute('alert_emails')).toBe('problems');
    expect(truthy((await pivot(workspace, viewer)).getAttribute('weekly_summary'))).toBe(false);
    expect((await pivot(workspace, await ownerOf(workspace))).getAttribute('alert_emails')).toBe('all');
    expect(truthy((await pivot(workspace, await ownerOf(workspace))).getAttribute('weekly_summary'))).toBe(true);
    expect((await pivot(other, viewer)).getAttribute('alert_emails')).toBe('all');
    expect(truthy((await pivot(other, viewer)).getAttribute('weekly_summary'))).toBe(true);

    expect(data(await mcpCall(workspace, key, 'update_my_notifications', { alert_emails: 'none', weekly_summary: true }))).toMatchObject({ alertEmails: 'none', weeklySummary: true });
});

test('update_my_notifications checks its arguments and needs a connection that may make changes', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'update_my_notifications', {})).text).toContain('Say what to change');
    expect((await mcpCall(workspace, key, 'update_my_notifications', { alert_emails: 'some' })).text).toContain('alert_emails must be all, problems or none.');
    expect((await mcpCall(workspace, key, 'update_my_notifications', { weekly_summary: 'often' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'update_my_notifications', { weekly_summary: false })).text).toContain('read-only');
    const pivot = ((await workspace.members().withPivot('weekly_summary').whereKey(workspace.owner_id).first()) as User).getRelation('pivot') as { getAttribute(key: string): unknown };
    expect(Boolean(Number(pivot.getAttribute('weekly_summary')))).toBe(true);
});
