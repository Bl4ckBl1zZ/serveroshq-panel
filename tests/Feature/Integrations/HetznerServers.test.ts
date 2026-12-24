/** tests/Feature/Integrations/HetznerServersTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { Auth } from '@/server/auth';
import { Artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { route } from '@/server/http/router';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, travel, type AssertableInertia } from '@tests/harness';
import { daemonCsr } from '@tests/Support/Daemon';
import { FakeHetzner } from '@tests/Support/FakeHetzner';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

let sleeps: ReturnType<typeof vi.fn>;

beforeEach(() => {
    // Sleep::fake()
    sleeps = vi.fn();
    app.instance('sleep', { usleep: sleeps });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** Pest's toBe on arrays: same values, same order, same keys. */
function same(actual: unknown, expected: unknown): void {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

async function hzProject(workspace: Workspace): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'hetzner',
        label: 'Acme prod',
        credentials: { token: FakeHetzner.TOKEN },
        fingerprint: Integration.fingerprintOf('hetzner', { token: FakeHetzner.TOKEN }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function hzLinkedMachine(): Promise<[Workspace, Machine, Integration, FakeHetzner]> {
    const hetzner = FakeHetzner.install().server(42, 'web-1', '198.51.100.7', '2001:db8:42::/64');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await hzProject(workspace);
    await CloudServers.make().sync(integration);
    hetzner.calls = [];

    return [workspace, machine, integration, hetzner];
}

async function hzMachineUrl(machine: Machine, suffix: string): Promise<string> {
    return (await machine.related<Workspace>('workspace'))!.url(`/machines/${machine.id}/server${suffix}`);
}

const actions = async (): Promise<string[]> => Activity.query().orderBy('id').pluck<string>('action');

test('servers link to machines by public IPv4 or an address in their IPv6 network, and the rest wait to be imported', async () => {
    const hetzner = FakeHetzner.install().server(42, 'web-1', '198.51.100.7').server(43, 'v6-only', null, '2001:db8:43::/64').server(44, 'not-in-serveros', '198.51.100.9');
    const workspace = await WorkspaceFactory.new().create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const v6 = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    await v6.forceFill({ facts: { interfaces: [{ name: 'eth0', addresses: ['10.0.0.4/24', '2001:db8:43::1/64'] }] } }).save();
    const elsewhere = await MachineFactory.new().create({ ip_address: '198.51.100.9' });
    const integration = await hzProject(workspace);

    const rows = Object.fromEntries((await CloudServers.make().sync(integration)).map((row) => [String(row.server_id), row]));

    expect(rows['42'].machine_id).toBe(web.id);
    expect(rows['43'].machine_id).toBe(v6.id);
    expect(rows['44'].machine_id).toBeNull();
    expect((rows['44'].details as Bag).ipv4).toBe('198.51.100.9');
    expect(await (await elsewhere.fresh())!.cloudServer().first()).toBeNull();
    expect(((await integration.fresh())!.meta as Bag).servers).toBe(3);

    hetzner.servers.delete(44);
    same((await CloudServers.make().sync(integration)).map((row) => row.server_id), ['43', '42']);

    const owner = await ownerOf(workspace);
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page: AssertableInertia) =>
        page
            .where('cloudServer.integration.name', 'Hetzner Cloud')
            .where('cloudServer.integration.label', 'Acme prod')
            .where('cloudServer.server.type', 'cx22')
            .where('cloudServer.server.city', 'Falkenstein')
            .where('cloudServer.can', ['servers', 'create_servers', 'resize', 'power', 'snapshots', 'delete_servers', 'load_balancers']),
    );
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/settings`))).assertInertia((page: AssertableInertia) => page.where('cloudServer.server.id', '42'));
});

test('making a server sends Hetzner a cloud-init that installs ServerOS with a fresh join token, and links the machine when it says hello', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const hetzner = FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await hzProject(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    same((plans.json('types') as Bag[]).map((t) => t.name), ['cx22', 'cx32', 'cx42', 'cax11']);
    expect(plans.json('types.0.prices.fsn1.monthly')).toBe(4.59);
    same(plans.json('types.2.locations'), ['fsn1']);
    expect((plans.json('images') as Bag[]).find((i) => i.recommended === true)!.id).toBe('ubuntu-24.04');
    same([...new Set((plans.json('images') as Bag[]).map((i) => i.os))], ['ubuntu', 'debian']);
    expect(plans.json('keys.0.name')).toBe('sam@laptop');
    expect(plans.json('currency')).toBe('EUR');

    const made = (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'fsn1',
            type: 'cx22',
            image: 'ubuntu-24.04',
            keys: ['7'],
        })
    ).assertCreated();

    const body = hetzner.bodyOf('POST', 'servers') as Bag;
    for (const [key, value] of Object.entries({ name: 'web-3', location: 'fsn1', server_type: 'cx22', image: 'ubuntu-24.04', start_after_create: true, ssh_keys: [7] })) {
        expect(body[key], key).toEqual(value);
    }
    expect(String(body.user_data).startsWith('#cloud-config\nhostname: web-3\n')).toBe(true);
    expect(body.user_data).toContain('get.docker.com');
    const match = /--token='([a-f0-9]{64})'/.exec(String(body.user_data));
    const enrolment = await DaemonEnrolment.query().sole();
    expect(match?.[1] ?? null).not.toBeNull();
    expect(createHash('sha256').update(match![1]).digest('hex')).toBe(enrolment.token_hash);
    expect(enrolment.user_id).toBe(owner.id);

    const row = await IntegrationServer.query().sole();
    const operation = await IntegrationOperation.query().sole();
    expect(row.daemon_enrolment_id).toBe(enrolment.id);
    expect(row.machine_id).toBeNull();
    same(operation.only(['kind', 'state', 'step', 'server_id']), { kind: 'create', state: 'running', step: 'boot', server_id: row.server_id });
    same(made.json('operation.steps.1'), { key: 'boot', label: 'Start it', state: 'current' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(`${owner.name} made the server web-3 at Hetzner Cloud (CX22 in Falkenstein)`);
    Queue.assertPushed(AdvanceIntegrationOperation);

    const operations = ServerOperations.make();
    expect(await operations.advance(operation)).toBe(20);
    expect((await operation.fresh())!.step).toBe('install');
    expect(await operations.advance((await operation.fresh())!)).toBe(20);

    const dir = path.join(os.tmpdir(), 'serveros-ca-test-' + randomBytes(5).toString('hex'));
    config({ 'daemon.ca_cert': dir + '/ca.crt', 'daemon.ca_key': dir + '/ca.key', 'daemon.gateway_host': 'gateway.serveros.test' });
    await Artisan.call('daemon:ca', { action: 'init' });
    let uid: unknown;
    try {
        Auth.forgetTestUser();
        uid = (
            await postJson('/api/daemon/enrol', {
                token: match![1],
                csr: daemonCsr(),
                daemon_version: 'v0.1.0',
                protocol_majors: [1],
                facts: { hostname: 'web-3', os: 'ubuntu', interfaces: [] },
            })
        )
            .assertCreated()
            .json('machine_id');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    const machine = await Machine.query().where('uid', uid).sole();
    expect((await row.fresh())!.machine_id).toBe(machine.id);
    expect((await operation.fresh())!.state).toBe('done');
    expect((await operation.fresh())!.machine_id).toBe(machine.id);
    expect(((await ServerOperations.props((await operation.fresh())!)).steps as Bag[])[2].state).toBe('done');
});

test('a server that can’t be made says why in the form and gives its join token back', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const hetzner = FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await hzProject(workspace);
    const url = workspace.url(`/integrations/${integration.id}/servers`);

    (await actingAs(owner).postJson(url, { name: 'web 3', location: 'fsn1', type: 'cx22', image: 'ubuntu-24.04' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ name: 'Use letters, numbers and dashes, like web-3.' });
    (await actingAs(owner).postJson(url, { name: 'web-3', location: 'hel1', type: 'cx42', image: 'ubuntu-24.04' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ type: 'That server type can’t be made in this location. Pick another.' });
    (await actingAs(owner).postJson(url, { name: 'arm-1', location: 'fsn1', type: 'cax11', image: 'debian-12' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ image: 'That system doesn’t run on this server type. Pick another.' });

    hetzner.failNext('POST', 'servers', 403, { error: { code: 'resource_limit_exceeded', message: 'server limit exceeded' } });
    (await actingAs(owner).postJson(url, { name: 'web-3', location: 'fsn1', type: 'cx22', image: 'ubuntu-24.04' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ form: 'Hetzner says this project has reached a limit: server limit exceeded.' });

    expect((await DaemonEnrolment.query().sole()).expires_at!.isPast()).toBe(true);
    expect(await IntegrationOperation.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'machine.server_create').count()).toBe(0);
});

test('resizing shuts the server down, changes its type and starts it again', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    hetzner.actionPolls = 1;

    const types = (await actingAs(owner).getJson(await hzMachineUrl(machine, '/types'))).assertOk();
    same((types.json('types') as Bag[]).map((t) => t.name), ['cx32', 'cx42']);
    expect(types.json('current.name')).toBe('cx22');
    expect(types.json('types.0.monthly')).toBe(7.59);
    expect(types.json('needsPowerOff')).toBe(true);

    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/resize'), { type: 'cax11' })).assertUnprocessable().assertJsonValidationErrors('type');

    hetzner.calls = [];
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/resize'), { type: 'cx32' })).assertCreated();

    same(
        hetzner.called('POST').filter((c) => c.includes('/actions/')),
        ['POST servers/42/actions/shutdown', 'POST servers/42/actions/change_type', 'POST servers/42/actions/poweron'],
    );
    same(hetzner.bodyOf('POST', 'servers/42/actions/change_type'), { server_type: 'cx32', upgrade_disk: false });
    expect(hetzner.servers.get(42)!.status).toBe('running');

    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('done');
    expect(operation.machine_id).toBe(machine.id);
    expect(((await machine.cloudServer().first())!.details as Bag).type).toBe('cx32');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_resize').sole())).toBe(`${owner.name} started resizing web-1 from CX22 to CX32`);
});

test('a server that won’t shut down is powered off after a minute, and one already off stays off', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    Queue.fake([AdvanceIntegrationOperation]);
    hetzner.shutdownPolls = 1000;
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/resize'), { type: 'cx32', grow_disk: true })).assertCreated();
    const operation = await IntegrationOperation.query().sole();
    const operations = ServerOperations.make();

    await operations.advance(operation);
    expect(operation.step).toBe('stopping');
    expect(hetzner.called('POST')).not.toContain('POST servers/42/actions/poweroff');
    travel(61).seconds();
    await operations.advance(operation);
    expect(hetzner.called('POST')).toContain('POST servers/42/actions/poweroff');
    while ((await operations.advance(operation)) !== null) {
        // until it settles
    }
    expect((await operation.fresh())!.state).toBe('done');
    same(hetzner.bodyOf('POST', 'servers/42/actions/change_type'), { server_type: 'cx32', upgrade_disk: true });

    hetzner.servers.get(42)!.status = 'off';
    hetzner.calls = [];
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/resize'), { type: 'cx42' })).assertCreated();
    const second = (await IntegrationOperation.query().latest('id').first())!;
    while ((await operations.advance(second)) !== null) {
        // until it settles
    }
    expect((await second.fresh())!.state).toBe('done');
    same(hetzner.called('POST'), ['POST servers/42/actions/change_type']);
    expect(hetzner.servers.get(42)!.status).toBe('off');
});

test('when Hetzner can’t change the type, the resize fails with its reason and the server is started again', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    hetzner.failActions = 'change_type';

    (await actingAs(await ownerOf(workspace)).postJson(await hzMachineUrl(machine, '/resize'), { type: 'cx32' })).assertCreated();

    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('failed');
    expect(operation.error).toBe('The type wasn’t changed: cannot change to this server type. ServerOS turned it back on.');
    same(hetzner.called('POST').slice(-2), ['POST servers/42/actions/change_type', 'POST servers/42/actions/poweron']);
    expect((hetzner.servers.get(42)!.server_type as Bag).name).toBe('cx22');
    expect(((await ServerOperations.props(operation)).steps as Bag[])[1].state).toBe('failed');
});

test('restart and power cycle go through Hetzner, even with the daemon offline, and are recorded', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ last_seen_at: now().subDay(), disconnected_at: now().subDay() }).save();

    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through Hetzner Cloud.' });
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/power-cycle'))).assertOk();

    same(hetzner.called('POST'), ['POST servers/42/actions/reboot', 'POST servers/42/actions/reset']);
    same(await actions(), ['machine.server_reboot', 'machine.server_power_cycle']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_power_cycle').sole())).toBe(`${owner.name} power cycled web-1 through Hetzner Cloud`);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).postJson(await hzMachineUrl(machine, '/reboot'))).assertForbidden();
    const other = await MachineFactory.new().for(workspace).create();
    (await actingAs(owner).postJson(await hzMachineUrl(other, '/reboot'))).assertNotFound();
});

test('a read-only token is told so in plain words', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    hetzner.failNext('POST', 'servers/42/actions/reboot', 403, { error: { code: 'forbidden', message: 'insufficient permissions' } });

    (await actingAs(await ownerOf(workspace)).postJson(await hzMachineUrl(machine, '/reboot')))
        .assertUnprocessable()
        .assertJsonValidationErrors({ form: 'This token can only read. Make a Read & Write token in the Hetzner Console and connect it again.' });
    expect(await Activity.query().count()).toBe(0);
});

test('snapshots are listed for the machine’s server only, and can be taken and deleted', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    hetzner.images.set(700, { id: 700, type: 'snapshot', status: 'available', description: 'before upgrade', image_size: 1.8, disk_size: 40, created: '2026-11-20T10:00:00+00:00', created_from: { id: 42, name: 'web-1' } });
    hetzner.images.set(701, { id: 701, type: 'snapshot', status: 'available', description: 'other server', image_size: 2.0, disk_size: 40, created: '2026-11-21T10:00:00+00:00', created_from: { id: 99, name: 'other' } });

    (await actingAs(owner).getJson(await hzMachineUrl(machine, '/snapshots')))
        .assertOk()
        .assertJsonCount(1, 'snapshots')
        .assertJsonPath('snapshots.0', { id: '700', name: 'before upgrade', status: 'available', sizeGb: 1.8, diskGb: 40, createdAt: '2026-11-20T10:00:00+00:00' });

    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/snapshots'), { name: 'before resize' })).assertCreated().assertJsonPath('snapshot.status', 'creating');
    const created = hetzner.bodyOf('POST', 'servers/42/actions/create_image') as Bag;
    expect(created.description).toBe('before resize');
    expect(created.type).toBe('snapshot');

    (await actingAs(owner).deleteJson(await hzMachineUrl(machine, '/snapshots/701'))).assertNotFound();
    (await actingAs(owner).deleteJson(await hzMachineUrl(machine, '/snapshots/700'))).assertOk();

    same(hetzner.called('DELETE'), ['DELETE images/700']);
    expect(hetzner.images.has(701)).toBe(true);
    same(await actions(), ['machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server needs the machine’s name typed, and removes the machine unless asked to keep it', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    const url = await hzMachineUrl(machine, '');

    (await actingAs(owner).delete(url, { confirm: 'web-2' })).assertSessionHasErrors('confirm');
    same(hetzner.called('DELETE'), []);

    (await actingAs(owner).delete(url, { confirm: 'web-1', keep: true })).assertRedirect();
    same(hetzner.called('DELETE'), ['DELETE servers/42']);
    expect(await machine.fresh()).not.toBeNull();
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(`${owner.name} deleted the server of web-1 at Hetzner Cloud, and kept the machine`);
});

test('a server a move is under way from or to can’t be deleted, even keeping the machine', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    const url = await hzMachineUrl(machine, '');
    const other = await MachineFactory.new().for(workspace).create({ name: 'web-2' });
    const move = await MachineMove.query().create({ workspace_id: workspace.id, from_machine_id: other.id, to_machine_id: machine.id, state: 'copying' });

    for (const body of [{ confirm: 'web-1', keep: true }, { confirm: 'web-1' }]) {
        (await actingAs(owner).delete(url, body)).assertSessionHasErrors({
            confirm: 'A move from web-2 to web-1 is under way. Finish, roll back or cancel it before removing web-1.',
        });
    }
    same(hetzner.called('DELETE'), []);
    expect(await machine.fresh()).not.toBeNull();

    await move.forceFill({ state: 'cancelled' }).save();
    (await actingAs(owner).delete(url, { confirm: 'web-1', keep: true })).assertRedirect();
    same(hetzner.called('DELETE'), ['DELETE servers/42']);
});

test('deleting the server removes its machine too, by default', async () => {
    const [workspace, machine, , hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(await hzMachineUrl(machine, ''), { confirm: 'web-1' })).assertRedirect(route('workspace.machines.index', workspace.slug));
    expect(await Machine.query().find(machine.id)).toBeNull();
    same(hetzner.called('DELETE'), ['DELETE servers/42']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(`${owner.name} deleted the server of web-1 at Hetzner Cloud, and removed the machine`);
});

test('busy or failing Hetzner calls are tried again, but a POST is never sent twice after a server error', async () => {
    const [workspace, machine, integration, hetzner] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);

    hetzner.failNext('GET', 'servers', 429, { error: { code: 'rate_limit_exceeded', message: 'limit' } }, { 'Retry-After': '1' });
    hetzner.failNext('GET', 'servers', 502);
    expect((await CloudServers.make().sync(integration)).length).toBe(1);
    same(hetzner.called('GET'), ['GET servers', 'GET servers', 'GET servers']);
    // Sleep::assertSleptTimes(2)
    expect(sleeps).toHaveBeenCalledTimes(2);

    hetzner.calls = [];
    for (let i = 1; i <= 3; i++) {
        hetzner.failNext('GET', 'servers', 503);
    }
    await actingAs(owner).post(workspace.url(`/integrations/${integration.id}/check`));
    expect((await integration.fresh())!.last_error).toBe('Hetzner isn’t answering properly right now. Try again in a few minutes.');
    expect((await integration.fresh())!.status).toBe('connected');
    expect(hetzner.called('GET')).toHaveLength(3);

    hetzner.calls = [];
    hetzner.failNext('POST', 'servers/42/actions/reboot', 503);
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/reboot'))).assertUnprocessable();
    same(hetzner.called('POST'), ['POST servers/42/actions/reboot']);

    hetzner.calls = [];
    hetzner.failNext('POST', 'servers/42/actions/reboot', 429, [], { 'Retry-After': '1' });
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/reboot'))).assertOk();
    same(hetzner.called('POST'), ['POST servers/42/actions/reboot', 'POST servers/42/actions/reboot']);

    hetzner.failNext('POST', 'servers/42/actions/reboot', 429, [], { 'Retry-After': '3600' });
    (await actingAs(owner).postJson(await hzMachineUrl(machine, '/reboot'))).assertJsonValidationErrors({
        form: 'Hetzner is limiting requests from this account right now. Try again in a few minutes.',
    });
});

test('a change whose job was lost stops counting as in progress, so the machine can be resized again', async () => {
    const [workspace, machine, integration] = await hzLinkedMachine();
    const owner = await ownerOf(workspace);
    const lost = await integration.operations().create({ kind: 'resize', machine_id: machine.id, server_id: '42', state: 'running', step: 'changing', action_id: '1' });
    await lost.forceFill({ updated_at: now().subHour() }).saveQuietly();

    (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/operations/${lost.id}`)))
        .assertOk()
        .assertJsonPath('operation.state', 'failed')
        .assertJsonPath('operation.error', 'ServerOS lost track of this change. Check the server in the provider’s console.');
    expect(await ServerOperations.busy(machine)).toBe(false);

    const other = await hzProject(await WorkspaceFactory.new().create());
    (await actingAs(owner).getJson(workspace.url(`/integrations/${other.id}/operations/${lost.id}`))).assertNotFound();
});
