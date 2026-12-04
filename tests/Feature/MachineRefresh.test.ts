/** tests/Feature/MachineRefreshTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { User } from '@/server/models/User';

test('refresh asks the machine to scan now, once, for anyone in the workspace', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory: { scanned_at: 1000, services: [], listeners: [] } }).save();
    const url = workspace.url() + `/machines/${machine.id}/refresh`;
    const owner = (await workspace.related<User>('owner'))!;

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    const first = (await actingAs(viewer).postJson(url)).assertAccepted().assertJson({ scannedAt: 1000 }).json('jobId');
    Http.assertSent((r) => r.url().endsWith('/commands') && ((r.data().command as Record<string, Record<string, unknown>>).job.type === 'discover'));

    expect((await actingAs(owner).postJson(url)).json('jobId')).toBe(first);
    expect(await DaemonJob.query().where('kind', 'discover').count()).toBe(1);

    await machine.forceFill({ last_seen_at: now().subHour() }).save();
    (await actingAs(owner).postJson(url)).assertOk().assertJson({ jobId: null }).assertJsonStructure(['note']);
});
