/** tests/Feature/ServicesIndexTest.php */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

test('the services page lists every machine\'s services with where they run and their usage', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const online = await MachineFactory.new().for(workspace).create({ name: 'alpha' });
    await online.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { services: [
            { key: 'docker:abc123def456', name: 'mc-survival', kind: 'game_server', manager: 'compose',
                status: 'running', ports: [25565], confidence: 90, details: [] },
        ] },
        service_stats: { 'docker:abc123def456': { cpu: 12.5, memUsed: 1024 } },
    }).save();
    const offline = await MachineFactory.new().for(workspace).create({ name: 'beta' });
    await offline.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now().subHours(1),
        inventory: { services: [
            { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd',
                status: 'running', ports: [80], confidence: 90, details: [] },
        ] },
    }).save();

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/Services')
            .has('services', 2)
            .where('services.0.name', 'mc-survival')
            .where('services.0.machine', { id: online.id, name: 'alpha' })
            .where('services.0.stat.cpu', 12.5)
            .where('services.1.machine.name', 'beta')
            .where('services.1.stat', null)
            .where('machines.0.connection', 'online')
            .where('machines.1.connection', 'offline')
            .has('templates')
            .etc());
});

test('another workspace\'s services stay out of the list', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await MachineFactory.new().create();
    await other.forceFill({ inventory: { services: [{ key: 'docker:x', name: 'secret', ports: [] }] } }).save();

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertInertia((page) => page.has('services', 0).etc());

    (await actingAs(await UserFactory.new().create()).get(`${workspace.url()}/services`)).assertForbidden();
});

test('a service saved without ports still lists, with none', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ inventory: { services: [{ key: 'docker:old', name: 'old-db', kind: 'container', status: 'running' }] } }).save();

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertInertia((page) => page
            .has('services', 1)
            .where('services.0.ports', [])
            .etc());
});

/** A job with the times given ($job->timestamps = false in PHP: they're dirty, so save() keeps them). */
async function servicesDeploy(machine: Machine, service: string, state: string, createdMinutesAgo: number, updatedMinutesAgo: number | null = null, kind = 'deploy'): Promise<DaemonJob> {
    const job = new DaemonJob().forceFill({ id: crypto.randomUUID(), machine_id: machine.id, kind, service, state });
    job.forceFill({ created_at: now().subMinutes(createdMinutesAgo), updated_at: now().subMinutes(updatedMinutesAgo ?? createdMinutesAgo) });
    await job.save();

    return job;
}

test('the services page sends this workspace’s deploys that are building or just finished, and when each machine was scanned', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ inventory: { scanned_at: 1700000000, services: [] } }).save();
    const theirs = await MachineFactory.new().create();

    const building = await servicesDeploy(machine, 'building', 'running', 2, 1);
    const slow = await servicesDeploy(machine, 'slow', 'queued', 20, 1);
    const failed = await servicesDeploy(machine, 'failed', 'failed', 5);
    await servicesDeploy(machine, 'old-failure', 'failed', 15);
    await servicesDeploy(machine, 'stuck', 'running', 25, 15);
    await servicesDeploy(machine, 'past-timeout', 'running', 40, 0);
    await servicesDeploy(machine, 'scan', 'running', 1, 0, 'scan');
    await servicesDeploy(theirs, 'secret', 'running', 1, 0);

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertOk()
        .assertInertia((page) => page
            .where('machines.0.scannedAt', 1700000000)
            .where('deploys', (deploys: unknown) => JSON.stringify((deploys as { id: string }[]).map((d) => d.id)) === JSON.stringify([building.id, failed.id, slow.id]))
            .where('deploys.0', {
                id: building.id, machineId: machine.id, service: 'building', state: 'running',
                phase: null, progress: null, createdAt: building.created_at!.toIso8601String(),
            })
            .etc());
});

test('a busy workspace’s finished deploys are capped and never push out one still building', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const running = await servicesDeploy(machine, 'long-build', 'running', 9, 0);
    for (let i = 1; i <= 60; i++) await servicesDeploy(machine, `app-${i}`, 'failed', 1);

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertInertia((page) => page
            .has('deploys', 51)
            .where('deploys.50.id', running.id)
            .etc());
});

test('the services page sends each machine’s memory so service meters have a scale', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'alpha' });
    await machine.forceFill({ facts: { memory_bytes: 8589934592 } }).save();
    await MachineFactory.new().for(workspace).create({ name: 'beta' });

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertInertia((page) => page
            .where('machines.0.memoryBytes', 8589934592)
            .where('machines.1.memoryBytes', null)
            .etc());
});

test('the services page sends this workspace’s recent adopts, so a found service shows it is being adopted', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const theirs = await MachineFactory.new().create();

    const running = await servicesDeploy(machine, 'systemd:pgbouncer.service', 'running', 1, 0, 'adopt');
    const failed = await servicesDeploy(machine, 'docker:abc', 'failed', 2, 2, 'adopt');
    // PHP saves this with the job's timestamps still off: its updated_at stays 2 minutes ago.
    const updatedAt = failed.updated_at;
    await failed.forceFill({ error: { message: 'Adopting failed.', next_step: 'Try again.', output_tail: ['secret line'] } }).save();
    await failed.forceFill({ updated_at: updatedAt }).save();
    await servicesDeploy(machine, 'docker:old', 'succeeded', 30, 30, 'adopt');
    await servicesDeploy(machine, 'docker:deploy', 'running', 1, 0);
    await servicesDeploy(theirs, 'docker:theirs', 'running', 1, 0, 'adopt');

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/services`))
        .assertInertia((page) => page
            .has('adopts', 2)
            .where('adopts.0', {
                id: running.id, machineId: machine.id, service: 'systemd:pgbouncer.service',
                state: 'running', error: null,
            })
            .where('adopts.1.id', failed.id)
            .where('adopts.1.error', { message: 'Adopting failed.', next_step: 'Try again.' })
            .etc());
});
