/** tests/Feature/GroupsTest.php */
import { expect, test } from 'vitest';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, Storage, UploadedFile } from '@tests/harness';

function groupsHost(workspace: Workspace): string {
    return workspace.url();
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const fresh = async (machine: Machine) => (await machine.fresh())!;

test('services can be grouped, and a service sits in one group at most', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const base = groupsHost(workspace) + '/service-groups';
    const owner = await ownerOf(workspace);
    const on = (key: string) => ServiceGroup.serviceRef(machine.id, key);

    (await actingAs(owner).post(base, { name: ' Web ', services: [on('docker:aaa'), on('docker:bbb')] })).assertRedirect();
    (await actingAs(owner).post(base, { name: 'Data', services: [on('docker:bbb'), on('docker:ccc')] })).assertRedirect();

    const web = await ServiceGroup.query().where('name', 'Web').sole();
    const data = await ServiceGroup.query().where('name', 'Data').sole();
    expect(web.workspace_id).toBe(workspace.id);
    expect(web.services).toEqual([on('docker:aaa')]);
    expect(data.services).toEqual([on('docker:bbb'), on('docker:ccc')]);

    (await actingAs(owner).put(base + '/' + web.id, { name: 'Frontend', services: [on('docker:aaa'), on('docker:ddd')] })).assertRedirect();
    expect((await web.fresh())!.name).toBe('Frontend');

    (await actingAs(owner).get(groupsHost(workspace) + '/machines/' + machine.id)).assertInertia((page) =>
        page.where('serviceGroups', [
            { id: data.id, name: 'Data', services: ['docker:bbb', 'docker:ccc'], groups: [], iconUrl: null },
            { id: web.id, name: 'Frontend', services: ['docker:aaa', 'docker:ddd'], groups: [], iconUrl: null },
        ]),
    );

    (await actingAs(owner).delete(base + '/' + data.id)).assertRedirect();
    expect(await ServiceGroup.query().count()).toBe(1);
});

test('machines can be tagged and moved between tags', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const [a, b, c] = await MachineFactory.new().count(3).for(workspace).create();
    const owner = await ownerOf(workspace);
    const base = groupsHost(workspace) + '/tags';

    (await actingAs(owner).post(base + '/assign', { type: 'machine', ids: [a.id, b.id], add: ['EU'] })).assertRedirect();
    const eu = await Tag.query().sole();
    expect(await (await fresh(a)).tagIds()).toEqual([eu.id]);
    expect(await (await fresh(c)).tagIds()).toEqual([]);

    (await actingAs(owner).patch(base + '/' + eu.id, { name: 'Europe' })).assertRedirect();
    (await actingAs(owner).post(base + '/assign', { type: 'machine', ids: [a.id], remove: [eu.id] })).assertRedirect();
    (await actingAs(owner).post(base + '/assign', { type: 'machine', ids: [c.id], add: [eu.id] })).assertRedirect();
    expect(await (await fresh(a)).tagIds()).toEqual([]);
    expect(await (await fresh(c)).tagIds()).toEqual([eu.id]);

    (await actingAs(owner).get(groupsHost(workspace) + '/machines')).assertInertia((page) =>
        page
            .where('tags', [{ id: eu.id, name: 'Europe', color: eu.color, description: null, scope: null }])
            .where('machines', (machines: { id: number; tags: { name: string }[] }[]) => {
                const tags = Object.fromEntries(machines.map((m) => [m.id, m.tags.map((t) => t.name)]));
                return JSON.stringify(tags) === JSON.stringify({ [a.id]: [], [b.id]: ['Europe'], [c.id]: ['Europe'] });
            }),
    );

    (await actingAs(owner).delete(base + '/' + eu.id)).assertRedirect();
    expect(await b.fresh()).not.toBeNull();
    expect(await (await fresh(b)).tagIds()).toEqual([]);
});

test('tags stay inside their workspace and viewers cannot change them', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const other = await MachineFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(groupsHost(workspace) + '/tags/assign', { type: 'machine', ids: [other.id], add: ['X'] })).assertNotFound();

    const foreign = await Tag.query().forceCreate({ workspace_id: other.workspace_id, name: 'Theirs', key: 'theirs' });
    (await actingAs(owner).delete(groupsHost(workspace) + '/tags/' + foreign.id)).assertNotFound();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).post(groupsHost(workspace) + '/service-groups', { name: 'X', services: [ServiceGroup.serviceRef(machine.id, 'docker:aaa')] })).assertForbidden();
    (await actingAs(viewer).post(groupsHost(workspace) + '/tags', { name: 'X' })).assertForbidden();
});

test('a group can have an icon, removed with it', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const base = groupsHost(workspace) + '/service-groups';
    const owner = await ownerOf(workspace);
    const members = [ServiceGroup.serviceRef(machine.id, 'app:shop'), ServiceGroup.serviceRef(machine.id, 'docker:bbb')];

    (await actingAs(owner).post(base, { name: 'Cache', services: members })).assertRedirect();
    const group = await ServiceGroup.query().sole();

    (await actingAs(owner).call('POST', `${base}/${group.id}/icon`, {}, {}, { icon: UploadedFile.fake().image('c.png', 32, 32) })).assertRedirect();
    const path = (await group.fresh())!.icon_path!;
    Storage.disk('public').assertExists(path);
    expect((await group.fresh())!.toPageProps().iconUrl).not.toBeNull();
    expect(path.startsWith(`service-group-icons/${workspace.id}/`)).toBe(true);
    expect((await group.fresh())!.services).toEqual(members);

    (await actingAs(owner).delete(`${base}/${group.id}`)).assertRedirect();
    Storage.disk('public').assertMissing(path);
});
