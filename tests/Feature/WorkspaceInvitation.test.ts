/** tests/Feature/WorkspaceInvitationTest.php */
import { expect, test } from 'vitest';
import { config as readConfig } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { AnonymousNotifiable } from '@/server/notifications/Notification';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceInvitationSent } from '@/server/notifications/WorkspaceInvitationSent';
import { UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, config, get, post, route } from '@tests/harness';

function inviteUrl(workspace: Workspace): string {
    return workspace.url() + '/settings/invitations';
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('admins can invite people by email with a role', async () => {
    const fake = Notification.fake();
    const workspace = await WorkspaceFactory.new().create({ name: 'Northwind' });

    (await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: ' Sam@Example.com ', role: 'viewer' })).assertSessionHasNoErrors();

    const invitation = (await workspace.invitations().sole()) as WorkspaceInvitation;
    expect(invitation.email).toBe('sam@example.com');
    expect(invitation.role).toBe('viewer');
    expect((await invitation.inviter().first())!.is(await ownerOf(workspace))).toBe(true);

    const sent = fake.sent(new AnonymousNotifiable(), WorkspaceInvitationSent, (_n, _channels, notifiable) => (notifiable as AnonymousNotifiable).routes.mail === 'sam@example.com');
    let matched = false;
    for (const notification of sent) {
        const mail = await notification.toMail();
        if (
            mail.subjectValue === 'Join Northwind on ServerOS' &&
            notification.acceptUrl().startsWith(String(readConfig('app.url')).replace(/\/+$/, '') + '/invitations/') &&
            ((await WorkspaceInvitation.findByToken(notification.plainToken))?.is(invitation) ?? false)
        ) {
            matched = true;
        }
    }
    expect(matched, 'The expected [App\\Notifications\\WorkspaceInvitationSent] notification was not sent.').toBe(true);
});

test('inviting the same email again refreshes the invitation', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();

    await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: 'sam@example.com', role: 'viewer' });
    const firstToken = ((await workspace.invitations().sole()) as WorkspaceInvitation).token;

    await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: 'sam@example.com', role: 'admin' });

    const invitation = (await workspace.invitations().sole()) as WorkspaceInvitation;
    expect(invitation.token).not.toBe(firstToken);
    expect(invitation.role).toBe('admin');
    Notification.assertSentOnDemandTimes(WorkspaceInvitationSent, 2);
});

test('existing members cannot be invited', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: (await ownerOf(workspace)).email, role: 'admin' })).assertSessionHasErrors('email');
});

test('a workspace with no plan can only invite admins', async () => {
    config({ 'serveros.hard_paywall': false });
    Notification.fake();
    const workspace = await WorkspaceFactory.new().trialExpired().create();

    (await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: 'sam@example.com', role: 'member' })).assertSessionHasErrors('role');

    (await actingAs(await ownerOf(workspace)).post(inviteUrl(workspace), { email: 'sam@example.com', role: 'admin' })).assertSessionHasNoErrors();
});

test('members cannot invite people', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    (await actingAs(member).post(inviteUrl(workspace), { email: 'sam@example.com', role: 'viewer' })).assertForbidden();
});

test('invitations can be revoked, but only within their workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const invitation = await WorkspaceInvitationFactory.new().for(workspace).create();
    const elsewhere = await WorkspaceInvitationFactory.new().create();

    (await actingAs(await ownerOf(workspace)).delete(inviteUrl(workspace) + `/${elsewhere.id}`)).assertNotFound();

    await actingAs(await ownerOf(workspace)).delete(inviteUrl(workspace) + `/${invitation.id}`);

    expect(await WorkspaceInvitation.find(invitation.id)).toBeNull();
    expect(await WorkspaceInvitation.find(elsewhere.id)).not.toBeNull();
});

test('the invitee can accept and lands in the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Northwind' });
    const invitee = await UserFactory.new().create({ email: 'sam@example.com' });
    await WorkspaceInvitationFactory.new().for(workspace).withToken('secret-token').create({ email: 'sam@example.com', role: 'viewer' });

    (await actingAs(invitee).get(route('invitations.show', 'secret-token'))).assertInertia((page) =>
        page.component('auth/AcceptInvitation').where('status', 'valid').where('invitation.workspace', 'Northwind').where('invitation.role', 'Viewer'),
    );

    (await actingAs(invitee).post(route('invitations.accept', 'secret-token'))).assertRedirect(workspace.url());

    expect(await workspace.roleOf(invitee)).toBe('viewer');
    expect(await workspace.invitations().count()).toBe(0);
});

test('invitations only work for the invited email', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await WorkspaceInvitationFactory.new().for(workspace).withToken('secret-token').create({ email: 'sam@example.com' });
    const someoneElse = await UserFactory.new().create();

    (await actingAs(someoneElse).get(route('invitations.show', 'secret-token'))).assertInertia((page) => page.where('status', 'wrong-account'));

    (await actingAs(someoneElse).post(route('invitations.accept', 'secret-token'))).assertForbidden();

    expect(await workspace.hasMember(someoneElse)).toBe(false);
});

test('expired and unknown invitations cannot be accepted', async () => {
    const invitee = await UserFactory.new().create({ email: 'sam@example.com' });
    await WorkspaceInvitationFactory.new().expired().withToken('old-token').create({ email: 'sam@example.com' });

    (await actingAs(invitee).get(route('invitations.show', 'old-token'))).assertInertia((page) => page.where('status', 'expired'));

    (await actingAs(invitee).post(route('invitations.accept', 'old-token'))).assertForbidden();

    (await actingAs(invitee).get(route('invitations.show', 'nope'))).assertInertia((page) => page.where('status', 'invalid').where('invitation', null));
});

test('guests are sent to sign in and come back to the invitation after registering', async () => {
    await WorkspaceInvitationFactory.new().withToken('secret-token').create({ email: 'sam@example.com' });

    (await get(route('invitations.show', 'secret-token'))).assertRedirect(String(readConfig('app.url')).replace(/\/+$/, '') + '/login');

    (
        await post(route('register.store'), {
            name: 'Sam',
            email: 'sam@example.com',
            password: 'password',
            password_confirmation: 'password',
        })
    ).assertRedirect(route('invitations.show', 'secret-token'));
});
