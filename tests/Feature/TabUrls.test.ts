/** tests/Feature/TabUrlsTest.php */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function tabMachine(): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    {
                        key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd',
                        status: 'running', ports: [80], confidence: 90, details: [],
                    },
                ],
            },
        })
        .save();

    return [workspace, machine, workspace.url() + '/machines/' + machine.id];
}

test('a machine, its settings and its services open on any of their tabs', async () => {
    const [workspace, machine, url] = await tabMachine();
    const as = actingAs(await ownerOf(workspace));

    for (const tab of ['', '/usage', '/deployments']) {
        (await as.get(url + tab)).assertOk().assertInertia((page) => page.component('workspace/MachineShow').where('machine.id', machine.id).etc());
    }

    for (const tab of ['/settings', '/settings/status']) {
        (await as.get(url + tab)).assertOk().assertInertia((page) => page.component('workspace/MachineSettings').etc());
    }

    for (const tab of ['', '/logs', '/details', '/deploys', '/settings']) {
        (await as.get(url + '/services/systemd:nginx.service' + tab))
            .assertOk()
            .assertInertia((page) => page.component('workspace/ServiceShow').where('service.key', 'systemd:nginx.service').etc());
    }
});

test('a tab a page does not have is not found', async () => {
    const [workspace, , url] = await tabMachine();
    const as = actingAs(await ownerOf(workspace));

    (await as.get(url + '/nope')).assertNotFound();
    (await as.get(url + '/settings/nope')).assertNotFound();
    (await as.get(url + '/services/systemd:nginx.service/nope')).assertNotFound();
});

test('backups open on any of their tabs', async () => {
    const [workspace] = await tabMachine();
    const base = workspace.url();

    for (const p of ['/backups', '/backups/destinations', '/backups/history']) {
        (await actingAs(await ownerOf(workspace)).get(base + p)).assertOk().assertInertia((page) => page.component('workspace/Backups').etc());
    }
});
