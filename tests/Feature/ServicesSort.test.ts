/**
 * tests/Feature/ServicesSortTest.php. The order is computed from the page props in the browser:
 * tests/js/services-sort.test.ts checks its rules, and the props the tables sort on are checked here.
 */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

test('the services page sends the values its table sorts on: name, status, ports, usage and groups', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const online = await MachineFactory.new().for(workspace).create({ name: 'alpha' });
    await online.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        facts: { memory_bytes: 8 * 2 ** 30 },
        service_labels: { 'container:serveros-shop-web-1': 'Storefront' },
        inventory: { services: [
            { key: 'docker:abc123def456', name: 'serveros-shop-web-1', app: 'shop', kind: 'container', manager: 'compose',
                status: 'running', ports: [443, 80], confidence: 90, details: { compose_project: 'serveros-shop' } },
        ] },
        service_stats: { 'docker:abc123def456': { cpu: 12.5, memUsed: 1024, startedAt: now().subHours(1).getTimestamp() } },
    }).save();
    const offline = await MachineFactory.new().for(workspace).create({ name: 'beta' });
    await offline.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now().subHours(1),
        inventory: { services: [
            { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd',
                status: 'failed', ports: [8080], confidence: 90, details: [] },
        ] },
    }).save();
    const member = ServiceGroup.serviceRef(online.id, 'docker:abc123def456');
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Shop', [member]);

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/Services')
            // What the Service column sorts on: the shown label, not the container name.
            .where('services.0.label', 'Storefront')
            .where('services.0.app', 'shop')
            .where('services.0.name', 'serveros-shop-web-1')
            // Status and Ports.
            .where('services.0.status', 'running')
            .where('services.0.ports', [443, 80])
            .where('services.1.status', 'failed')
            .where('services.1.ports', [8080])
            // CPU, Memory and Uptime come from the live stat; offline machines have none.
            .where('services.0.stat.cpu', 12.5)
            .where('services.0.stat.memUsed', 1024)
            .where('services.0.stat.startedAt', (at: unknown) => Number.isInteger(at) && (at as number) > 0)
            .where('services.1.stat', null)
            // Groups and machines are what keep stacks together and blank values last.
            .where('groups.0.name', 'Shop')
            .where('groups.0.services', [member])
            .where('machines.0.connection', 'online')
            .where('machines.0.memoryBytes', 8 * 2 ** 30)
            .where('machines.1.connection', 'offline')
            .where('machines.1.memoryBytes', null)
            .etc());
});

test('a machine’s services tab sends the values its table sorts on: shown names, stats and groups', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        facts: { memory_bytes: 8 * 2 ** 30 },
        service_labels: { 'container:serveros-shop-web-1': 'Storefront' },
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:aaa111111111', name: 'serveros-shop-web-1', app: 'shop', kind: 'container', manager: 'compose',
                status: 'running', ports: [443, 80], confidence: 90, details: { compose_project: 'serveros-shop' } },
            { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd',
                status: 'failed', ports: [8080], confidence: 90, details: [] },
        ] },
        service_stats: {
            'docker:aaa111111111': { cpu: 12.5, memUsed: 1024, startedAt: now().subHours(1).getTimestamp() },
            'systemd:nginx.service': { cpu: null, memUsed: null, startedAt: null },
        },
    }).save();
    const group = await ServiceGroup.put(workspace, new ServiceGroup(), 'Shop', [ServiceGroup.serviceRef(machine.id, 'docker:aaa111111111')]);

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/machines/${machine.id}/services`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/MachineShow')
            // What the Service column sorts on: the shown label, not the container name.
            .where('machine.inventory.services.0.label', 'Storefront')
            .where('machine.inventory.services.0.name', 'serveros-shop-web-1')
            // Status and Ports.
            .where('machine.inventory.services.0.status', 'running')
            .where('machine.inventory.services.0.ports', [443, 80])
            .where('machine.inventory.services.1.status', 'failed')
            .where('machine.inventory.services.1.ports', [8080])
            // CPU, Memory and Uptime come from the live stat; a service without one has nulls.
            .where('machine.serviceStats.docker:aaa111111111.cpu', 12.5)
            .where('machine.serviceStats.docker:aaa111111111.memUsed', 1024)
            .where('machine.serviceStats', (stats: unknown) => {
                const nginx = (stats as Record<string, Record<string, unknown>>)['systemd:nginx.service'];

                return [nginx?.cpu, nginx?.memUsed, nginx?.startedAt].every((value) => (value ?? null) === null);
            })
            .where('machine.connection', 'online')
            .where('serviceGroups', [{ id: group.id, name: 'Shop', services: ['docker:aaa111111111'], groups: [], iconUrl: null }])
            .etc());
});
