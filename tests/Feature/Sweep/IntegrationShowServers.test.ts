/**
 * Found by the browser sweep (port/SWEEP.md): an account page whose server list the provider
 * turns down marks the account as failing, as IntegrationAccountController::servers does
 * through CloudServers::sync (app/Support/Integrations/Servers/CloudServers.php).
 */
import { beforeEach, expect, test } from 'vitest';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { FakeHetzner } from '@tests/Support/FakeHetzner';
import { deferredOnly } from '../Integrations/devnet.helpers';

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

test('the account page marks an account whose token the provider turns down as failing', async () => {
    const hetzner = FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.related<User>('owner'))!;
    const integration = await workspace.integrations().create({
        provider: 'hetzner',
        label: 'Hetzner Cloud',
        credentials: { token: FakeHetzner.TOKEN },
        fingerprint: Integration.fingerprintOf('hetzner', { token: FakeHetzner.TOKEN }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now().subMinutes(30),
    });
    const url = workspace.url('/integrations/' + integration.id);

    hetzner.failNext('GET', 'servers', 401, { error: { code: 'unauthorized', message: 'unable to authenticate' } });
    const page = (await actingAs(owner).get(url)).assertOk();
    const props = await deferredOnly(owner, url, page);

    expect(props.servers).toEqual({ list: [], error: 'Hetzner turned the token down. Check it’s copied in full and hasn’t been deleted.' });
    await integration.refresh();
    expect(integration.status).toBe('failing');
    expect(integration.last_error).toBe('Hetzner turned the token down. Check it’s copied in full and hasn’t been deleted.');
});
