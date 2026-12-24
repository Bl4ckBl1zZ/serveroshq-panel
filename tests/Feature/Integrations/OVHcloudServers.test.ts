/** tests/Feature/Integrations/OVHcloudServersTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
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
import { OVHcloudClient } from '@/server/support/Integrations/OVHcloud/OVHcloudClient';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, type TestResponse } from '@tests/harness';
import { FakeOVHcloud } from '@tests/Support/FakeOVHcloud';

type Row = Record<string, unknown>;

/** Pest's toBe on arrays: same values, same order, same keys. */
function same(actual: unknown, expected: unknown): void {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

let sleeps: ReturnType<typeof vi.fn>;

beforeEach(() => {
    // Sleep::fake()
    sleeps = vi.fn();
    app.instance('sleep', { usleep: sleeps });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function ovhAccount(workspace: Workspace): Promise<Integration> {
    const credentials = FakeOVHcloud.credentials('ovh-eu', FakeOVHcloud.PROJECT);

    return workspace.integrations().create({
        provider: 'ovhcloud',
        label: 'Acme production',
        credentials,
        fingerprint: Integration.fingerprintOf('ovhcloud', credentials),
        meta: { project: FakeOVHcloud.PROJECT, projectName: 'Acme production', endpoint: 'ovh-eu', subsidiary: 'FR', currency: 'EUR', servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function ovhLinkedMachine(flavor = 'b2-7'): Promise<[Workspace, Machine, Integration, FakeOVHcloud, string]> {
    const id = FakeOVHcloud.id(1);
    const ovh = FakeOVHcloud.install().instance(id, 'web-1', '198.51.100.7', '2001:db8:aa::7', { flavor });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await ovhAccount(workspace);
    await CloudServers.make().sync(integration);
    ovh.calls = [];

    return [workspace, machine, integration, ovh, id];
}

function ovhUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url(`/machines/${machine.id}/server${path}`);
}

function ovhProject(rest = ''): string {
    return 'cloud/project/' + FakeOVHcloud.PROJECT + rest;
}

const actions = async (): Promise<string[]> => Activity.query().orderBy('id').pluck<string>('action');

const cloudServerOf = async (machine: Machine): Promise<IntegrationServer> => IntegrationServer.query().where('machine_id', machine.id).sole();

async function ovhConnect(workspace: Workspace, credentials: Record<string, string> = {}): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/ovhcloud'), { credentials: { ...FakeOVHcloud.credentials(), ...credentials } });
}

test('connecting OVHcloud signs every call on OVHcloud’s clock, picks the only project and links instances and dedicated servers by address', async () => {
    const ovh = FakeOVHcloud.install()
        .instance(FakeOVHcloud.id(1), 'web-1', '198.51.100.7')
        .instance(FakeOVHcloud.id(2), 'v6-only', null, '2001:db8:77::5')
        .instance(FakeOVHcloud.id(3), 'new-one', null, null, { status: 'BUILD', region: 'SBG5', flavor: 'd2-2' })
        .dedicatedServer('ns3012345.ip-51-68-1.eu', '51.68.1.2');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const dbMachine = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    await dbMachine.forceFill({ facts: { interfaces: [{ name: 'ens3', addresses: ['10.0.0.4/24', '2001:db8:77::5/64'] }] } }).save();
    const neighbour = await MachineFactory.new().for(workspace).create({ name: 'db-2', ip_address: '10.0.0.5' });
    await neighbour.forceFill({ facts: { interfaces: [{ name: 'ens3', addresses: ['2001:db8:77::6/64'] }] } }).save();
    const metal = await MachineFactory.new().for(workspace).create({ name: 'metal-1', ip_address: '51.68.1.2' });

    (await ovhConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const rows = Object.fromEntries((await IntegrationServer.query().get()).map((row) => [row.server_id, row]));
    expect(integration.label).toBe('Acme production');
    same(integration.credentials, FakeOVHcloud.credentials('ovh-eu', FakeOVHcloud.PROJECT));
    same(integration.meta, {
        account: 'sr12345-ovh',
        project: FakeOVHcloud.PROJECT,
        projectName: 'Acme production',
        endpoint: 'ovh-eu',
        subsidiary: 'FR',
        currency: 'EUR',
        servers: 4,
        dedicated: 1,
    });
    const stored = String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials);
    expect(stored).not.toContain(FakeOVHcloud.APPLICATION_SECRET);
    expect(stored).not.toContain(FakeOVHcloud.CONSUMER_KEY);
    expect(rows[FakeOVHcloud.id(1)].machine_id).toBe(web.id);
    expect(rows[FakeOVHcloud.id(2)].machine_id).toBe(dbMachine.id);
    expect(rows[FakeOVHcloud.id(3)].machine_id).toBeNull();
    expect(rows[FakeOVHcloud.id(3)].details).toMatchObject({ ipv4: null, status: 'starting', type: 'd2-2', city: 'Strasbourg' });
    expect(rows[FakeOVHcloud.id(1)].details).toMatchObject({ type: 'b2-7', cores: 2, memoryGb: 7, diskGb: 50, location: 'GRA11', city: 'Gravelines', country: 'FR', status: 'running', ipv6: null });
    expect((rows[FakeOVHcloud.id(2)].details as Row).ipv6).toBe('2001:db8:77::5/128');
    expect(rows['dedicated:ns3012345.ip-51-68-1.eu'].machine_id).toBe(metal.id);
    expect(rows['dedicated:ns3012345.ip-51-68-1.eu'].details).toMatchObject({
        status: 'running',
        type: 'rise-1',
        typeLabel: 'RISE-1 - Intel Xeon-E 2386G',
        cores: 6,
        memoryGb: 32,
        diskGb: 1024,
        location: 'rbx8',
        city: 'Roubaix',
        country: 'FR',
        ipv4: '51.68.1.2',
        ipv6: '2001:41d0:303:1a00::/56',
    });
    expect(await (await neighbour.fresh())!.related('cloudServer')).toBeNull();

    const signed = ovh.calls.filter((call) => !['auth/time', 'order/catalog/public/cloud'].includes(call.path));
    expect(signed).not.toHaveLength(0);
    expect(signed.every((call) => call.host === 'eu.api.ovh.com' && Math.abs(Math.trunc(Number(call.headers['X-Ovh-Timestamp'])) - ovh.now()) <= 2)).toBe(true);
    expect(ovh.clockReads).toBe(1);
    const me = signed.find((call) => call.path === 'me')!;
    expect(me.headers['X-Ovh-Signature']).toBe(
        '$1$' +
            createHash('sha1')
                .update(FakeOVHcloud.APPLICATION_SECRET + '+' + FakeOVHcloud.CONSUMER_KEY + '+GET+https://eu.api.ovh.com/1.0/me++' + me.headers['X-Ovh-Timestamp'])
                .digest('hex'),
    );

    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected Acme production (OVHcloud)');
    const activities = JSON.stringify(await Activity.query().get());
    expect(activities).not.toContain(FakeOVHcloud.APPLICATION_SECRET);
    expect(activities).not.toContain(FakeOVHcloud.CONSUMER_KEY);

    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page
            .where('integration.facts', [
                { label: 'Project', value: 'Acme production' },
                { label: 'OVHcloud account', value: 'sr12345-ovh' },
                { label: 'Region', value: 'Europe' },
                { label: 'Servers', value: '4' },
                { label: 'Dedicated servers, listed only', value: '1' },
            ])
            .where('usage', [
                'db-1, metal-1, web-1 are linked to their servers here.',
                'On those machines you can resize, restart, power cycle, take snapshots and delete the server from ServerOS.',
                '1 dedicated server is listed here. ServerOS only reads it.',
                'metal-1 is on a dedicated server, so it has no server actions here.',
            ])
            .where('provider.fields.0.key', 'endpoint')
            .where('provider.fields.0.value', 'ovh-eu')
            .where(
                'provider.fields.0.options.1.link',
                'https://ca.api.ovh.com/createToken/?GET=/me&GET=/cloud/project&GET=/cloud/project/*&GET=/dedicated/server&GET=/dedicated/server/*&POST=/cloud/project/*&DELETE=/cloud/project/*',
            )
            .where('provider.fields.2.value', null)
            .where('provider.fields.2.secret', true)
            .where('provider.fields.4.required', false)
            .where('provider.fields.1.required', true)
            .etc(),
    );
    const props = (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).getContent();
    expect(props).not.toContain(FakeOVHcloud.APPLICATION_SECRET);
    expect(props).not.toContain(FakeOVHcloud.CONSUMER_KEY);
    expect(props).not.toContain(FakeOVHcloud.APPLICATION_KEY);

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page) =>
        page
            .where('cloudServer.integration.name', 'OVHcloud')
            .where('cloudServer.can', ['servers', 'create_servers', 'resize', 'power', 'snapshots', 'delete_servers'])
            .where('cloudServer.rules.powerOff', false)
            .where('cloudServer.rules.disk', 'always')
            .where('cloudServer.rules.down', true)
            .where('cloudServer.rules.gracefulRestart', true)
            .where('cloudServer.rules.snapshotsPerServer', true),
    );
    (await actingAs(owner).get(workspace.url(`/machines/${metal.id}`))).assertInertia((page) => page.where('cloudServer.can', ['servers']));
});

test('a dedicated server is only read: restart, resize, snapshots and delete aren’t offered', async () => {
    const ovh = FakeOVHcloud.install().dedicatedServer('ns3012345.ip-51-68-1.eu', '51.68.1.2', 'gra2', 'poweroff');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const metal = await MachineFactory.new().for(workspace).create({ name: 'metal-1', ip_address: '51.68.1.2' });
    const integration = await ovhAccount(workspace);
    const rows = await CloudServers.make().sync(integration);
    ovh.calls = [];

    expect(rows).toHaveLength(1);
    expect(rows[0].details).toMatchObject({ status: 'off', city: 'Gravelines' });
    (await actingAs(owner).postJson(ovhUrl(workspace, metal, '/reboot'))).assertNotFound();
    (await actingAs(owner).postJson(ovhUrl(workspace, metal, '/power-cycle'))).assertNotFound();
    (await actingAs(owner).getJson(ovhUrl(workspace, metal, '/types'))).assertNotFound();
    (await actingAs(owner).getJson(ovhUrl(workspace, metal, '/snapshots'))).assertNotFound();
    (await actingAs(owner).delete(ovhUrl(workspace, metal, ''), { confirm: 'metal-1' })).assertNotFound();
    expect(ovh.called()).toStrictEqual([]);
});

test('keys that can’t read dedicated servers still connect, with only the project’s instances', async () => {
    const ovh = FakeOVHcloud.install().instance(FakeOVHcloud.id(1), 'web-1', '198.51.100.7').dedicatedServer('ns1.ip-51-68-1.eu', '51.68.1.2');
    ovh.denied = ['GET dedicated/server', 'GET dedicated/server/*'];
    const workspace = await WorkspaceFactory.new().create();

    (await ovhConnect(workspace)).assertSessionHasNoErrors();

    expect(((await Integration.query().sole()).meta as Row).dedicated).toBe(0);
    expect(await IntegrationServer.query().pluck<string>('server_id')).toStrictEqual([FakeOVHcloud.id(1)]);
});

test('keys OVHcloud turns down are never saved, and each refusal lands on the field to fix', async () => {
    const ovh = FakeOVHcloud.install();
    const workspace = await WorkspaceFactory.new().create();

    (await ovhConnect(workspace, { consumer_key: 'wrongconsumerkey0123456789abcdef' })).assertSessionHasErrors({
        'credentials.consumer_key': 'OVHcloud turned the consumer key down. It may have expired or been revoked. Make new keys and connect again.',
    });
    (await ovhConnect(workspace, { application_secret: 'wrongsecret0123456789abcdefabcd' })).assertSessionHasErrors({
        'credentials.application_secret': 'OVHcloud turned the application secret down. Check it’s copied in full.',
    });
    (await ovhConnect(workspace, { application_key: 'wrongappkey0123' })).assertSessionHasErrors({
        'credentials.application_key': 'OVHcloud doesn’t know this application key. Check it’s copied in full and that the region is where you made it.',
    });
    (await ovhConnect(workspace, { endpoint: 'ovh-asia' })).assertSessionHasErrors('credentials.endpoint');

    ovh.denied = ['GET cloud/project'];
    (await ovhConnect(workspace)).assertSessionHasErrors({
        'credentials.application_key': 'These keys aren’t allowed to do that. Make new keys from the link in the connect form, which asks for what ServerOS needs.',
    });
    ovh.denied = [];

    ovh.projects['b2c3d4e5f60718293a4b5c6d7e8f9001'] = { description: 'Staging', status: 'ok' };
    ovh.projects['c3d4e5f60718293a4b5c6d7e8f900112'] = { description: 'Old', status: 'deleted' };
    const refused = (await ovhConnect(workspace)).assertSessionHasErrors({
        'credentials.project': 'This account has more than one Public Cloud project. Paste the ID of the one to connect.',
    });
    expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('Acme production');
    expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('b2c3d4e5f60718293a4b5c6d7e8f9001');
    (await ovhConnect(workspace, { project: 'ffffffffffffffffffffffffffffffff' })).assertSessionHasErrors({
        'credentials.project': 'These keys can’t see a Public Cloud project with that ID. Check it, or leave it empty when the account has one project.',
    });

    expect(await Integration.query().count()).toBe(0);

    (await ovhConnect(workspace, { project: 'b2c3d4e5f60718293a4b5c6d7e8f9001' })).assertSessionHasNoErrors();
    (await ovhConnect(workspace, { project: FakeOVHcloud.PROJECT })).assertSessionHasNoErrors();
    expect(await Integration.query().orderBy('id').pluck<string>('label')).toStrictEqual(['Staging', 'Acme production']);

    delete ovh.projects['b2c3d4e5f60718293a4b5c6d7e8f9001'];
    (await ovhConnect(workspace)).assertSessionHasErrors({ 'credentials.application_key': 'This account is connected already, as Acme production.' });
    expect(await Integration.query().count()).toBe(2);
});

test('the endpoint picks the API: OVHcloud US is signed against its own address', async () => {
    const ovh = FakeOVHcloud.install();
    const workspace = await WorkspaceFactory.new().create();

    (await ovhConnect(workspace, { endpoint: 'ovh-us' })).assertSessionHasNoErrors();

    expect([...new Set(ovh.calls.map((call) => call.host))]).toStrictEqual(['api.us.ovhcloud.com']);
    expect(((await Integration.query().sole()).meta as Row).endpoint).toBe('ovh-us');
});

test('a clock OVHcloud says is off is read again on the next call', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);
    ovh.failNext('POST', ovhProject(`/instance/${id}/reboot`), 400, { errorCode: 'QUERY_TIME_OUT', message: 'Query out of time', class: 'Client::BadRequest' });
    const reads = ovh.clockReads;

    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({ form: 'OVHcloud says the request’s clock was off. Try again.' });
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/reboot'))).assertOk();

    expect(ovh.clockReads).toBe(reads + 1);
});

