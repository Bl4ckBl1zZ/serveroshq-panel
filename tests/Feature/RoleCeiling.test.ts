/** tests/Feature/RoleCeilingTest.php */
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import type { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { WorkspaceJoinRequest as JoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Notification } from '@/server/notifications/NotificationManager';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey } from '@tests/harness';

function ceilingUrl(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

async function ceilingJoin(workspace: Workspace, role = 'viewer', custom: WorkspaceCustomRole | null = null): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user.id, { role, custom_role_id: custom?.id ?? null });

    return user;
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function customRole(workspace: Workspace, name: string, permissions: string[]): Promise<WorkspaceCustomRole> {
    return (await workspace.customRoles().create({ name, permissions })) as WorkspaceCustomRole;
}

test('someone who only manages members can’t hand out, take away or make more access than they have', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const people = await customRole(workspace, 'People', ['manage-members']);
    const hal = await ceilingJoin(workspace, 'viewer', people);
    const sam = await ceilingJoin(workspace);
    const ada = await ceilingJoin(workspace, 'admin');

    (await actingAs(hal).post(ceilingUrl(workspace, '/settings/invitations'), { email: 'alt@example.com', role: 'admin' })).assertSessionHasErrors('role');
    (await actingAs(hal).patch(ceilingUrl(workspace, `/settings/members/${sam.id}`), { role: 'admin' })).assertSessionHasErrors('role');
    (await actingAs(hal).patch(ceilingUrl(workspace, `/settings/members/${ada.id}`), { role: 'viewer' })).assertSessionHasErrors('role');
    (await actingAs(hal).delete(ceilingUrl(workspace, `/settings/members/${ada.id}`))).assertSessionHasErrors('member');
    (await actingAs(hal).put(ceilingUrl(workspace, `/settings/roles/${people.id}`), { name: 'People', permissions: ['manage-members', 'manage-machines'] })).assertSessionHasErrors(
        'permissions',
    );

    expect(await workspace.roleOf(sam)).toBe('viewer');
    expect(await workspace.roleOf(ada)).toBe('admin');
    expect(await workspace.allows(hal, WorkspacePermission.ManageMachines)).toBe(false);
    expect(await workspace.invitations().exists()).toBe(false);

    (await actingAs(hal).post(ceilingUrl(workspace, '/settings/invitations'), { email: 'new@example.com', role: 'viewer' })).assertSessionHasNoErrors();
    (await actingAs(hal).delete(ceilingUrl(workspace, `/settings/members/${sam.id}`))).assertSessionHasNoErrors();
    expect(await workspace.hasMember(sam)).toBe(false);
});

test('an admin can’t mint billing access through a custom role, but still runs the team', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const billing = await customRole(workspace, 'Billing', ['manage-billing']);
    const ada = await ceilingJoin(workspace, 'admin');
    const sam = await ceilingJoin(workspace);

    (await actingAs(ada).post(ceilingUrl(workspace, '/settings/roles'), { name: 'Money', permissions: ['manage-billing'] })).assertSessionHasErrors('permissions');
    (await actingAs(ada).patch(ceilingUrl(workspace, `/settings/members/${sam.id}`), { role: `custom:${billing.id}` })).assertSessionHasErrors('role');
    (await actingAs(ada).put(ceilingUrl(workspace, `/settings/roles/${billing.id}`), { name: 'Billing', permissions: [] })).assertSessionHasErrors('permissions');
    (await actingAs(ada).delete(ceilingUrl(workspace, `/settings/roles/${billing.id}`))).assertSessionHasErrors('role');
    expect(await workspace.allows(sam, WorkspacePermission.ManageBilling)).toBe(false);
    expect(await workspace.customRoles().count()).toBe(1);

    (await actingAs(ada).post(ceilingUrl(workspace, '/settings/roles'), { name: 'Ops', permissions: ['manage-machines'] })).assertSessionHasNoErrors();
    (await actingAs(ada).patch(ceilingUrl(workspace, `/settings/members/${sam.id}`), { role: 'admin' })).assertSessionHasNoErrors();
    (await actingAs(ada).post(ceilingUrl(workspace, '/settings/invitations'), { email: 'new@example.com', role: 'admin' })).assertSessionHasNoErrors();

    (await actingAs(await ownerOf(workspace)).patch(ceilingUrl(workspace, `/settings/members/${sam.id}`), { role: `custom:${billing.id}` })).assertSessionHasNoErrors();
    expect(await workspace.allows(sam, WorkspacePermission.ManageBilling)).toBe(true);
});

test('join requests and the domain join role stop at the decider’s own access', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await ((await workspace.emailDomains().create({ domain: 'acme.com' })) as WorkspaceEmailDomain).forceFill({ verified_at: now() }).save();
    const runner = await customRole(workspace, 'Runner', ['manage-members', 'manage-settings']);
    const hal = await ceilingJoin(workspace, 'viewer', runner);
    const ada = await UserFactory.new().create({ email: 'ada@acme.com' });
    const request = (await workspace.joinRequests().create({ user_id: ada.id, domain: 'acme.com', state: JoinRequest.PENDING })) as WorkspaceJoinRequest;

    (await actingAs(hal).post(ceilingUrl(workspace, `/settings/join-requests/${request.id}/approve`), { role: 'admin' })).assertSessionHasErrors('role');
    (await actingAs(hal).put(ceilingUrl(workspace, '/settings/domain-join'), { mode: 'auto', role: 'admin' })).assertSessionHasErrors('role');
    expect(await workspace.hasMember(ada)).toBe(false);
    expect((await workspace.fresh())!.domain_join).not.toBe('auto');

    (await actingAs(hal).post(ceilingUrl(workspace, `/settings/join-requests/${request.id}/approve`), { role: 'viewer' })).assertSessionHasNoErrors();
    expect(await workspace.roleOf(ada)).toBe('viewer');
});

test('the MCP team tools keep to the same ceiling', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\TeamTools'] });
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const people = await customRole(workspace, 'People', ['manage-members']);
    const hal = await ceilingJoin(workspace, 'viewer', people);
    const sam = await ceilingJoin(workspace);
    const ada = await ceilingJoin(workspace, 'admin');
    const key = await mcpKey(workspace, hal);

    expect((await mcpCall(workspace, key, 'change_member_role', { member: sam.email, role: 'admin' })).text).toContain('more access than your own');
    expect((await mcpCall(workspace, key, 'change_member_role', { member: ada.email, role: 'viewer' })).text).toContain('has access you don’t');
    expect((await mcpCall(workspace, key, 'invite_member', { email: 'alt@example.com', role: 'admin' })).text).toContain('more access than your own');
    expect((await mcpCall(workspace, key, 'remove_member', { member: ada.email, confirm: ada.email })).text).toContain('has access you don’t');

    expect(await workspace.roleOf(sam)).toBe('viewer');
    expect(await workspace.roleOf(ada)).toBe('admin');
    expect(await workspace.invitations().exists()).toBe(false);
});
