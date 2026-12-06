/** A service group keeps a container that was recreated with a new id (compose up, a redeploy, a replaced Swarm task). */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { MachineFactory } from '@tests/factories';
import { config, postJson } from '@tests/harness';

type Service = { key: string; name: string };

const SWARM_OLD = 'shop-worker-x7k2pq.1.q4n8w2e6r0t3y7u1i5o9p2a6s';
const SWARM_NEW = 'shop-worker-x7k2pq.1.k2v9xq0w7hd3mzr5tn1yb8ce6';
const SWARM_OTHER = 'shop-worker-x7k2pq.1.a8f3kd02mxq7vbn4zt6wrp1ly';

async function machineWith(services: Service[]): Promise<Machine> {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({
        uid: randomUUID(),
        inventory: { scanned_at: now().subMinutes(5).getTimestamp(), services, listeners: [] },
        inventory_scanned_at: now().subMinutes(5),
    }).save();
    return machine;
}

async function scan(machine: Machine, services: Service[]): Promise<void> {
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'inventory', payload: { scanned_at: now().getTimestamp(), services, listeners: [] } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

/** The keys as a group lists them for the machine; `group:` refs stay as they are. */
const refs = (machine: Machine, keys: string[]): string[] => keys.map((key) => (key.startsWith('group:') ? key : ServiceGroup.serviceRef(machine.id, key)));

async function group(machine: Machine, name: string, services: string[], parent?: ServiceGroup): Promise<ServiceGroup> {
    return ServiceGroup.put(machine.workspace_id, new ServiceGroup(), name, refs(machine, services), parent);
}

test('a compose container recreated with a new id stays in its group', async () => {
    const machine = await machineWith([
        { key: 'docker:aaaaaaaaaaaa', name: '/shop-web-1' },
        { key: 'docker:bbbbbbbbbbbb', name: '/shop-db-1' },
        { key: 'systemd:nginx.service', name: 'nginx.service' },
    ]);
    const shop = await group(machine, 'Shop', ['docker:aaaaaaaaaaaa', 'docker:bbbbbbbbbbbb', 'systemd:nginx.service']);
    const inner = await group(machine, 'Inner', [], shop);

    await scan(machine, [
        { key: 'docker:cccccccccccc', name: '/shop-web-1' },
        { key: 'docker:bbbbbbbbbbbb', name: '/shop-db-1' },
        { key: 'systemd:nginx.service', name: 'nginx.service' },
    ]);

    expect((await shop.fresh())!.services).toEqual(refs(machine, ['docker:cccccccccccc', 'docker:bbbbbbbbbbbb', 'systemd:nginx.service', `group:${inner.id}`]));
    expect(((await machine.fresh())!.inventory as { services: Service[] }).services[0].key).toBe('docker:cccccccccccc');
});

test('a replaced Swarm task stays in its group and keeps its name', async () => {
    const machine = await machineWith([{ key: 'docker:aaaaaaaaaaaa', name: `/${SWARM_OLD}` }]);
    const bot = await group(machine, 'Bot', ['docker:aaaaaaaaaaaa']);
    await ServiceLabels.set(machine, { key: 'docker:aaaaaaaaaaaa', name: `/${SWARM_OLD}` }, 'Shop worker');

    await scan(machine, [{ key: 'docker:dddddddddddd', name: `/${SWARM_NEW}` }]);

    expect((await bot.fresh())!.services).toEqual(refs(machine, ['docker:dddddddddddd']));
    expect(ServiceLabels.for((await machine.fresh())!, { key: 'docker:dddddddddddd', name: `/${SWARM_NEW}` })).toBe('Shop worker');
});

test('a container that is gone, or matches two containers, stays listed as before', async () => {
    const machine = await machineWith([
        { key: 'docker:aaaaaaaaaaaa', name: '/old-thing-1' },
        { key: 'docker:bbbbbbbbbbbb', name: `/${SWARM_OLD}` },
    ]);
    const gone = await group(machine, 'Gone', ['docker:aaaaaaaaaaaa']);
    const twice = await group(machine, 'Twice', ['docker:bbbbbbbbbbbb']);

    // Mid rolling update: two tasks for the same slot.
    await scan(machine, [
        { key: 'docker:cccccccccccc', name: `/${SWARM_NEW}` },
        { key: 'docker:dddddddddddd', name: `/${SWARM_OTHER}` },
    ]);

    expect((await gone.fresh())!.services).toEqual(refs(machine, ['docker:aaaaaaaaaaaa']));
    expect((await twice.fresh())!.services).toEqual(refs(machine, ['docker:bbbbbbbbbbbb']));
});

test('a container caught between removed and recreated by a scan still stays in its group', async () => {
    const machine = await machineWith([{ key: 'docker:aaaaaaaaaaaa', name: '/shop-web-1' }]);
    const shop = await group(machine, 'Shop', ['docker:aaaaaaaaaaaa']);

    await scan(machine, []);
    expect((await shop.fresh())!.services).toEqual(refs(machine, ['docker:aaaaaaaaaaaa']));
    expect(await Cache.get(`service-groups:missing:${machine.id}`)).toEqual({ 'docker:aaaaaaaaaaaa': 'container:shop-web-1' });

    await scan(machine, [{ key: 'docker:cccccccccccc', name: '/shop-web-1' }]);
    expect((await shop.fresh())!.services).toEqual(refs(machine, ['docker:cccccccccccc']));
    expect(await Cache.get(`service-groups:missing:${machine.id}`)).toBeNull();
});

test('a missing container taken out of its group is forgotten', async () => {
    const machine = await machineWith([{ key: 'docker:aaaaaaaaaaaa', name: '/shop-web-1' }]);
    const shop = await group(machine, 'Shop', ['docker:aaaaaaaaaaaa']);

    await scan(machine, []);
    await ServiceGroup.put(machine.workspace_id, shop, 'Shop', []);
    await scan(machine, []);
    expect(await Cache.get(`service-groups:missing:${machine.id}`)).toBeNull();

    await scan(machine, [{ key: 'docker:cccccccccccc', name: '/shop-web-1' }]);
    expect((await shop.fresh())!.services).toEqual([]);
});

test('a container already in a group is not taken into another', async () => {
    const machine = await machineWith([{ key: 'docker:aaaaaaaaaaaa', name: '/shop-web-1' }]);
    const old = await group(machine, 'Old', ['docker:aaaaaaaaaaaa']);
    const placed = await group(machine, 'Placed', ['docker:cccccccccccc']);

    await scan(machine, [{ key: 'docker:cccccccccccc', name: '/shop-web-1' }]);

    expect((await old.fresh())!.services).toEqual(refs(machine, ['docker:aaaaaaaaaaaa']));
    expect((await placed.fresh())!.services).toEqual(refs(machine, ['docker:cccccccccccc']));
});

test('only the scanned machine’s members follow; the same key on another machine stays', async () => {
    const machine = await machineWith([{ key: 'docker:aaaaaaaaaaaa', name: '/shop-web-1' }]);
    const other = await MachineFactory.new().create({ workspace_id: machine.workspace_id });
    const shop = await ServiceGroup.put(machine.workspace_id, new ServiceGroup(), 'Shop', [
        ServiceGroup.serviceRef(machine.id, 'docker:aaaaaaaaaaaa'),
        ServiceGroup.serviceRef(other.id, 'docker:aaaaaaaaaaaa'),
        ServiceGroup.externalRef(5),
    ]);

    await scan(machine, [{ key: 'docker:cccccccccccc', name: '/shop-web-1' }]);

    expect((await shop.fresh())!.services).toEqual([
        ServiceGroup.serviceRef(machine.id, 'docker:cccccccccccc'),
        ServiceGroup.serviceRef(other.id, 'docker:aaaaaaaaaaaa'),
        ServiceGroup.externalRef(5),
    ]);
});

test('the identity of a Swarm task leaves out only the task id', () => {
    const identity = (name: string) => ServiceLabels.identity({ key: 'docker:aaaaaaaaaaaa', name });

    expect(identity(`/${SWARM_OLD}`)).toBe('container:shop-worker-x7k2pq.1');
    expect(identity(`/${SWARM_NEW}`)).toBe(identity(`/${SWARM_OLD}`));
    // A global service's slot is the node id.
    expect(identity('/agent.w2q8m4x1c7v9b3n6k0z5r2t8y.q4n8w2e6r0t3y7u1i5o9p2a6s')).toBe('container:agent.w2q8m4x1c7v9b3n6k0z5r2t8y');
    expect(identity('/shop-web-1')).toBe('container:shop-web-1');
    expect(identity('/my.site.example')).toBe('container:my.site.example');
    expect(identity('/shop-worker-x7k2pq.1')).toBe('container:shop-worker-x7k2pq.1');
    expect(ServiceLabels.identity({ key: 'systemd:nginx.service', name: 'nginx.service' })).toBe('systemd:nginx.service');
});
