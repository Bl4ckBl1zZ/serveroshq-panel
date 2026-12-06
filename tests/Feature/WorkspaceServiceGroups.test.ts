/** Service groups belong to the workspace: one group holds services from several machines and external services. */
import { expect, test } from 'vitest';
import { ExternalService } from '@/server/models/ExternalService';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

type Setup = { workspace: Workspace; web: Machine; db: Machine; api: ExternalService; owner: User; base: string };

async function setUp(): Promise<Setup> {
    const workspace = await WorkspaceFactory.new().create();
    const [web, db] = await MachineFactory.new().count(2).for(workspace).create();
    const api = await ExternalService.query().forceCreate({ workspace_id: workspace.id, name: 'Shop API', kind: 'app', provider: 'Railway' });
    const owner = (await workspace.related<User>('owner'))!;

    return { workspace, web, db, api, owner, base: `${workspace.url()}/service-groups` };
}

const named = (name: string) => ServiceGroup.query().where('name', name).sole();

test('a group holds services from several machines and external services', async () => {
    const { workspace, web, db, api, owner, base } = await setUp();
    const members = [ServiceGroup.serviceRef(web.id, 'docker:shop'), ServiceGroup.serviceRef(db.id, 'docker:pg'), ServiceGroup.externalRef(api.id)];

    (await actingAs(owner).post(base, { name: 'Shop', services: members })).assertRedirect().assertSessionHasNoErrors();
    const shop = await named('Shop');
    expect(shop.workspace_id).toBe(workspace.id);
    expect(shop.services).toEqual(members);
    expect(shop.servicesOn(web.id)).toEqual(['docker:shop']);
    expect(shop.externalIds()).toEqual([api.id]);

    // The Services page gets the whole group.
    (await actingAs(owner).get(`${workspace.url()}/services`)).assertInertia((page) =>
        page.where('groups', [{ id: shop.id, name: 'Shop', services: members, groups: [], iconUrl: null }]),
    );

    // Each machine's page gets only its part.
    (await actingAs(owner).get(`${workspace.url()}/machines/${db.id}`)).assertInertia((page) =>
        page.where('serviceGroups', [{ id: shop.id, name: 'Shop', services: ['docker:pg'], groups: [], iconUrl: null }]),
    );
});

test('from a machine’s page, a change keeps what the group holds elsewhere', async () => {
    const { web, db, api, owner, base } = await setUp();
    const elsewhere = [ServiceGroup.serviceRef(db.id, 'docker:pg'), ServiceGroup.externalRef(api.id)];
    (await actingAs(owner).post(base, { name: 'Shop', services: [ServiceGroup.serviceRef(web.id, 'docker:old'), ...elsewhere] })).assertRedirect();
    const shop = await named('Shop');

    (await actingAs(owner).put(`${base}/${shop.id}`, { name: 'Shop', services: [ServiceGroup.serviceRef(web.id, 'docker:new')], machine: web.id }))
        .assertRedirect()
        .assertSessionHasNoErrors();

    expect((await shop.fresh())!.services).toEqual([...elsewhere, ServiceGroup.serviceRef(web.id, 'docker:new')]);
});

test('a machine’s page shows the groups around its own, and not groups with nothing there', async () => {
    const { workspace, web, db, api, owner } = await setUp();
    const inner = await ServiceGroup.put(workspace, new ServiceGroup(), 'Inner', [ServiceGroup.serviceRef(web.id, 'docker:shop')]);
    const outer = await ServiceGroup.put(workspace, new ServiceGroup(), 'Outer', [ServiceGroup.serviceRef(db.id, 'docker:pg')]);
    await ServiceGroup.put(workspace, inner, 'Inner', [ServiceGroup.serviceRef(web.id, 'docker:shop')], outer);
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Railway', [ServiceGroup.externalRef(api.id)]);

    (await actingAs(owner).get(`${workspace.url()}/machines/${web.id}`)).assertInertia((page) =>
        page.where('serviceGroups', [
            { id: inner.id, name: 'Inner', services: ['docker:shop'], groups: [], iconUrl: null },
            { id: outer.id, name: 'Outer', services: [], groups: [inner.id], iconUrl: null },
        ]),
    );
});

