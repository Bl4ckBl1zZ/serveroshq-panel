/** tests/Feature/HomeInfraTest.php */
import { test } from 'vitest';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const infraService = (key: string, status: string, extra: Record<string, unknown> = {}) => ({ key, name: key, kind: 'app', manager: 'docker', status, ports: [], ...extra });
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('on the new dashboard, Home lists every machine with the services on it, problems first, and what is failing', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ dashboard_design: 'new' }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner', region: 'Falkenstein' });
    await machine
        .forceFill({
            inventory: {
                scanned_at: 1,
                complete: true,
                listeners: [],
                services: [infraService('docker:web', 'running'), infraService('docker:db', 'failed', { details: { image: 'postgres:17' } })],
            },
        })
        .save();
    await MachineFactory.new().for(workspace).create({ name: 'web-2' });
    await MachineFactory.new().create({ name: 'someone-else' });

    (await actingAs(owner).get(`${workspace.url()}/`)).assertInertia((page) =>
        page
            .where('infra.more', 0)
            .where('infra.machines.0.name', 'web-1')
            .where('infra.machines.0.provider', 'Hetzner')
            .where('infra.machines.0.region', 'Falkenstein')
            .where('infra.machines.0.services.0.name', 'docker:db')
            .where('infra.machines.0.services.0.logo', 'postgres:17')
            .where('infra.machines.0.services.1.name', 'docker:web')
            .where('infra.machines.0.total', 2)
            .where('infra.machines.0.running', 1)
            .where('infra.machines.0.failing', 1)
            .where('infra.machines.0.securityUpdates', 0)
            .where('infra.machines.1.name', 'web-2')
            .count('infra.machines', 2),
    );
});

test('the classic dashboard doesn’t load the machines and services for Home', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).create();

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/`)).assertInertia((page) => page.where('infra', null));
});