test('making an instance looks up the flavor and image in its region, sends cloud-init that installs ServerOS, and links it when it joins', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const ovh = FakeOVHcloud.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await ovhAccount(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    const images = plans.json('images') as Row[];
    expect((plans.json('types') as Row[]).map((t) => t.name)).toStrictEqual(['d2-2', 'd2-4', 'b2-7', 'c2-7', 'b2-15', 'b2-7-flex', 'b2-15-flex']);
    expect((plans.json('locations') as Row[]).map((l) => l.name)).toStrictEqual(['GRA11', 'SBG5', 'BHS5']);
    expect(plans.json('locations.2')).toStrictEqual({ name: 'BHS5', city: 'Beauharnois', country: 'CA', zone: 'NA' });
    expect(plans.json('types.0.cpu')).toBe('shared');
    expect(plans.json('types.2.cpu')).toBe('dedicated');
    expect(plans.json('types.2')).toMatchObject({ cores: 2, memoryGb: 7, diskGb: 50, locations: ['BHS5', 'GRA11', 'SBG5'] });
    expect(plans.json('types.2.prices.GRA11')).toEqual({ monthly: 49.71, hourly: 0.0681 });
    expect(plans.json('types.4.locations')).toStrictEqual(['GRA11', 'SBG5']);
    expect(images.map((i) => i.id)).toStrictEqual(['Ubuntu 25.04', 'Ubuntu 24.04', 'Ubuntu 22.04', 'Debian 12', 'Debian 11']);
    expect(images.find((i) => i.recommended === true)!.id).toBe('Ubuntu 24.04');
    expect((plans.json('keys') as Row[]).map((k) => k.name)).toStrictEqual(['sam@laptop', 'ci-deploy']);
    expect(plans.json('currency')).toBe('EUR');

    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'SBG5',
            type: 'b2-7',
            image: 'Ubuntu 24.04',
            keys: ['c2FtQGxhcHRvcA==', 'Y2ktZGVwbG95'],
        })
    ).assertCreated();

    const body = ovh.bodyOf('POST', ovhProject('/instance'))!;
    expect(body).toMatchObject({
        name: 'web-3',
        region: 'SBG5',
        flavorId: FakeOVHcloud.flavorId('SBG5', 'b2-7'),
        imageId: FakeOVHcloud.imageId('SBG5', 'Ubuntu 24.04'),
        monthlyBilling: false,
        sshKeyId: 'c2FtQGxhcHRvcA==',
    });
    const userData = String(body.userData);
    expect(userData.startsWith('#cloud-config\nssh_authorized_keys:\n  - "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeCiKeyForTestsOnly ci@deploy"\nhostname: web-3\n')).toBe(true);
    expect(userData).toContain('get.docker.com');
    expect(userData).not.toContain('FakeLaptopKey');
    const match = /--token='([a-f0-9]{64})'/.exec(userData);
    const enrolment = await DaemonEnrolment.query().sole();
    expect(createHash('sha256').update(match?.[1] ?? '').digest('hex')).toBe(enrolment.token_hash);

    const operation = await IntegrationOperation.query().sole();
    const row = await IntegrationServer.query().sole();
    expect(operation.only(['kind', 'step', 'action_id'])).toStrictEqual({ kind: 'create', step: 'boot', action_id: null });
    expect(row.details).toMatchObject({ ipv4: null, type: 'b2-7', status: 'starting', city: 'Strasbourg' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(`${owner.name} made the server web-3 at OVHcloud (b2-7 in Strasbourg)`);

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
    void ovh;
});

