/** tests/Feature/Settings/NavLayoutTest.php */
import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, put, type AssertableInertia } from '@tests/harness';

test('the sidebar is the default, and the navigation can move to a top bar and back', async () => {
    const user = await UserFactory.new().create();
    expect(user.nav_layout).toBeNull();

    (await actingAs(user).from('/settings/appearance').put('/settings/appearance/navigation', { layout: 'top' })).assertRedirect('/settings/appearance');

    expect((await user.refresh()).nav_layout).toBe('top');

    (await actingAs(user).put('/settings/appearance/navigation', { layout: 'sidebar' })).assertRedirect();

    expect((await user.refresh()).nav_layout).toBeNull();
});

test('only the known layouts are accepted', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).put('/settings/appearance/navigation', { layout: 'bottom' })).assertSessionHasErrors('layout');

    expect((await user.refresh()).nav_layout).toBeNull();
});

test('guests cannot change it', async () => {
    (await put('/settings/appearance/navigation', { layout: 'sidebar' })).assertRedirect();
});

test('the dashboard settings have an Appearance page', async () => {
    const user = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'owner' });

    (await actingAs(user).get(workspace.url() + '/settings/appearance')).assertOk().assertInertia((page: AssertableInertia) => page.component('workspace/settings/Appearance'));
});
