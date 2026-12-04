/** tests/Feature/Integrations/VultrServersTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { FakeVultr } from '@tests/Support/FakeVultr';

let sleeps: ReturnType<typeof vi.fn>;

beforeEach(() => {
    // Sleep::fake()
    sleeps = vi.fn();
    app.instance('sleep', { usleep: sleeps });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function vultrAccount(workspace: Workspace): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'vultr',
        label: 'Vultr',
        credentials: { api_key: FakeVultr.KEY },
        fingerprint: Integration.fingerprintOf('vultr', { api_key: FakeVultr.KEY }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function vultrLinkedMachine(): Promise<[Workspace, Machine, Integration, FakeVultr, string]> {
    const id = FakeVultr.id(1);
    const vultr = FakeVultr.install().instance(id, 'web-1', '198.51.100.7', '2001:db8:aa::');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await vultrAccount(workspace);
    await CloudServers.make().sync(integration);
    vultr.calls = [];

    return [workspace, machine, integration, vultr, id];
}

function vultrUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url(`/machines/${machine.id}/server${path}`);
}

const actions = async (): Promise<string[]> => Activity.query().orderBy('id').pluck<string>('action');

const cloudServerOf = async (machine: Machine): Promise<IntegrationServer> => IntegrationServer.query().where('machine_id', machine.id).sole();

async function vultrConnect(workspace: Workspace, key: string = FakeVultr.KEY) {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/vultr'), { credentials: { api_key: key } });
}

test('connecting Vultr checks the key, names the account after Vultr’s and links instances by address', async () => {
    FakeVultr.install()
        .instance(FakeVultr.id(1), 'web-1', '198.51.100.7')
        .instance(FakeVultr.id(2), 'v6-only', null, '2001:db8:77::')
        .instance(FakeVultr.id(3), 'new-one', null, null, { status: 'pending', power_status: 'stopped' });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const db1 = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    await db1.forceFill({ facts: { interfaces: [{ name: 'enp1s0', addresses: ['10.0.0.4/24', '2001:db8:77::5/64'] }] } }).save();

    (await vultrConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const rows = Object.fromEntries((await IntegrationServer.query().get()).map((row) => [row.server_id, row]));
    expect(integration.label).toBe('Sam Rivera');
    expect(integration.meta).toEqual({ account: 'Sam Rivera', email: 'sam@example.com', servers: 3 });
    expect(integration.credential('api_key')).toBe(FakeVultr.KEY);
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeVultr.KEY);
    expect(rows[FakeVultr.id(1)].machine_id).toBe(web.id);
    expect(rows[FakeVultr.id(2)].machine_id).toBe(db1.id);
    expect(rows[FakeVultr.id(3)].machine_id).toBeNull();
    expect(rows[FakeVultr.id(3)].details).toMatchObject({ ipv4: null, status: 'starting' });
    expect(rows[FakeVultr.id(1)].details).toMatchObject({ type: 'vc2-1c-2gb', cores: 1, memoryGb: 2, diskGb: 55, location: 'ams', city: 'Amsterdam', country: 'NL', status: 'running' });
    Http.assertSent((request) => request.hasHeader('Authorization', 'Bearer ' + FakeVultr.KEY));
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected Sam Rivera (Vultr)');
    expect(JSON.stringify(await Activity.query().get())).not.toContain(FakeVultr.KEY);

    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page
            .where('integration.facts', [
                { label: 'Vultr account', value: 'Sam Rivera' },
                { label: 'Email', value: 'sam@example.com' },
                { label: 'Servers', value: '3' },
            ])
            .where('provider.fields.0.key', 'api_key')
            .where('provider.capabilities.2.description', 'Upgrades a linked machine to a bigger plan, in place. Vultr can’t move one to a smaller plan.'),
    );
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page) =>
        page
            .where('cloudServer.integration.name', 'Vultr')
            .where('cloudServer.rules', { powerOff: false, disk: 'always', down: false, gracefulRestart: false, snapshotsPerServer: false, sizing: 'types', powerCycleSteps: false, stopChangesIp: false, rootPassword: true }),
    );
});

test('a key Vultr turns down is never saved, and one limited to other addresses says so', async () => {
    const vultr = FakeVultr.install();
    const workspace = await WorkspaceFactory.new().create();

    (await vultrConnect(workspace, 'WRONGKEY0123456789ABCDEFGHIJKLMNOPQR')).assertSessionHasErrors({
        'credentials.api_key': 'Vultr turned the API key down. Check it’s copied in full and hasn’t been deleted.',
    });
    vultr.failNext('GET', 'account', 401, { error: 'Unauthorized IP address: 203.0.113.50', status: 401 });
    (await vultrConnect(workspace)).assertSessionHasErrors({
        'credentials.api_key': 'Vultr won’t take this key from this panel’s address. Allow it under Access control in Vultr’s API settings.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('making an instance sends base64 cloud-init that installs ServerOS, waits for it to boot, and links it when it joins', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const vultr = FakeVultr.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await vultrAccount(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    const images = plans.json('images') as Record<string, unknown>[];
    expect((plans.json('types') as Record<string, unknown>[]).map((t) => t.name)).toEqual(['vc2-1c-1gb', 'vc2-1c-2gb', 'vc2-2c-4gb', 'vc2-4c-8gb', 'voc-g-2c-8gb-50s']);
    expect((plans.json('locations') as Record<string, unknown>[]).map((l) => l.name)).toEqual(['ams', 'fra', 'ewr']);
    expect(plans.json('locations.2')).toEqual({ name: 'ewr', city: 'New Jersey', country: 'US', zone: 'North America' });
    expect(plans.json('types.0.prices.ams.monthly')).toEqual(5);
    expect(plans.json('types.3.locations')).toEqual(['fra', 'ewr']);
    expect(plans.json('types.4.cpu')).toBe('dedicated');
    expect(images.find((i) => i.recommended === true)!.id).toBe('2284');
    expect(images.map((i) => i.label)).toEqual(['Ubuntu 25.04 x64', 'Ubuntu 24.04 LTS x64', 'Ubuntu 22.04 LTS x64', 'Debian 12 x64 (bookworm)']);
    expect(plans.json('keys.0.name')).toBe('sam@laptop');
    expect(plans.json('currency')).toBe('USD');

    const key = '3b8066a7-b438-455a-9688-44afc9a3597f';
    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'ams',
            type: 'vc2-1c-2gb',
            image: '2284',
            keys: [key],
        })
    ).assertCreated();

    const body = vultr.bodyOf('POST', 'instances')!;
    expect(body).toMatchObject({
        region: 'ams',
        plan: 'vc2-1c-2gb',
        os_id: 2284,
        label: 'web-3',
        hostname: 'web-3',
        sshkey_id: [key],
        enable_ipv6: true,
        backups: 'disabled',
        tags: ['serveros'],
    });
    const userData = Buffer.from(String(body.user_data), 'base64').toString('utf8');
    expect(userData.startsWith('#cloud-config\nhostname: web-3\n')).toBe(true);
    expect(userData).toContain('get.docker.com');
    const match = /--token='([a-f0-9]{64})'/.exec(userData);
    const enrolment = await DaemonEnrolment.query().sole();
    expect(createHash('sha256').update(match?.[1] ?? '').digest('hex')).toBe(enrolment.token_hash);

    const operation = await IntegrationOperation.query().sole();
    const row = await IntegrationServer.query().sole();
    expect(operation.only(['kind', 'step', 'action_id'])).toEqual({ kind: 'create', step: 'boot', action_id: null });
    expect(row.details!.ipv4).toBeNull();
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(`${owner.name} made the server web-3 at Vultr (vc2-1c-2gb in Amsterdam)`);

    const operations = ServerOperations.make();
    expect(await operations.advance(operation)).toBe(5);
    expect(operation.step).toBe('boot');
    expect(await operations.advance(operation)).toBe(20);
    expect((await operation.fresh())!.step).toBe('install');
    expect(String((await row.fresh())!.details!.ipv4).startsWith('203.0.113.')).toBe(true);
    expect((await row.fresh())!.details!.status).toBe('running');

    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-3' });
    await CloudServers.make().claim(enrolment, machine);
    expect((await row.fresh())!.machine_id).toBe(machine.id);
    expect((await operation.fresh())!.state).toBe('done');
});

test('an instance is upgraded in place to a bigger plan, without being turned off, and only upgrades are offered', async () => {
    const [workspace, machine, , vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);

    const types = (await actingAs(owner).getJson(vultrUrl(workspace, machine, '/types'))).assertOk();
    expect((types.json('types') as Record<string, unknown>[]).map((t) => t.name)).toEqual(['vc2-2c-4gb']);
    expect(types.json('current.name')).toBe('vc2-1c-2gb');
    expect(types.json('needsPowerOff')).toBe(false);
    expect(types.json('rules')).toMatchObject({ disk: 'always', down: false });

    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/resize'), { type: 'vc2-1c-1gb' })).assertUnprocessable().assertJsonValidationErrors('type');
    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/resize'), { type: 'vc2-4c-8gb' })).assertUnprocessable().assertJsonValidationErrors('type');

    vultr.calls = [];
    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/resize'), { type: 'vc2-2c-4gb' })).assertCreated();

    expect(vultr.called('PATCH')).toEqual([`PATCH instances/${id}`]);
    expect(vultr.bodyOf('PATCH', `instances/${id}`)).toEqual({ plan: 'vc2-2c-4gb' });
    expect(vultr.called('POST')).toEqual([]);
    expect(vultr.instances[id].plan).toBe('vc2-2c-4gb');
    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('done');
    expect(operation.input!.grow_disk).toBe(true);
    expect((await ServerOperations.props(operation)).steps).toEqual([{ key: 'change', label: 'Change the type', state: 'done' }]);
    expect((await cloudServerOf(machine)).details).toMatchObject({ type: 'vc2-2c-4gb', diskGb: 80, status: 'running' });
});

test('when Vultr turns an upgrade down, it fails with the reason and nothing is switched on or off', async () => {
    const [workspace, machine, , vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);
    vultr.failNext('PATCH', `instances/${id}`, 400, { error: 'Server is currently locked', status: 400 });

    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/resize'), { type: 'vc2-2c-4gb' })).assertCreated();

    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('failed');
    expect(operation.error).toBe('Vultr is busy with something else on this server. Try again in a minute.');
    expect(vultr.called('POST')).toEqual([]);
    expect(vultr.instances[id].plan).toBe('vc2-1c-2gb');
});

test('restart reboots the instance, power cycle halts and starts it, and both need permission', async () => {
    const [workspace, machine, , vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through Vultr.' });
    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/power-cycle'))).assertOk();

    expect(vultr.called('POST')).toEqual([`POST instances/${id}/reboot`, `POST instances/${id}/halt`, `POST instances/${id}/start`]);
    expect(vultr.instances[id].power_status).toBe('running');
    expect(await actions()).toEqual(['machine.server_reboot', 'machine.server_power_cycle']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_power_cycle').sole())).toBe(`${owner.name} power cycled web-1 through Vultr`);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(vultrUrl(workspace, machine, '/power-cycle'))).assertForbidden();
    const other = await MachineFactory.new().for(workspace).create();
    (await actingAs(owner).postJson(vultrUrl(workspace, other, '/reboot'))).assertNotFound();
});

test('snapshots are the account’s, newest first, and can be taken from the machine and deleted once ready', async () => {
    const [workspace, machine, , vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);
    const older = '5359435d-28b6-4ec5-ad8f-000000000001';
    const newer = '5359435d-28b6-4ec5-ad8f-000000000002';
    vultr.snapshots[older] = FakeVultr.snapshotOf(older, 'before upgrade', 'complete', '2026-11-02T09:00:00+00:00');
    vultr.snapshots[newer] = FakeVultr.snapshotOf(newer, 'db-1 nightly', 'complete', '2026-11-20T09:00:00+00:00');

    (await actingAs(owner).getJson(vultrUrl(workspace, machine, '/snapshots')))
        .assertOk()
        .assertJsonPath('snapshots.0', { id: newer, name: 'db-1 nightly', status: 'available', sizeGb: 2, diskGb: 50, createdAt: '2026-11-20T09:00:00+00:00' })
        .assertJsonPath('snapshots.1.id', older);

    const taken = (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/snapshots'), { name: 'before resize' })).assertCreated();
    expect(taken.json('snapshot.status')).toBe('creating');
    expect(vultr.bodyOf('POST', 'snapshots')).toEqual({ instance_id: id, description: 'before resize' });

    (await actingAs(owner).deleteJson(vultrUrl(workspace, machine, '/snapshots/' + String(taken.json('snapshot.id'))))).assertJsonValidationErrors({
        form: 'It’s still being taken. Delete it once it’s ready.',
    });
    (await actingAs(owner).deleteJson(vultrUrl(workspace, machine, '/snapshots/' + older))).assertOk();

    expect(vultr.called('DELETE')).toEqual([`DELETE snapshots/${older}`]);
    expect(Object.keys(vultr.snapshots)).toHaveLength(2);
    expect(await actions()).toEqual(['machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server destroys the instance and can keep the machine', async () => {
    const [workspace, machine, , vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(vultrUrl(workspace, machine, ''), { confirm: 'web-2' })).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(vultrUrl(workspace, machine, ''), { confirm: 'web-1', keep: true })).assertRedirect();

    expect(vultr.called('DELETE')).toEqual([`DELETE instances/${id}`]);
    expect(vultr.instances).toEqual({});
    expect(await machine.fresh()).not.toBeNull();
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(
        `${owner.name} deleted the server of web-1 at Vultr, and kept the machine`,
    );
});

test('busy Vultr reads are tried again, but a POST is never sent twice after a server error', async () => {
    const [workspace, machine, integration, vultr, id] = await vultrLinkedMachine();
    const owner = await ownerOf(workspace);

    vultr.failNext('GET', 'instances', 429, { error: 'Rate limit reached', status: 429 }, { 'Retry-After': '1' });
    vultr.failNext('GET', 'instances', 503);
    expect((await CloudServers.make().sync(integration)).length).toBe(1);
    expect(vultr.called('GET')).toEqual(['GET instances', 'GET instances', 'GET instances']);
    expect(sleeps).toHaveBeenCalledTimes(2);

    vultr.calls = [];
    vultr.failNext('POST', `instances/${id}/reboot`, 500);
    (await actingAs(owner).postJson(vultrUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'Vultr isn’t answering properly right now. Try again in a few minutes.',
    });
    expect(vultr.called('POST')).toEqual([`POST instances/${id}/reboot`]);
});
