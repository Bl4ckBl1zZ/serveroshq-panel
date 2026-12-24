/** tests/Feature/WorkspaceIndexTest.php */
import { test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, route } from '@tests/harness';

test('the workspaces page lists only your workspaces with counts and your role', async () => {
    const user = await UserFactory.new().create();
    const mine = await WorkspaceFactory.new().create({ owner_id: user.id, name: 'Acme', slug: 'acme' });
    await MachineFactory.new().for(mine).count(2).create();
    const shared = await WorkspaceFactory.new().create({ name: 'Beta', slug: 'beta' });
    await shared.members().attach(user.id, { role: 'viewer' });
    await WorkspaceFactory.new().create({ name: 'Not mine' });

    (await actingAs(user).get(route('workspaces.index')))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspaces/Index')
                .has('workspaces', 2)
                .where('workspaces.0.name', 'Acme')
                .where('workspaces.0.role', 'Owner')
                .where('workspaces.0.billing.active', true)
                .where('workspaces.0.machineCount', 2)
                .where('workspaces.0.memberCount', 1)
                .where('workspaces.0.switchUrl', route('workspace.switch', { workspace: 'acme' }))
                .where('workspaces.1.name', 'Beta')
                .where('workspaces.1.role', 'Viewer'),
        );
});

test('guests cannot see the workspaces page', async () => {
    (await get(route('workspaces.index'))).assertRedirect();
});
