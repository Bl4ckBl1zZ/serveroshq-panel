/** tests/Feature/DeleteAccountTest.php */
import { expect, test } from 'vitest';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertGuest, route } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('deleting your account takes the workspaces only you are in with it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const user = await ownerOf(workspace);

    (await actingAs(user).delete(route('profile.destroy'), { password: 'password' })).assertSessionHasNoErrors();

    await assertGuest();
    expect(await user.fresh()).toBeNull();
    expect(await workspace.fresh()).toBeNull();
});

test('you can’t delete your account while you own a workspace others are in', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    await workspace.members().attach((await UserFactory.new().create()).id, { role: 'member' });
    const user = await ownerOf(workspace);

    (await actingAs(user).delete(route('profile.destroy'), { password: 'password' })).assertSessionHasErrors('account');

    expect(await user.fresh()).not.toBeNull();
    expect(await workspace.fresh()).not.toBeNull();

    (await actingAs(user).get(workspace.url() + '/settings/profile')).assertInertia((page) =>
        page.where('deleteAccount.blocking', ['Acme']).where('deleteAccount.hasPassword', true),
    );
});

test('an account with no password confirms by typing its email', async () => {
    const user = await UserFactory.new().create({ password_set_at: null });

    (await actingAs(user).delete(route('profile.destroy'), { confirmation: 'not-it@example.com' })).assertSessionHasErrors('confirmation');
    expect(await user.fresh()).not.toBeNull();

    (await actingAs(user).delete(route('profile.destroy'), { confirmation: user.email })).assertSessionHasNoErrors();
    expect(await user.fresh()).toBeNull();
});
