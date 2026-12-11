/** tests/Feature/ActivityTest.php */
import crypto from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

async function activityMachine(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    {
                        key: 'docker:abc123def456', name: 'serveros-cache-redis-1', kind: 'cache', manager: 'compose',
                        status: 'running', ports: [6380], confidence: 90, details: { managed: 'true' },
                    },
                ],
            },
        })
        .save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/services/docker:abc123def456/actions`];
}

test('what people do to services is recorded and read back as sentences', async () => {
    const [workspace, machine, url] = await activityMachine();
    const owner = (await workspace.related<User>('owner'))!;
    await owner.forceFill({ name: 'Ada Lovelace' }).save();

    (await actingAs(owner).postJson(url, { action: 'restart' })).assertAccepted();
    (await actingAs(owner).postJson(url, { action: 'logs' })).assertAccepted();
    await Activity.system(workspace, 'machine.offline', machine.name, machine);

    expect(await Activity.query().pluck('action')).toEqual(['service.restart', 'machine.offline']);

    (await actingAs(owner).get(workspace.url() + '/activity')).assertInertia((page) =>
        page
            .component('workspace/Activity')
            .where('entries.0.leads', true)
            .where('entries.0.verb', 'stopped reporting')
            .where('entries.0.user', null)
            .where('entries.1.user.name', 'Ada Lovelace')
            .where('entries.1.verb', 'restarted')
            .where('entries.1.subject', 'serveros-cache-redis-1')
            .where('entries.1.machine.id', machine.id),
    );

    (await actingAs(owner).get(workspace.url() + '/activity?who=people')).assertInertia((page) => page.has('entries', 1));
});

test('console commands are recorded word for word, shown only to people who can run them', async () => {
    const [workspace, , url] = await activityMachine();
    // $this->mock(ConsoleLock::class): requiresSetup() false, isUnlocked() true.
    vi.spyOn(ConsoleLock.prototype, 'requiresSetup').mockResolvedValue(false);
    vi.spyOn(ConsoleLock.prototype, 'isUnlocked').mockResolvedValue(true);
    const owner = (await workspace.related<User>('owner'))!;

    try {
        (await actingAs(owner).postJson(url, { action: 'exec', command: 'redis-cli FLUSHALL' })).assertAccepted();

        (await actingAs(owner).get(workspace.url() + '/activity')).assertInertia((page) => page.where('entries.0.verb', 'ran a command in').where('entries.0.detail', 'redis-cli FLUSHALL'));

        const viewer = await UserFactory.new().create();
        await workspace.members().attach(viewer, { role: 'viewer' });
        (await actingAs(viewer).get(workspace.url() + '/activity')).assertInertia((page) => page.where('entries.0.detail', null));

        (await actingAs(await UserFactory.new().create()).get(workspace.url() + '/activity')).assertForbidden();
    } finally {
        vi.restoreAllMocks();
    }
});

test('settings changes and removals are recorded', async () => {
    const [workspace, machine] = await activityMachine();
    const owner = (await workspace.related<User>('owner'))!;
    const base = workspace.url() + '/machines/' + machine.id;

    (await actingAs(owner).patch(base, { name: 'web-prod', environment: 'staging' })).assertRedirect();
    (await actingAs(owner).delete(base)).assertRedirect();

    expect((await Activity.query().orderBy('id').get()).map((a) => a.only(['action', 'subject', 'meta']))).toStrictEqual([
        { action: 'machine.rename', subject: 'web-prod', meta: { from: 'web-1' } },
        { action: 'machine.environment', subject: 'web-prod', meta: { to: 'staging' } },
        { action: 'machine.remove', subject: 'web-prod', meta: null },
    ]);
});