test('types are still offered without prices when the catalogue can’t be read, and a refused instance gives its join token back', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const ovh = FakeOVHcloud.install();
    ovh.catalogueDown = true;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await ovhAccount(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    expect(plans.json('types')).toHaveLength(7);
    // PHP sends an empty prices array as [].
    expect(Object.keys(plans.json('types.0.prices') as Row)).toStrictEqual([]);

    ovh.failNext('POST', ovhProject('/instance'), 403, { errorCode: 'FORBIDDEN', message: 'Quota exceeded for instances in this region', class: 'Client::Forbidden' });
    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'GRA11',
            type: 'b2-7',
            image: 'Debian 12',
        })
    ).assertJsonValidationErrors({ form: 'Quota exceeded for instances in this region.' });

    expect(ovh.called('POST')).toStrictEqual(['POST ' + ovhProject('/instance')]);
    expect((await DaemonEnrolment.query().sole()).expires_at!.isPast()).toBe(true);
    expect(await IntegrationOperation.query().count()).toBe(0);
});

test('a classic instance is offered models with a disk at least as big, and the resize is followed until it lands', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);

    const types = (await actingAs(owner).getJson(ovhUrl(workspace, machine, '/types'))).assertOk();
    expect((types.json('types') as Row[]).map((t) => t.name)).toStrictEqual(['d2-4', 'c2-7', 'b2-15']);
    expect(types.json('current.name')).toBe('b2-7');
    expect(types.json('current.monthly')).toEqual(49.71);
    expect(types.json('needsPowerOff')).toBe(false);

    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/resize'), { type: 'd2-2' })).assertJsonValidationErrors('type');
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/resize'), { type: 'b2-15-flex' })).assertJsonValidationErrors('type');

    ovh.calls = [];
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/resize'), { type: 'b2-15' })).assertCreated();

    expect(ovh.called('POST')).toStrictEqual(['POST ' + ovhProject(`/instance/${id}/resize`)]);
    expect(ovh.bodyOf('POST', ovhProject(`/instance/${id}/resize`))).toStrictEqual({ flavorId: FakeOVHcloud.flavorId('GRA11', 'b2-15') });
    expect(ovh.instances[id].flavorId).toBe(FakeOVHcloud.flavorId('GRA11', 'b2-15'));
    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('done');
    expect((await ServerOperations.props(operation)).steps).toStrictEqual([{ key: 'change', label: 'Change the type', state: 'done' }]);
    expect((await cloudServerOf(machine)).details).toMatchObject({ type: 'b2-15', diskGb: 100, cores: 4, status: 'running' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_resize').sole())).toBe(`${owner.name} started resizing web-1 from b2-7 to b2-15`);
});

