/** tests/Feature/MachineDiskUsageTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
});

async function diskMachine(version = 'v0.1.1-pre.19'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version }).save();

    return [workspace, machine, workspace.url() + '/machines/' + machine.id];
}

test("the machine page scans the disk and shows what's safe to clear", async () => {
    const [workspace, , url] = await diskMachine();
    const owner = await ownerOf(workspace);

    const jobId = (await actingAs(owner).postJson(`${url}/disk-usage`)).assertAccepted().assertJson({ state: 'queued', finished: false }).json('jobId') as string;
    expect(JSON.stringify(((await DaemonJob.query().findOrFail(jobId)).command as Record<string, unknown>).job)).toBe(JSON.stringify({ type: 'disk_usage' }));

    await DaemonJob.query()
        .whereKey(jobId)
        .update({
            state: 'succeeded',
            finished_at: now(),
            result: JSON.stringify({
                path: '/', total: 100, used: 90, available: 10, partial: true,
                dirs: [{ path: '/var/cache/apt', bytes: 300 * 1024 ** 2 }], journal: null, docker: null,
            }),
        });

    (await actingAs(owner).getJson(`${url}/disk-usage/${jobId}`))
        .assertOk()
        .assertJson({ state: 'succeeded', finished: true, partial: true, available: 10, dirs: [{ path: '/var/cache/apt' }] })
        .assertJsonPath('suggestions.0.command', 'apt-get clean');
});

test('only people who manage machines can scan, and only daemons that know how', async () => {
    const [workspace, , url] = await diskMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}/disk-usage`)).assertForbidden();

    const [old, , oldUrl] = await diskMachine('v0.1.1-pre.18');
    (await actingAs(await ownerOf(old)).postJson(`${oldUrl}/disk-usage`))
        .assertConflict()
        .assertJsonFragment({ error: 'Its ServerOS daemon is too old to say what’s using the disk. Update it from the machine’s page first.' });
    expect(await DaemonJob.query().count()).toBe(0);
});

test('a scan is only shown on its own machine', async () => {
    const [workspace, machine, url] = await diskMachine();
    const other = await MachineFactory.new().for(workspace).create();
    const job = await DaemonJob.query().forceCreate({ id: crypto.randomUUID(), machine_id: other.id, kind: 'disk_usage', state: 'queued' });
    const updates = await DaemonJob.query().forceCreate({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'package_updates', state: 'queued' });

    (await actingAs(await ownerOf(workspace)).getJson(`${url}/disk-usage/${job.id}`)).assertNotFound();
    (await actingAs(await ownerOf(workspace)).getJson(`${url}/disk-usage/${updates.id}`)).assertNotFound();
});
