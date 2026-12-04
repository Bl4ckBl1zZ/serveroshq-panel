/** tests/Feature/DashboardTest.php (a PHPUnit class). */
import { expect, test } from 'vitest';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, route } from '@tests/harness';

test('Guests are redirected to the login page', async () => {
    const response = await get(route('dashboard'));
    response.assertRedirect(route('login'));
});

test('Authenticated users are sent to their workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    actingAs((await workspace.related<User>('owner'))!);

    const response = await get(route('dashboard'));
    response.assertRedirect(workspace.url());
});

test('Users without a workspace get one created', async () => {
    const user = await UserFactory.new().create({ name: 'Alex Rivera' });
    actingAs(user);

    const response = await get(route('dashboard'));

    const workspace = (await user.defaultWorkspace()) as Workspace;
    expect(workspace).not.toBeNull();
    expect(workspace.slug).toBe('alex-rivera');
    response.assertRedirect(workspace.url());
});