test('a flex instance can move to any other flex model, smaller ones too, but not to a classic one', async () => {
    const [workspace, machine] = await ovhLinkedMachine('b2-15-flex');
    const owner = await ownerOf(workspace);

    const types = (await actingAs(owner).getJson(ovhUrl(workspace, machine, '/types'))).assertOk();
    expect((types.json('types') as Row[]).map((t) => t.name)).toStrictEqual(['b2-7-flex']);
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/resize'), { type: 'b2-15' })).assertJsonValidationErrors('type');
});

test('when OVHcloud turns a resize down, it fails with the reason and the instance keeps its model', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);
    ovh.failNext('POST', ovhProject(`/instance/${id}/resize`), 400, { errorCode: 'BAD_REQUEST', message: 'Instance is locked by another operation', class: 'Client::BadRequest' });

    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/resize'), { type: 'c2-7' })).assertCreated();

    const operation = await IntegrationOperation.query().sole();
    expect(operation.state).toBe('failed');
    expect(operation.error).toBe('Instance is locked by another operation.');
    expect(ovh.called('POST')).toStrictEqual(['POST ' + ovhProject(`/instance/${id}/resize`)]);
    expect(ovh.instances[id].flavorId).toBe(FakeOVHcloud.flavorId('GRA11', 'b2-7'));
});

