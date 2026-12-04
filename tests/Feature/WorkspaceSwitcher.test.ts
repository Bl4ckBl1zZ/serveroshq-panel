/** tests/Feature/WorkspaceSwitcherTest.php */
import { expect, test } from 'vitest';
import { config as readConfig } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, route } from '@tests/harness';

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

const domain = () => String(readConfig('app.domain'));

test('pages share the workspaces the user belongs to', async () => {
    const user = await UserFactory.new().create();
    const northwind = await WorkspaceFactory.new().create({ owner_id: user.id, name: 'Northwind', slug: 'northwind' });
    const acme = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme' });
    await acme.members().attach(user.id, { role: 'member' });
    await WorkspaceFactory.new().create({ name: 'Someone else', slug: 'elsewhere' });

    (await actingAs(user).get(northwind.url() + '/')).assertInertia((page) =>
        page
            .has('workspaces', 2)
            .where('workspaces.0', {
                id: acme.id,
                name: 'Acme',
                slug: 'acme',
                host: acme.host(),
                url: acme.url(),
                switchUrl: `https://cloud.${domain()}/acme/switch`,
                logoUrl: null,
                pinnedAt: null,
            })
            .where('workspaces.1.slug', 'northwind'),
    );
});

test('guests get no workspaces', async () => {
    (await get(route('login'))).assertInertia((page) => page.where('workspaces', []));
});

test('users can create another workspace and are taken to it', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).withHeaders({ 'X-Inertia': 'true' }).post(route('workspaces.store'), { name: 'Side Project', workspace: 'Side-Project' });

    const workspace = (await Workspace.query().where('slug', 'side-project').first()) as Workspace;

    response.assertStatus(409).assertHeader('X-Inertia-Location', workspace.url()).assertSessionHas('inertia.flash_data.toast.message', 'Created Side Project');

    expect(workspace.name).toBe('Side Project');
    expect(await workspace.hasMember(user)).toBe(true);
    expect(workspace.onTrial()).toBe(true);
});

test('the slug is generated from the workspace name when left blank', async () => {
    const user = await UserFactory.new().create({ name: 'Alex Rivera' });

    await actingAs(user).post(route('workspaces.store'), { name: 'Client Sites' });

    expect(await Workspace.query().where('slug', 'client-sites').exists()).toBe(true);
});

test('taken slugs are rejected with suggestions when creating a workspace', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });

    (await actingAs(await UserFactory.new().create()).post(route('workspaces.store'), { name: 'Northwind', workspace: 'northwind' })).assertSessionHasErrors({
        workspace: 'That workspace name is taken. Try northwind-hq or northwind-team.',
    });
});

test('a workspace name is required', async () => {
    (await actingAs(await UserFactory.new().create()).post(route('workspaces.store'), { name: '' })).assertSessionHasErrors('name');
});

test('switching lands on the workspace home with a toast', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme' });

    (await actingAs(await ownerOf(workspace)).get(`https://cloud.${domain()}/acme/switch`)).assertRedirect(workspace.url());

    (await actingAs(await ownerOf(workspace)).get(workspace.url())).assertInertia((page) => page.hasFlash('toast.message', 'Switched to Acme'));
});

test('you can only switch into workspaces you belong to', async () => {
    await WorkspaceFactory.new().create({ slug: 'acme' });

    (await actingAs(await UserFactory.new().create()).get(`https://cloud.${domain()}/acme/switch`)).assertForbidden();
});
