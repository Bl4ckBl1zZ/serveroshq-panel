/** The service group tools work on the workspace's groups: services from several machines and external services in one group. */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { ExternalService } from '@/server/models/ExternalService';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ServiceTools', 'App\\Mcp\\Tools\\StatusPageTools'] });
});

async function machine(workspace: Workspace, name: string, services: [string, string][]): Promise<Machine> {
    const made = await MachineFactory.new().for(workspace).create({ name });
    await made.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: {
            scanned_at: now().getTimestamp(),
            complete: true,
            listeners: [],
            services: services.map(([key, service]) => ({ key, name: service, kind: 'app', manager: 'docker', status: 'running', ports: [], details: [] })),
        },
    }).save();

    return made;
}

async function setUp(): Promise<{ workspace: Workspace; key: string; web: Machine; db: Machine; api: ExternalService }> {
    config({ 'daemon.commands_enabled': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const web = await machine(workspace, 'web-1', [['docker:aaa', 'shop-web'], ['docker:bbb', 'shop-worker']]);
    const db = await machine(workspace, 'db-1', [['docker:ccc', 'shop-db']]);
    const api = await ExternalService.query().forceCreate({ workspace_id: workspace.id, name: 'Shop API', kind: 'api' });

    return { workspace, key: await mcpKey(workspace), web, db, api };
}

const group = (name: string): Promise<ServiceGroup> => ServiceGroup.query().where('name', name).sole();

test('a group holds services from several machines and external services, and lists them all', async () => {
    const { workspace, key, web, db, api } = await setUp();

    const made = await mcpCall(workspace, key, 'create_service_group', { name: 'Shop', machine: 'web-1', services: ['shop-web'], external_services: ['Shop API'] });
    expect(made.error, made.text).toBe(false);
    const added = await mcpCall(workspace, key, 'update_service_group', { group: 'Shop', machine: 'db-1', add: ['shop-db'] });
    expect(added.error, added.text).toBe(false);
    expect((await group('Shop')).services).toEqual([`machine:${web.id}:docker:aaa`, `external:${api.id}`, `machine:${db.id}:docker:ccc`]);

    const all = ((await mcpCall(workspace, key, 'list_service_groups', {})).data as Bag).groups as Bag[];
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
        name: 'Shop',
        services: [
            { key: 'docker:aaa', machine: { id: web.id, name: 'web-1' } },
            { key: 'docker:ccc', machine: { id: db.id, name: 'db-1' } },
        ],
        externalServices: [{ id: api.id, name: 'Shop API', kind: 'api' }],
        missing: [],
    });

    const onWeb = (await mcpCall(workspace, key, 'list_service_groups', { machine: 'db-1' })).data as Bag;
    expect(onWeb.groups).toHaveLength(1);
    expect(onWeb.groups[0].services).toEqual([{ key: 'docker:ccc', name: 'shop-db', status: 'running', machine: { id: db.id, name: 'db-1' } }]);
    expect(onWeb.groups[0]).not.toHaveProperty('externalServices');
    expect(onWeb.ungrouped).toBe(0);

    // A machine with nothing in the group doesn't show it.
    await mcpCall(workspace, key, 'update_service_group', { group: 'Shop', machine: 'db-1', services: [] });
    expect(((await mcpCall(workspace, key, 'list_service_groups', { machine: 'db-1' })).data as Bag).groups).toEqual([]);
    expect((await group('Shop')).services).toEqual([`machine:${web.id}:docker:aaa`, `external:${api.id}`]);
});

