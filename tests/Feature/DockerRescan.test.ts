/** tests/Feature/DockerRescanTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { commandRequests, fakeGateway, ownerOf } from './AppsDeploy.helpers';

async function machineScannedBeforeDocker(): Promise<[Workspace, Machine, string]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            facts: { os: 'ubuntu' },
            inventory: { scanned_at: now().subMinute().toIso8601String(), services: [{ key: 'systemd:ssh.service' }] },
        })
        .save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

const sentJobTypes = (): (string | null)[] => commandRequests().map((request) => JSON.parse(request.body())?.command?.job?.type ?? null);

test('a deploy refused for no Docker asks the machine to look again, once', async () => {
    const [workspace, machine, url] = await machineScannedBeforeDocker();
    const owner = await ownerOf(workspace);
    const deploy = { service: 'crm', repo: 'https://github.com/acme/crm.git', commit: 'a'.repeat(40), port: 3000, health_path: '/' };

    (await actingAs(owner).postJson(`${url}/deploy`, deploy)).assertUnprocessable().assertJsonValidationErrors({ form: 'checking the machine again now' });

    (await actingAs(owner).postJson(`${url}/deploy`, deploy)).assertUnprocessable();

    expect(sentJobTypes()).toEqual(['discover']);

    await machine.forceFill({ facts: { os: 'ubuntu', docker_version: '29.9.3' } }).save();
    (await actingAs(owner).postJson(`${url}/deploy`, deploy)).assertAccepted();

    expect(sentJobTypes()).toEqual(['discover', 'deploy']);
});
