/** tests/Feature/Integrations/DigitalOceanServersTest.php */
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
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, route } from '@tests/harness';
import { FakeDigitalOcean } from '@tests/Support/FakeDigitalOcean';

let sleeps: ReturnType<typeof vi.fn>;

beforeEach(() => {
    // Sleep::fake()
    sleeps = vi.fn();
    app.instance('sleep', { usleep: sleeps });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function oceanTeam(workspace: Workspace): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'digitalocean',
        label: 'Acme',
        credentials: { token: FakeDigitalOcean.TOKEN },
        fingerprint: Integration.fingerprintOf('digitalocean', { token: FakeDigitalOcean.TOKEN }),
        meta: { team: 'Acme', servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function oceanLinkedMachine(): Promise<[Workspace, Machine, Integration, FakeDigitalOcean]> {
    const fake = FakeDigitalOcean.install().droplet(101, 'web-1', '198.51.100.7', '2001:db8:101::1');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await oceanTeam(workspace);
    await CloudServers.make().sync(integration);
    fake.calls = [];

    return [workspace, machine, integration, fake];
}

function oceanUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url(`/machines/${machine.id}/server${path}`);
}

const actions = async (): Promise<string[]> => Activity.query().orderBy('id').pluck<string>('action');

async function oceanConnect(workspace: Workspace, token: string = FakeDigitalOcean.TOKEN) {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/digitalocean'), { credentials: { token } });
}

test('connecting DigitalOcean checks the token, names the account after the team and links droplets by address', async () => {
    FakeDigitalOcean.install().droplet(101, 'web-1', '198.51.100.7').droplet(102, 'v6-only', null, '2001:db8:66::1').droplet(103, 'spare', '198.51.100.9');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const db1 = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    await db1.forceFill({ facts: { interfaces: [{ name: 'eth0', addresses: ['10.0.0.4/24', '2001:db8:66::1/64'] }] } }).save();

    (await oceanConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const rows = Object.fromEntries((await IntegrationServer.query().get()).map((row) => [row.server_id, row]));
    expect(integration.label).toBe('Acme');
    expect(integration.meta).toEqual({ team: 'Acme', email: 'sam@example.com', servers: 3, droplet_limit: 25 });
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeDigitalOcean.TOKEN);
    expect(rows['101'].machine_id).toBe(web.id);
    expect(rows['102'].machine_id).toBe(db1.id);
    expect(rows['103'].machine_id).toBeNull();
    expect(rows['101'].details).toMatchObject({ type: 's-1vcpu-2gb', cores: 1, memoryGb: 2, diskGb: 50, location: 'ams3', city: 'Amsterdam', country: 'NL', ipv4: '198.51.100.7', status: 'running' });
    Http.assertSent((request) => request.hasHeader('Authorization', 'Bearer ' + FakeDigitalOcean.TOKEN));
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected Acme (DigitalOcean)');
    expect(JSON.stringify(await Activity.query().get())).not.toContain(FakeDigitalOcean.TOKEN);

    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page
            .where('integration.facts', [
                { label: 'Team', value: 'Acme' },
                { label: 'Email', value: 'sam@example.com' },
                { label: 'Droplets', value: '3' },
                { label: 'Droplet limit', value: '25' },
            ])
            .where('provider.fields.0.secret', true)
            .where('provider.capabilities.2.description', 'Moves a linked machine to another droplet size. Change only CPU and RAM to keep the way back, or grow the disk for good.'),
    );
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page) =>
        page
            .where('cloudServer.integration.name', 'DigitalOcean')
            .where('cloudServer.rules', { powerOff: true, disk: 'optional', down: true, gracefulRestart: true, snapshotsPerServer: true, sizing: 'types', powerCycleSteps: false, stopChangesIp: false, rootPassword: true }),
    );
});