test('services, add and remove need a machine; external services are changed on their own', async () => {
    const { workspace, key, web, api } = await setUp();
    await mcpCall(workspace, key, 'create_service_group', { name: 'Shop', machine: 'web-1', services: ['shop-web', 'shop-worker'], external_services: [String(api.id)] });

    const noMachine = await mcpCall(workspace, key, 'update_service_group', { group: 'Shop', remove: ['shop-web'] });
    expect(noMachine.error).toBe(true);
    expect(noMachine.text).toContain('pass machine');
    expect((await mcpCall(workspace, key, 'create_service_group', { name: 'Other', services: ['shop-web'] })).text).toContain('pass machine');

    const removed = await mcpCall(workspace, key, 'update_service_group', { group: 'Shop', remove_external_services: ['Shop API'] });
    expect(removed.error, removed.text).toBe(false);
    expect((await group('Shop')).services).toEqual([`machine:${web.id}:docker:aaa`, `machine:${web.id}:docker:bbb`]);

    // An external service moves out of the group it was in.
    await mcpCall(workspace, key, 'update_service_group', { group: 'Shop', add_external_services: ['Shop API'] });
    const moved = await mcpCall(workspace, key, 'create_service_group', { name: 'APIs', external_services: ['Shop API'] });
    expect((moved.data as Bag).movedFrom).toEqual([{ id: (await group('Shop')).id, name: 'Shop', services: [`external:${api.id}`] }]);
    expect((await group('Shop')).externalIds()).toEqual([]);
});

test('list_service_groups lists what a group holds that is gone as missing', async () => {
    const { workspace, key, web, db } = await setUp();
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Old', [ServiceGroup.serviceRef(web.id, 'docker:zzz'), ServiceGroup.serviceRef(db.id, 'docker:ccc'), ServiceGroup.externalRef(999)]);

    const all = ((await mcpCall(workspace, key, 'list_service_groups', {})).data as Bag).groups as Bag[];
    expect(all[0].missing).toEqual([`machine:${web.id}:docker:zzz`, 'external:999']);
    const onWeb = ((await mcpCall(workspace, key, 'list_service_groups', { machine: 'web-1' })).data as Bag).groups as Bag[];
    expect(onWeb[0].missing).toEqual(['docker:zzz']);

    const cleared = await mcpCall(workspace, key, 'update_service_group', { group: 'Old', machine: 'web-1', remove: ['docker:zzz'] });
    expect(cleared.error, cleared.text).toBe(false);
    expect((await group('Old')).servicesOn(web.id)).toEqual([]);
});

test('arrange_status_page changes only the machine’s part of a group', async () => {
    const { workspace, key, web, db, api } = await setUp();
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Shop', [ServiceGroup.serviceRef(db.id, 'docker:ccc'), ServiceGroup.externalRef(api.id)]);
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Mixed', [ServiceGroup.serviceRef(web.id, 'docker:bbb'), ServiceGroup.serviceRef(db.id, 'docker:zzz')]);
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Web only', []);
    await mcpCall(workspace, key, 'update_service_group', { group: 'Web only', machine: 'web-1', services: ['shop-worker'] });
    expect((await group('Mixed')).servicesOn(web.id)).toEqual([]);
    await mcpCall(workspace, key, 'update_service_group', { group: 'Mixed', machine: 'web-1', add: ['shop-worker'] });

    const result = await mcpCall(workspace, key, 'arrange_status_page', {
        machine: 'web-1',
        sections: [{ name: 'shop', services: ['shop-web'] }],
        remove_other_groups: true,
        confirm: 'web-1',
    });
    expect(result.error, result.text).toBe(false);
    expect((result.data as Bag).removedGroups).toEqual([]);
    expect((result.data as Bag).groupsLeftWithOtherServices).toEqual(['Mixed']);
    expect((result.data as Bag).sections).toMatchObject([{ name: 'shop', services: ['docker:aaa'] }]);

    expect((await group('shop')).services).toEqual([`machine:${db.id}:docker:ccc`, `external:${api.id}`, `machine:${web.id}:docker:aaa`]);
    expect((await group('Mixed')).services).toEqual([`machine:${db.id}:docker:zzz`]);
    expect(await ServiceGroup.query().where('name', 'Web only').exists()).toBe(true);
    expect((await group('Web only')).services).toEqual([]);
});

test('arrange_status_page deletes a group that held only the machine’s services', async () => {
    const { workspace, key, web } = await setUp();
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Workers', [ServiceGroup.serviceRef(web.id, 'docker:bbb')]);

    const result = await mcpCall(workspace, key, 'arrange_status_page', { machine: 'web-1', sections: [{ name: 'Web', services: ['shop-web'] }], remove_other_groups: true, confirm: 'web-1' });
    expect(result.error, result.text).toBe(false);
    expect((result.data as Bag).removedGroups).toEqual(['Workers']);
    expect(await ServiceGroup.query().pluck('name')).toEqual(['Web']);
});
