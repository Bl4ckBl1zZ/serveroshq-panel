/** tests/Feature/MachineDeleteTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, route } from '@tests/harness';

function machineDeleteUrl(workspace: Workspace, machine: Machine): string {
    return `${workspace.url()}/machines/${machine.id}`;
}

test('a machine manager can remove a machine and its jobs', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await DaemonJob.query().forceCreate({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        state: 'queued',
    });

    (await actingAs((await workspace.related<User>('owner'))!).delete(machineDeleteUrl(workspace, machine)))
        .assertRedirect(route('workspace.machines.index', workspace.slug));

    expect(await Machine.query().find(machine.id)).toBeNull();
    expect(await DaemonJob.query().where('machine_id', machine.id).exists()).toBe(false);
});

test('viewers cannot remove machines', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).delete(machineDeleteUrl(workspace, machine))).assertForbidden();

    expect(await Machine.query().find(machine.id)).not.toBeNull();
});

test('a machine from another workspace cannot be removed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await MachineFactory.new().create();

    (await actingAs((await workspace.related<User>('owner'))!).delete(machineDeleteUrl(workspace, other))).assertNotFound();

    expect(await Machine.query().find(other.id)).not.toBeNull();
});