test('a token DigitalOcean turns down is never saved', async () => {
    FakeDigitalOcean.install();
    const workspace = await WorkspaceFactory.new().create();

    (await oceanConnect(workspace, 'wrong-digitalocean-token-for-tests')).assertSessionHasErrors({
        'credentials.token': 'DigitalOcean turned the token down. Check it’s copied in full and hasn’t been deleted.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('making a droplet sends a cloud-init that installs ServerOS, follows its create action, and links it when it joins', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const fake = FakeDigitalOcean.install();
    fake.actionPolls = 1;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await oceanTeam(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    const types = plans.json('types') as Record<string, unknown>[];
    const images = plans.json('images') as Record<string, unknown>[];
    expect(types.map((t) => t.name)).toEqual(['s-1vcpu-1gb', 's-1vcpu-2gb', 's-2vcpu-4gb', 'g-2vcpu-8gb']);
    expect((plans.json('locations') as Record<string, unknown>[]).map((l) => l.name)).toEqual(['ams3', 'fra1']);
    expect(plans.json('locations.0')).toEqual({ name: 'ams3', city: 'Amsterdam', country: 'NL', zone: null });
    expect(plans.json('types.1.prices.fra1')).toEqual({ monthly: 12, hourly: 0.01786 });
    expect(plans.json('types.3.cpu')).toBe('dedicated');
    expect(plans.json('types.3.locations')).toEqual(['ams3']);
    expect(images.find((i) => i.recommended === true)!.id).toBe('ubuntu-24-04-x64');
    expect([...new Set(images.map((i) => i.os))]).toEqual(['ubuntu', 'debian']);
    expect(plans.json('keys.0')).toEqual({ id: '512190', name: 'sam@laptop', fingerprint: '3b:16:bf:e4' });
    expect(plans.json('currency')).toBe('USD');

    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'fra1',
            type: 'g-2vcpu-8gb',
            image: 'ubuntu-24-04-x64',
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ type: 'That server type can’t be made in this location. Pick another.' });

    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'ams3',
            type: 's-1vcpu-2gb',
            image: 'ubuntu-24-04-x64',
            keys: ['512190'],
        })
    ).assertCreated();

    const body = fake.bodyOf('POST', 'droplets')!;
    expect(body).toMatchObject({ name: 'web-3', region: 'ams3', size: 's-1vcpu-2gb', image: 'ubuntu-24-04-x64', ssh_keys: [512190], ipv6: true, backups: false });
    expect(body.user_data.startsWith('#cloud-config\nhostname: web-3\n')).toBe(true);
    expect(body.user_data).toContain('get.docker.com');
    const match = /--token='([a-f0-9]{64})'/.exec(body.user_data);
    const enrolment = await DaemonEnrolment.query().sole();
    expect(createHash('sha256').update(match?.[1] ?? '').digest('hex')).toBe(enrolment.token_hash);

    const operation = await IntegrationOperation.query().sole();
    const row = await IntegrationServer.query().sole();
    expect(operation.only(['kind', 'step', 'server_id'])).toEqual({ kind: 'create', step: 'boot', server_id: '7000' });
    expect(operation.action_id).not.toBeNull();
    expect(row.daemon_enrolment_id).toBe(enrolment.id);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(
        `${owner.name} made the server web-3 at DigitalOcean (s-1vcpu-2gb in Amsterdam)`,
    );

    const operations = ServerOperations.make();
    expect(await operations.advance(operation)).toBe(5);
    expect(operation.step).toBe('boot');
    expect(await operations.advance(operation)).toBe(20);
    expect((await operation.fresh())!.step).toBe('install');
    expect((await row.fresh())!.details!.ipv4).toBe('203.0.113.0');
    expect((await row.fresh())!.details!.ipv6).toBe('2001:db8:1b58::1/124');

    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-3' });
    await CloudServers.make().claim(enrolment, machine);
    expect((await row.fresh())!.machine_id).toBe(machine.id);
    expect((await operation.fresh())!.state).toBe('done');
});

test('a CPU and RAM resize shuts the droplet down, keeps its disk so it can go back down, and starts it again', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);
    fake.actionPolls = 1;

    const types = (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/types'))).assertOk();
    expect((types.json('types') as Record<string, unknown>[]).map((t) => t.name)).toEqual(['s-2vcpu-4gb']);
    expect(types.json('current.name')).toBe('s-1vcpu-2gb');
    expect(types.json('types.0.monthly')).toEqual(24);
    expect(types.json('needsPowerOff')).toBe(true);
    expect(types.json('rules.disk')).toBe('optional');

    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/resize'), { type: 's-1vcpu-1gb' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ type: 'This server can’t move to that type. Pick another from the list.' });

    fake.calls = [];
    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/resize'), { type: 's-2vcpu-4gb' })).assertCreated();

    expect(fake.actionsAsked()).toEqual(['shutdown', 'resize', 'power_on']);
    expect(fake.bodyOf('POST', 'droplets/101/actions', 'resize')).toEqual({ type: 'resize', size: 's-2vcpu-4gb', disk: false });
    expect(fake.droplets.get(101)!.status).toBe('active');
    expect(fake.droplets.get(101)!.disk).toBe(50);
    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('done');
    expect(((await ServerOperations.props(operation)).steps as Record<string, unknown>[]).map((s) => s.key)).toEqual(['stop', 'change', 'start']);
    expect((await IntegrationServer.query().where('machine_id', machine.id).sole()).details).toMatchObject({ type: 's-2vcpu-4gb', cores: 2, diskGb: 50 });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_resize').sole())).toBe(
        `${owner.name} started resizing web-1 from s-1vcpu-2gb to s-2vcpu-4gb`,
    );

    const back = (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/types'))).assertOk();
    expect((back.json('types') as Record<string, unknown>[]).map((t) => t.name)).toEqual(['s-1vcpu-2gb']);
});

test('growing the disk is for good: smaller sizes are no longer offered', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/resize'), { type: 's-2vcpu-4gb', grow_disk: true })).assertCreated();

    expect(fake.bodyOf('POST', 'droplets/101/actions', 'resize')).toEqual({ type: 'resize', size: 's-2vcpu-4gb', disk: true });
    expect(fake.droplets.get(101)!.disk).toBe(80);
    expect((await IntegrationOperation.query().sole()).state).toBe('done');
    (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/types'))).assertOk().assertJsonPath('types', []);
});

