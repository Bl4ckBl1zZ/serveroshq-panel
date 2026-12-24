/** tests/Feature/Integrations/MachineResizeTest.php */
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { basePath } from '@/server/laravel/paths';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import type { User } from '@/server/models/User';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { FakeHetzner } from '@tests/Support/FakeHetzner';

test('Resize is offered for a machine on a cloud server, and not for one added by hand', async () => {
    FakeHetzner.install().server(42, 'web-1', '198.51.100.7');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const cloud = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const byHand = await MachineFactory.new().for(workspace).create({ name: 'rack-1', ip_address: '198.51.100.20' });
    const integration = await workspace.integrations().create({
        provider: 'hetzner',
        label: 'Acme prod',
        credentials: { token: FakeHetzner.TOKEN },
        fingerprint: Integration.fingerprintOf('hetzner', { token: FakeHetzner.TOKEN }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
    await CloudServers.make().sync(integration);
    const owner = (await workspace.related<User>('owner'))!;

    (await actingAs(owner).get(workspace.url(`/machines/${cloud.id}`))).assertInertia((page) => page.where('cloudServer.can', (can: string[]) => can.includes('resize')));
    (await actingAs(owner).get(workspace.url(`/machines/${byHand.id}`))).assertInertia((page) => page.where('cloudServer', null));

    // The Usage card's button follows that same flag.
    expect(fs.readFileSync(basePath('src/ui/components/machines/MachineOverview.tsx'), 'utf8')).toMatch(
        /\{cloudServer\?\.can\.includes\('resize'\) \? \(\s+<button [^>]*onClick=\{\(\) => onServer\?\.\('resize'\)\}>/,
    );

    (await actingAs(owner).getJson(workspace.url(`/machines/${byHand.id}/server/types`))).assertNotFound();
    (await actingAs(owner).postJson(workspace.url(`/machines/${byHand.id}/server/resize`), { type: 'cx32' })).assertNotFound();
    expect(await IntegrationOperation.query().count()).toBe(0);
});