test('a service or external service is in one group of the workspace at most', async () => {
    const { workspace, web, db, api, owner, base } = await setUp();
    const pg = ServiceGroup.serviceRef(db.id, 'docker:pg');
    const first = await ServiceGroup.put(workspace, new ServiceGroup(), 'First', [pg, ServiceGroup.externalRef(api.id), ServiceGroup.serviceRef(web.id, 'docker:shop')]);

    (await actingAs(owner).post(base, { name: 'Second', services: [pg, ServiceGroup.externalRef(api.id)] })).assertRedirect();

    expect((await first.fresh())!.services).toEqual([ServiceGroup.serviceRef(web.id, 'docker:shop')]);
    expect((await named('Second')).services).toEqual([pg, ServiceGroup.externalRef(api.id)]);
});

test('a group takes only the workspace’s own machines and external services', async () => {
    const { web, owner, base } = await setUp();
    const stranger = await MachineFactory.new().create();
    const theirs = await ExternalService.query().forceCreate({ workspace_id: stranger.workspace_id, name: 'Theirs', kind: 'database' });

    for (const services of [[ServiceGroup.serviceRef(stranger.id, 'docker:x')], [ServiceGroup.externalRef(theirs.id)], ['docker:no-machine'], ['group:1']]) {
        (await actingAs(owner).post(base, { name: 'Bad', services })).assertSessionHasErrors('services');
    }
    // From a machine's page, everything sent is on that machine.
    (await actingAs(owner).post(base, { name: 'Bad', services: [ServiceGroup.serviceRef(web.id + 1000, 'docker:x')], machine: web.id })).assertSessionHasErrors('services');
    (await actingAs(owner).post(base, { name: 'Bad', services: [], machine: stranger.id })).assertSessionHasErrors('machine');

    expect(await ServiceGroup.query().count()).toBe(0);
});

test('another workspace’s group can’t be changed', async () => {
    const { owner, base } = await setUp();
    const stranger = await WorkspaceFactory.new().create();
    const theirs = await ServiceGroup.put(stranger, new ServiceGroup(), 'Theirs', []);

    (await actingAs(owner).put(`${base}/${theirs.id}`, { name: 'Mine', services: [] })).assertNotFound();
    (await actingAs(owner).delete(`${base}/${theirs.id}`)).assertNotFound();
    expect((await theirs.fresh())!.name).toBe('Theirs');
});

test('a machine or external service that is deleted leaves its groups', async () => {
    const { workspace, web, db, api } = await setUp();
    const shop = await ServiceGroup.put(workspace, new ServiceGroup(), 'Shop', [
        ServiceGroup.serviceRef(web.id, 'docker:shop'),
        ServiceGroup.serviceRef(db.id, 'docker:pg'),
        ServiceGroup.externalRef(api.id),
    ]);

    await db.delete();
    expect((await shop.fresh())!.services).toEqual([ServiceGroup.serviceRef(web.id, 'docker:shop'), ServiceGroup.externalRef(api.id)]);

    await api.delete();
    expect((await shop.fresh())!.services).toEqual([ServiceGroup.serviceRef(web.id, 'docker:shop')]);
});

test('members are read back as machines’ services, external services and groups', () => {
    expect(ServiceGroup.parse('machine:7:docker:aaa')).toEqual({ type: 'service', machineId: 7, key: 'docker:aaa' });
    expect(ServiceGroup.parse('machine:7:app:shop')).toEqual({ type: 'service', machineId: 7, key: 'app:shop' });
    expect(ServiceGroup.parse('external:3')).toEqual({ type: 'external', id: 3 });
    expect(ServiceGroup.parse('group:4')).toEqual({ type: 'group', id: 4 });
    expect(ServiceGroup.parse('docker:aaa')).toBeNull();
    expect(ServiceGroup.parse('external:x')).toBeNull();
});
