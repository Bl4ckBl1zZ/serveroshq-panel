/** tests/Feature/WorkspaceSettingsTest.php */
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, UploadedFile } from '@tests/harness';
import { config } from '@/server/laravel/config';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';

function settingsUrl(workspace: Workspace, path = 'general'): string {
    return workspace.url() + '/settings/' + path;
}

async function addMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('settings redirects to the general tab', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).get(workspace.url() + '/settings')).assertRedirect(settingsUrl(workspace));
});

test('admins can rename the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Old' });
    const admin = await addMember(workspace, 'admin');

    (await actingAs(admin).get(settingsUrl(workspace))).assertInertia((page) =>
        page.component('workspace/settings/General').where('canManageSettings', true).where('workspaceAccess.role', 'admin'),
    );

    (await actingAs(admin).patch(settingsUrl(workspace), { name: 'Northwind' })).assertSessionHasNoErrors();

    expect((await workspace.refresh()).name).toBe('Northwind');
});

test('members cannot rename the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Old' });
    const member = await addMember(workspace, 'member');

    (await actingAs(member).get(settingsUrl(workspace))).assertInertia((page) =>
        page.where('canManageSettings', false).where('workspaceAccess.permissions', ['manage-machines']),
    );

    (await actingAs(member).patch(settingsUrl(workspace), { name: 'Hijacked' })).assertForbidden();
});

test('owners can upload and remove a workspace logo', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).call('POST', settingsUrl(workspace, 'logo'), {}, {}, { logo: UploadedFile.fake().image('logo.png', 256, 256) })).assertSessionHasNoErrors();

    const path = (await workspace.refresh()).logo_path!;
    Storage.disk('public').assertExists(path);
    expect(String((await workspace.toPageProps()).logoUrl)).toMatch(new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));

    await actingAs(await owner(workspace)).delete(settingsUrl(workspace, 'logo'));

    Storage.disk('public').assertMissing(path);
    expect((await workspace.refresh()).logo_path).toBeNull();
});

test('logos must be images', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).call('POST', settingsUrl(workspace, 'logo'), {}, {}, { logo: UploadedFile.fake().create('logo.pdf', 10, 'application/pdf') })).assertSessionHasErrors(
        'logo',
    );
});

test('viewers cannot change the logo', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await addMember(workspace, 'viewer')).call('POST', settingsUrl(workspace, 'logo'), {}, {}, { logo: UploadedFile.fake().image('logo.png') })).assertForbidden();
});

test('the profile tab renders inside the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).get(settingsUrl(workspace, 'profile'))).assertOk().assertInertia((page) => page.component('workspace/settings/Profile'));
});

test('owners can delete a workspace by typing its address', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme', logo_path: 'workspace-logos/acme.png' });
    await Storage.disk('public').put('workspace-logos/acme.png', 'logo');
    const member = await addMember(workspace, 'admin');
    await MachineFactory.new().for(workspace).create();

    (await actingAs(await owner(workspace)).get(settingsUrl(workspace))).assertInertia((page) => page.where('canDelete', true));

    (await actingAs(await owner(workspace)).withHeaders({ 'X-Inertia': 'true' }).delete(workspace.url() + '/settings/workspace', { confirmation: 'acme' }))
        .assertStatus(409)
        .assertHeader('X-Inertia-Location', String(config('app.url')).replace(/\/+$/, '') + '/workspaces');

    expect(await Workspace.query().find(workspace.id)).toBeNull();
    expect(await Machine.query().where('workspace_id', workspace.id).exists()).toBe(false);
    expect(await member.workspaces().count()).toBe(0);
    Storage.disk('public').assertMissing('workspace-logos/acme.png');
});

test('deleting needs the exact address', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'acme' });

    (await actingAs(await owner(workspace)).delete(workspace.url() + '/settings/workspace', { confirmation: 'Acme' })).assertSessionHasErrors({
        confirmation: 'That doesn’t match. Type acme to confirm.',
    });

    expect(await Workspace.query().find(workspace.id)).not.toBeNull();
});

test('only the owner can delete a workspace', async () => {
    const workspace = await WorkspaceFactory.new().create({ slug: 'acme' });
    const admin = await addMember(workspace, 'admin');

    (await actingAs(admin).get(settingsUrl(workspace))).assertInertia((page) => page.where('canDelete', false));

    (await actingAs(admin).delete(workspace.url() + '/settings/workspace', { confirmation: 'acme' })).assertForbidden();

    expect(await Workspace.query().find(workspace.id)).not.toBeNull();
});