test('restart is a soft reboot, power cycle a hard one, and both need permission', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through OVHcloud.' });
    expect(ovh.bodyOf('POST', ovhProject(`/instance/${id}/reboot`))).toStrictEqual({ type: 'soft' });
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/power-cycle'))).assertOk();

    expect(ovh.called('POST')).toStrictEqual(['POST ' + ovhProject(`/instance/${id}/reboot`), 'POST ' + ovhProject(`/instance/${id}/reboot`)]);
    expect(ovh.bodyOf('POST', ovhProject(`/instance/${id}/reboot`))).toStrictEqual({ type: 'hard' });
    expect(await actions()).toStrictEqual(['machine.server_reboot', 'machine.server_power_cycle']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_power_cycle').sole())).toBe(`${owner.name} power cycled web-1 through OVHcloud`);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(ovhUrl(workspace, machine, '/power-cycle'))).assertForbidden();
    const other = await MachineFactory.new().for(workspace).create();
    (await actingAs(owner).postJson(ovhUrl(workspace, other, '/reboot'))).assertNotFound();
});

test('snapshots are the instance’s own, newest first, and can be taken and deleted once ready', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);
    const older = FakeOVHcloud.flavorId('snapshot', 'older');
    const newer = FakeOVHcloud.flavorId('snapshot', 'newer');
    const elsewhere = FakeOVHcloud.flavorId('snapshot', 'elsewhere');
    ovh.snapshots[older] = FakeOVHcloud.snapshotOf(older, id, 'before upgrade', 'active', '2026-11-02T09:00:00Z');
    ovh.snapshots[newer] = FakeOVHcloud.snapshotOf(newer, id, 'web-1 nightly', 'active', '2026-11-20T09:00:00Z');
    ovh.snapshots[elsewhere] = FakeOVHcloud.snapshotOf(elsewhere, FakeOVHcloud.id(9), 'db-1 nightly');

    (await actingAs(owner).getJson(ovhUrl(workspace, machine, '/snapshots')))
        .assertOk()
        .assertJsonCount(2, 'snapshots')
        .assertJsonPath('snapshots.0', { id: newer, name: 'web-1 nightly', status: 'available', sizeGb: 2.37, diskGb: 50, createdAt: '2026-11-20T09:00:00Z' })
        .assertJsonPath('snapshots.1.id', older);
    expect(ovh.queryOf('GET', ovhProject('/snapshot'))).toStrictEqual({ instanceId: id });

    const taken = (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/snapshots'), { name: 'before resize' })).assertCreated();
    expect(taken.json('snapshot.status')).toBe('creating');
    expect(taken.json('snapshot.id')).not.toBe('');
    expect(ovh.bodyOf('POST', ovhProject(`/instance/${id}/snapshot`))).toStrictEqual({ snapshotName: 'before resize' });

    (await actingAs(owner).deleteJson(ovhUrl(workspace, machine, '/snapshots/' + String(taken.json('snapshot.id'))))).assertJsonValidationErrors({
        form: 'It’s still being taken. Delete it once it’s ready.',
    });
    (await actingAs(owner).deleteJson(ovhUrl(workspace, machine, '/snapshots/' + elsewhere))).assertNotFound();
    (await actingAs(owner).deleteJson(ovhUrl(workspace, machine, '/snapshots/' + older))).assertOk();

    expect(ovh.called('DELETE')).toStrictEqual(['DELETE ' + ovhProject(`/snapshot/${older}`)]);
    expect(Object.keys(ovh.snapshots)).toHaveLength(3);
    expect(await actions()).toStrictEqual(['machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server deletes the instance and can keep the machine', async () => {
    const [workspace, machine, , ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(ovhUrl(workspace, machine, ''), { confirm: 'web-2' })).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(ovhUrl(workspace, machine, ''), { confirm: 'web-1', keep: true })).assertRedirect();

    expect(ovh.called('DELETE')).toStrictEqual(['DELETE ' + ovhProject(`/instance/${id}`)]);
    expect(ovh.instances).toStrictEqual({});
    expect(await machine.fresh()).not.toBeNull();
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(`${owner.name} deleted the server of web-1 at OVHcloud, and kept the machine`);
});

test('busy OVHcloud reads are tried again with a fresh signature, but a POST is never sent twice after a server error', async () => {
    const [workspace, machine, integration, ovh, id] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);

    ovh.failNext('GET', ovhProject('/instance'), 503);
    expect((await CloudServers.make().sync(integration)).length).toBe(1);
    expect(ovh.called('GET').filter((c) => c === 'GET ' + ovhProject('/instance'))).toHaveLength(2);
    expect(sleeps).toHaveBeenCalledTimes(1);

    ovh.calls = [];
    ovh.failNext('POST', ovhProject(`/instance/${id}/reboot`), 500);
    (await actingAs(owner).postJson(ovhUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'OVHcloud isn’t answering properly right now. Try again in a few minutes.',
    });
    expect(ovh.called('POST')).toStrictEqual(['POST ' + ovhProject(`/instance/${id}/reboot`)]);
});

