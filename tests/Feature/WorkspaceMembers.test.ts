/** tests/Feature/WorkspaceMembersTest.php */
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { config as readConfig } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

function membersUrl(workspace: Workspace, suffix = ''): string {
    return `${workspace.url()}/settings/members${suffix}`;
}

async function joinAs(workspace: Workspace, role: string, attributes: Record<string, unknown> = {}): Promise<User> {
    const user = await UserFactory.new().create(attributes);
    await workspace.members().attach(user.id, { role });

    return user;
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('the members page lists members by role, then invitations', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await joinAs(workspace, 'viewer', { name: 'Vera' });
    await joinAs(workspace, 'admin', { name: 'Ada' });
    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'new@example.com' });

    (await actingAs(await ownerOf(workspace)).get(membersUrl(workspace))).assertInertia((page) =>
        page
            .component('workspace/settings/Members')
            .where('canManageMembers', true)
            .where('hasStaffRoles', true)
            .has('roles', 4)
            .has('members', 3)
            .where('members.0.role', 'owner')
            .where('members.0.isYou', true)
            .where('members.1.name', 'Ada')
            .where('members.2.name', 'Vera')
            .has('invitations', 1)
            .where('invitations.0.email', 'new@example.com'),
    );
});

test('admins can change a member role', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await joinAs(workspace, 'admin');
    const member = await joinAs(workspace, 'member');

    (await actingAs(admin).patch(membersUrl(workspace, `/${member.id}`), { role: 'viewer' })).assertSessionHasNoErrors();

    expect(await workspace.roleOf(member)).toBe('viewer');
});

test('the owner role cannot be changed and nobody can change their own role', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await joinAs(workspace, 'admin');

    (await actingAs(admin).patch(membersUrl(workspace, `/${workspace.owner_id}`), { role: 'viewer' })).assertSessionHasErrors({ role: 'The owner’s role can’t be changed.' });

    (await actingAs(admin).patch(membersUrl(workspace, `/${admin.id}`), { role: 'viewer' })).assertSessionHasErrors({ role: 'You can’t change your own role.' });
});

test('roles cannot be set to owner', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await joinAs(workspace, 'member');

    (await actingAs(await ownerOf(workspace)).patch(membersUrl(workspace, `/${member.id}`), { role: 'owner' })).assertSessionHasErrors('role');
});

test('members cannot manage other members', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await joinAs(workspace, 'member');
    const other = await joinAs(workspace, 'viewer');

    (await actingAs(member).patch(membersUrl(workspace, `/${other.id}`), { role: 'admin' })).assertForbidden();

    (await actingAs(member).delete(membersUrl(workspace, `/${other.id}`))).assertForbidden();
});

test('admins can remove members but not the owner', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await joinAs(workspace, 'admin');
    const member = await joinAs(workspace, 'member');

    (await actingAs(admin).delete(membersUrl(workspace, `/${member.id}`))).assertSessionHasNoErrors();
    expect(await workspace.hasMember(member)).toBe(false);

    (await actingAs(admin).delete(membersUrl(workspace, `/${workspace.owner_id}`))).assertSessionHasErrors({ member: 'The owner can’t be removed.' });
});

test('members can leave, owners cannot', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await joinAs(workspace, 'viewer');

    (await actingAs(viewer).delete(membersUrl(workspace, `/${viewer.id}`))).assertRedirect(String(readConfig('app.url')).replace(/\/+$/, '') + '/dashboard');
    expect(await workspace.hasMember(viewer)).toBe(false);

    (await actingAs(await ownerOf(workspace)).delete(membersUrl(workspace, `/${workspace.owner_id}`))).assertSessionHasErrors('member');
});

test('people outside the workspace are not found', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const stranger = await UserFactory.new().create();

    (await actingAs(await ownerOf(workspace)).patch(membersUrl(workspace, `/${stranger.id}`), { role: 'admin' })).assertNotFound();
});

test('starter workspaces cannot use staff roles', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const admin = await joinAs(workspace, 'admin');

    (await actingAs(await ownerOf(workspace)).patch(membersUrl(workspace, `/${admin.id}`), { role: 'member' })).assertSessionHasErrors({
        role: 'Member and Viewer roles aren’t included in this workspace’s plan.',
    });
});
