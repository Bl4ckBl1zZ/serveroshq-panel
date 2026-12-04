/** tests/Feature/MonitorsOverviewTest.php */
import { test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

async function overviewWorkspace(): Promise<Workspace> {
    return WorkspaceFactory.new().onPlan(Plan.Pro).create();
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('the monitors list shows each monitor’s machine and the service it watches', async () => {
    const workspace = await overviewWorkspace();
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({
            name: 'db-1',
            provider: 'Hetzner',
            inventory: {
                services: [
                    { key: 'systemd:postgresql.service', name: 'postgres', ports: [5432] },
                    { key: 'docker:abc', name: 'serveros-shop-0123456789ab', ports: [], details: { image: 'ghcr.io/acme/shop:1' } },
                ],
            },
        });
    await workspace.monitors().create({ name: 'Postgres', type: 'tcp', host: 'db-1', port: 5432, machine_id: machine.id, interval_seconds: 30, timeout_seconds: 10, status: 'up', alerts: true });
    await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', machine_id: machine.id, interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true });

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/monitors'))).assertInertia((page) =>
        page
            .component('workspace/Monitors')
            .where('monitors.0.name', 'Postgres')
            .where('monitors.0.machine', { id: machine.id, name: 'db-1', provider: 'Hetzner' })
            .where('monitors.0.service.name', 'postgres')
            .where('monitors.1.name', 'Shop')
            .where('monitors.1.service.name', 'shop')
            .where('monitors.1.service.image', 'ghcr.io/acme/shop:1'),
    );
});

test('the monitors list says who paused a monitor and the overall uptime', async () => {
    const workspace = await overviewWorkspace();
    const maya = await UserFactory.new().create({ name: 'Maya Patel' });
    const today = now().toDateString();
    await workspace.monitors().create({ name: 'Staging', type: 'http', url: 'https://staging.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true, paused: true });
    const up = await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true });
    await up.forceFill({ daily: { [today]: [100, 99, 9900] } }).save();
    await Activity.record(workspace, 'monitor.pause', 'Staging', null, maya);

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/monitors'))).assertInertia((page) =>
        page
            .where('uptime', 99)
            .where('monitors.1.name', 'Staging')
            .where('monitors.1.status', 'paused')
            .where('monitors.1.pausedBy.name', 'Maya Patel')
            .where('monitors.0.pausedBy', null)
            .where('statusPage.shown', 0),
    );
});

test('the status page card counts the monitors it shows', async () => {
    const workspace = await overviewWorkspace();
    const shown = await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true });
    await workspace.monitors().create({ name: 'Docs', type: 'http', url: 'https://docs.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true });
    await workspace.fleetStatusPage().create({ slug: 'acme-status', enabled: true, monitors: [shown.id] });

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/monitors'))).assertInertia((page) => page.where('statusPage.set', true).where('statusPage.shown', 1));
});
