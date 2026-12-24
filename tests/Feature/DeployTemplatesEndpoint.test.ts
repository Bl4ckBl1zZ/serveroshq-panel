/** tests/Feature/DeployTemplatesEndpointTest.php */
import { expect, test } from 'vitest';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('the deploy templates for a machine load for someone who can deploy', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();

    const response = (await actingAs(await ownerOf(workspace)).getJson(workspace.url(`/machines/${machine.id}/deploy/templates`))).assertOk();
    expect((response.json('templates') as unknown[]).length).toBeGreaterThan(0);
});

test('a viewer can’t load them, and nobody can for another workspace’s machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const elsewhere = await MachineFactory.new().create();

    (await actingAs(viewer).getJson(workspace.url(`/machines/${machine.id}/deploy/templates`))).assertForbidden();
    (await actingAs(await ownerOf(workspace)).getJson(workspace.url(`/machines/${elsewhere.id}/deploy/templates`))).assertNotFound();
});
