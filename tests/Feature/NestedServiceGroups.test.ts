/** Service groups inside service groups: a folder can hold folders. */
import { expect, test } from 'vitest';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

async function setUp(): Promise<{ workspace: Workspace; machine: Machine; owner: User; base: string }> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const owner = (await workspace.related<User>('owner'))!;

    return { workspace, machine, owner, base: `${workspace.url()}/service-groups` };
}

/** A group's members, from the keys of the one machine these tests use (`group:` refs as they are). */
let machineId = 0;
const on = (...keys: string[]) => keys.map((key) => (key.startsWith('group:') ? key : ServiceGroup.serviceRef(machineId, key)));

const named = (name: string) => ServiceGroup.query().where('name', name).sole();

test('a group can be made inside another, and the page gets the tree', async () => {
    const { workspace, machine, owner, base } = await setUp();
    machineId = machine.id;

    (await actingAs(owner).post(base, { name: 'Main server', services: on('docker:proxy') })).assertRedirect();
    const main = await named('Main server');
    (await actingAs(owner).post(base, { name: 'posthog', services: on('docker:posthog-plugins', 'docker:posthog-zookeeper'), parent: main.id })).assertRedirect();
    const posthog = await named('posthog');
    (await actingAs(owner).post(base, { name: 'convex', services: on('docker:convex-kafka'), parent: main.id })).assertRedirect();
    const convex = await named('convex');

    expect((await main.fresh())!.services).toEqual(on('docker:proxy', `group:${posthog.id}`, `group:${convex.id}`));
    expect(posthog.services).toEqual(on('docker:posthog-plugins', 'docker:posthog-zookeeper'));

    (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}`)).assertInertia((page) =>
        page.where('serviceGroups', [
            { id: main.id, name: 'Main server', services: ['docker:proxy'], groups: [posthog.id, convex.id], iconUrl: null },
            { id: convex.id, name: 'convex', services: ['docker:convex-kafka'], groups: [], iconUrl: null },
            { id: posthog.id, name: 'posthog', services: ['docker:posthog-plugins', 'docker:posthog-zookeeper'], groups: [], iconUrl: null },
        ]),
    );
});

test('changing a group’s services keeps the groups inside it', async () => {
    const { machine, owner, base } = await setUp();
    machineId = machine.id;
    (await actingAs(owner).post(base, { name: 'Main', services: on('docker:a') })).assertRedirect();
    const main = await named('Main');
    (await actingAs(owner).post(base, { name: 'Inner', services: on('docker:b'), parent: main.id })).assertRedirect();
    const inner = await named('Inner');

    // The form sends only the services; without `parent` the group stays where it is.
    (await actingAs(owner).put(`${base}/${main.id}`, { name: 'Main', services: on('docker:a', 'docker:c') })).assertRedirect();
    (await actingAs(owner).put(`${base}/${inner.id}`, { name: 'Inner', services: on('docker:b', 'docker:d') })).assertRedirect();

    expect((await main.fresh())!.services).toEqual(on('docker:a', 'docker:c', `group:${inner.id}`));
    expect((await inner.fresh())!.services).toEqual(on('docker:b', 'docker:d'));
});

test('a group moves to another group, or to the top', async () => {
    const { machine, owner, base } = await setUp();
    machineId = machine.id;
    (await actingAs(owner).post(base, { name: 'One', services: [] })).assertRedirect();
    (await actingAs(owner).post(base, { name: 'Two', services: [] })).assertRedirect();
    const [one, two] = [await named('One'), await named('Two')];
    (await actingAs(owner).post(base, { name: 'Inner', services: on('docker:x'), parent: one.id })).assertRedirect();
    const inner = await named('Inner');

    (await actingAs(owner).put(`${base}/${inner.id}`, { name: 'Inner', services: on('docker:x'), parent: two.id })).assertRedirect();
    expect((await one.fresh())!.services).toEqual([]);
    expect((await two.fresh())!.services).toEqual(on(`group:${inner.id}`));

    const moved = await Activity.query().where('action', 'service_group.update').orderBy('id', 'desc').first();
    expect(moved!.meta).toEqual({ inside: 'Two' });
    expect(ActivityLine.describe(moved!, false)).toMatchObject({ verb: 'moved the service group', subject: 'Inner', after: 'into Two' });

    (await actingAs(owner).put(`${base}/${inner.id}`, { name: 'Inner', services: on('docker:x'), parent: null })).assertRedirect();
    expect((await two.fresh())!.services).toEqual([]);
    expect((await inner.fresh())!.services).toEqual(on('docker:x'));
});

test('a group can’t go inside itself, a group inside it, or another workspace’s group', async () => {
    const { machine, owner, base } = await setUp();
    machineId = machine.id;
    (await actingAs(owner).post(base, { name: 'Outer', services: [] })).assertRedirect();
    const outer = await named('Outer');
    (await actingAs(owner).post(base, { name: 'Middle', services: [], parent: outer.id })).assertRedirect();
    const middle = await named('Middle');
    (await actingAs(owner).post(base, { name: 'Inner', services: [], parent: middle.id })).assertRedirect();
    const inner = await named('Inner');

    (await actingAs(owner).put(`${base}/${outer.id}`, { name: 'Outer', services: [], parent: outer.id })).assertSessionHasErrors('parent');
    (await actingAs(owner).put(`${base}/${outer.id}`, { name: 'Outer', services: [], parent: inner.id })).assertSessionHasErrors('parent');

    const other = await WorkspaceFactory.new().create();
    const elsewhere = await ServiceGroup.put(other, new ServiceGroup(), 'Elsewhere', []);
    (await actingAs(owner).post(base, { name: 'Lost', services: [], parent: elsewhere.id })).assertSessionHasErrors('parent');

    expect((await outer.fresh())!.services).toEqual(on(`group:${middle.id}`));
    expect(await ServiceGroup.query().where('name', 'Lost').count()).toBe(0);
});

test('deleting a group moves what it held up into its parent', async () => {
    const { machine, owner, base } = await setUp();
    machineId = machine.id;
    (await actingAs(owner).post(base, { name: 'Outer', services: on('docker:a') })).assertRedirect();
    const outer = await named('Outer');
    (await actingAs(owner).post(base, { name: 'Middle', services: on('docker:b'), parent: outer.id })).assertRedirect();
    const middle = await named('Middle');
    (await actingAs(owner).post(base, { name: 'Inner', services: on('docker:c'), parent: middle.id })).assertRedirect();
    const inner = await named('Inner');

    (await actingAs(owner).delete(`${base}/${middle.id}`)).assertRedirect();
    expect((await outer.fresh())!.services).toEqual(on('docker:a', 'docker:b', `group:${inner.id}`));

    // At the top, the groups inside become top-level groups.
    (await actingAs(owner).delete(`${base}/${outer.id}`)).assertRedirect();
    expect(await ServiceGroup.query().pluck('name')).toEqual(['Inner']);
    expect((await inner.fresh())!.services).toEqual(on('docker:c'));
});