test('when DigitalOcean can’t resize, the droplet is started again and the reason is kept', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);
    fake.failActions = 'resize';

    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/resize'), { type: 's-2vcpu-4gb' })).assertCreated();

    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('failed');
    expect(operation.error).toBe('The type wasn’t changed: DigitalOcean couldn’t finish it. ServerOS turned it back on.');
    expect(fake.actionsAsked().slice(-2)).toEqual(['resize', 'power_on']);
    expect(fake.droplets.get(101)!.size_slug).toBe('s-1vcpu-2gb');
});

test('restart and power cycle are droplet actions, need permission and are recorded', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through DigitalOcean.' });
    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/power-cycle'))).assertOk();

    expect(fake.actionsAsked()).toEqual(['reboot', 'power_cycle']);
    expect(await actions()).toEqual(['machine.server_reboot', 'machine.server_power_cycle']);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(oceanUrl(workspace, machine, '/reboot'))).assertForbidden();

    fake.failNext('POST', 'droplets/101/actions', 403, { id: 'forbidden', message: 'You are not authorized to perform this operation' });
    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'DigitalOcean says this token can’t do that. Make a token with Full Access, or with write scopes for droplets, and connect it again.',
    });
    fake.failNext('POST', 'droplets/101/actions', 422, { id: 'unprocessable_entity', message: 'Droplet already has a pending event.' });
    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'DigitalOcean is busy with another action on this droplet. Try again in a minute.',
    });
    expect(await Activity.query().count()).toBe(2);
});

test('snapshots list the droplet’s own, show one being taken, and only finished ones can be deleted', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);
    fake.snapshots.set(880, FakeDigitalOcean.snapshotOf(880, 'before upgrade', 101, 50, '2026-11-20T10:00:00Z'));
    fake.snapshots.set(881, FakeDigitalOcean.snapshotOf(881, 'someone else', 999));

    (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/snapshots')))
        .assertOk()
        .assertJsonPath('snapshots', [{ id: '880', name: 'before upgrade', status: 'available', sizeGb: 2.36, diskGb: 50, createdAt: '2026-11-20T10:00:00Z' }]);

    const taken = (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/snapshots'), { name: 'before resize' })).assertCreated();
    const pending = String(taken.json('snapshot.id'));
    expect(taken.json('snapshot.status')).toBe('creating');
    expect(pending.startsWith('action-')).toBe(true);
    expect(fake.bodyOf('POST', 'droplets/101/actions', 'snapshot')).toEqual({ type: 'snapshot', name: 'before resize' });

    let list = (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/snapshots'))).assertOk();
    expect((list.json('snapshots') as Record<string, unknown>[]).map((s) => s.id)).toEqual([pending, '880']);
    (await actingAs(owner).deleteJson(oceanUrl(workspace, machine, '/snapshots/' + pending))).assertJsonValidationErrors({
        form: 'It’s still being taken. Delete it once it’s ready.',
    });

    fake.settle();
    list = (await actingAs(owner).getJson(oceanUrl(workspace, machine, '/snapshots'))).assertOk();
    expect((list.json('snapshots') as Record<string, unknown>[]).map((s) => s.name)).toEqual(['before resize', 'before upgrade']);

    (await actingAs(owner).deleteJson(oceanUrl(workspace, machine, '/snapshots/881'))).assertNotFound();
    (await actingAs(owner).deleteJson(oceanUrl(workspace, machine, '/snapshots/880'))).assertOk();
    expect(fake.called('DELETE')).toEqual(['DELETE snapshots/880']);
    expect(fake.snapshots.has(881)).toBe(true);
    expect(await actions()).toEqual(['machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server deletes the droplet and the machine', async () => {
    const [workspace, machine, , fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(oceanUrl(workspace, machine, ''), { confirm: 'web-1' })).assertRedirect(route('workspace.machines.index', { workspace: workspace.slug }));

    expect(fake.called('DELETE')).toEqual(['DELETE droplets/101']);
    expect(fake.droplets.size).toBe(0);
    expect(await Machine.query().find(machine.id)).toBeNull();
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(
        `${owner.name} deleted the server of web-1 at DigitalOcean, and removed the machine`,
    );
});

test('busy DigitalOcean reads are tried again, but an action is never sent twice after a server error', async () => {
    const [workspace, machine, integration, fake] = await oceanLinkedMachine();
    const owner = await ownerOf(workspace);

    fake.failNext('GET', 'droplets', 429, { id: 'too_many_requests', message: 'API Rate limit exceeded.' }, { 'ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1) });
    fake.failNext('GET', 'droplets', 502);
    expect((await CloudServers.make().sync(integration)).length).toBe(1);
    expect(fake.called('GET')).toEqual(['GET droplets', 'GET droplets', 'GET droplets']);
    expect(sleeps).toHaveBeenCalledTimes(2);

    fake.calls = [];
    fake.failNext('POST', 'droplets/101/actions', 503);
    (await actingAs(owner).postJson(oceanUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'DigitalOcean isn’t answering properly right now. Try again in a few minutes.',
    });
    expect(fake.called('POST')).toEqual(['POST droplets/101/actions']);
});