test('the signature covers the exact URL with its query and the exact body', async () => {
    expect(OVHcloudClient.signature('secret', 'consumer', 'post', 'https://eu.api.ovh.com/1.0/cloud/project/p/instance', '{"name":"web-1"}', 1700000000)).toBe(
        '$1$' + createHash('sha1').update('secret+consumer+POST+https://eu.api.ovh.com/1.0/cloud/project/p/instance+{"name":"web-1"}+1700000000').digest('hex'),
    );

    const [workspace, machine, , ovh] = await ovhLinkedMachine();
    const owner = await ownerOf(workspace);
    (await actingAs(owner).getJson(ovhUrl(workspace, machine, '/types'))).assertOk();
    const call = ovh.calls.find((c) => c.path === ovhProject('/flavor') && Object.keys(c.query).length > 0)!;
    expect(call.query).toStrictEqual({ region: 'GRA11' });
    expect(call.headers['X-Ovh-Signature']).toBe(
        OVHcloudClient.signature(
            FakeOVHcloud.APPLICATION_SECRET,
            FakeOVHcloud.CONSUMER_KEY,
            'GET',
            'https://eu.api.ovh.com/1.0/' + ovhProject('/flavor') + '?region=GRA11',
            '',
            Math.trunc(Number(call.headers['X-Ovh-Timestamp'])),
        ),
    );
    Http.assertSent((request) => request.hasHeader('X-Ovh-Application', FakeOVHcloud.APPLICATION_KEY) && !request.url().includes(FakeOVHcloud.APPLICATION_SECRET));
});
