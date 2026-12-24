/** tests/Feature/Integrations/ProxmoxServersTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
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
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray, pestTest, travel, type TestResponse } from '@tests/harness';
import { deferredOnly } from './devnet.helpers';
import { FakeProxmox } from '@tests/Support/FakeProxmox';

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
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                const bare = host.replace(/^[[\]]+|[[\]]+$/g, '');
                if (filterIp(bare)) return this.allowed(bare) ? [bare] : [];
                if (bare === FakeProxmox.HOST) return [FakeProxmox.IP];
                const ips = ({ 'pve.lan': ['192.168.1.10'], 'metadata.example.com': ['169.254.169.254'] } as Record<string, string[]>)[bare] ?? [];
                for (const ip of ips) {
                    if (!this.allowed(ip)) return [];
                }

                return ips;
            }
        })(),
    );
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function pveAccount(workspace: Workspace, credentials: Record<string, string> = {}): Promise<Integration> {
    const all = { url: 'https://pve.example.com:8006', token: FakeProxmox.TOKEN, fingerprint: '', ...credentials };

    return workspace.integrations().create({
        provider: 'proxmox',
        label: 'homelab',
        credentials: all,
        fingerprint: Integration.fingerprintOf('proxmox', all),
        meta: { nodes: 2, servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function pveLinkedMachine(): Promise<[Workspace, Machine, Integration, FakeProxmox]> {
    const pve = FakeProxmox.install().vm(100, 'web-1').withAgentAddresses(100, ['198.51.100.7/24']);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await pveAccount(workspace);
    await CloudServers.make().sync(integration);
    pve.calls = [];

    return [workspace, machine, integration, pve];
}

function pveUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url(`/machines/${machine.id}/server${path}`);
}

const cloudServerOf = async (machine: Machine): Promise<IntegrationServer> => IntegrationServer.query().where('machine_id', machine.id).sole();

async function pveConnect(workspace: Workspace, credentials: Record<string, string> = {}): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/proxmox'), { credentials: { url: 'https://pve.example.com:8006', token: FakeProxmox.TOKEN, fingerprint: '', ...credentials } });
}

/** collect(...)->unique()->values()->all(): unique by value, first seen first. */
function uniqueValues<T>(values: T[]): T[] {
    const seen = new Set<string>();

    return values.filter((value) => {
        const key = JSON.stringify(value);
        if (seen.has(key)) return false;
        seen.add(key);

        return true;
    });
}

test('connecting Proxmox tidies the address and token, names it after the cluster and links VMs and containers by address', async () => {
    const pve = FakeProxmox.install()
        .vm(100, 'web-1', 'pve1')
        .withAgentAddresses(100, ['198.51.100.7/24', '2001:db8:aa::7/64'])
        .vm(101, 'db-1', 'pve2', { agent: '0', ipconfig0: 'ip=10.0.0.4/24,gw=10.0.0.1' })
        .vm(102, 'spare', 'pve1', {}, { status: 'stopped' })
        .vm(9000, 'ubuntu-24-04', 'pve1', {}, { template: 1, status: 'stopped' })
        .container(105, 'pihole', '198.51.100.9/24');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const dbMachine = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    const pihole = await MachineFactory.new().for(workspace).create({ name: 'pihole', ip_address: '198.51.100.9' });

    (await pveConnect(workspace, { url: 'pve.example.com', token: 'PVEAPIToken=' + FakeProxmox.TOKEN })).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const rows = Object.fromEntries((await IntegrationServer.query().get()).map((row) => [row.server_id, row]));
    expect(integration.label).toBe('homelab');
    same(integration.credentials, { url: 'https://pve.example.com:8006', token: FakeProxmox.TOKEN, fingerprint: '' });
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain('fake-proxmox-secret');
    expect(integration.meta).toMatchObject({
        address: 'pve.example.com:8006',
        version: '8.2.4',
        cluster: 'homelab',
        nodes: 2,
        vms: 3,
        containers: 1,
        templates: 1,
        servers: 4,
        token: 'serveros@pve!panel',
        pinned: false,
        missing: null,
    });
    expect(Object.keys(rows).sort()).toStrictEqual(['100', '101', '102', '105']);
    expect(rows['100'].machine_id).toBe(web.id);
    expect(rows['101'].machine_id).toBe(dbMachine.id);
    expect(rows['105'].machine_id).toBe(pihole.id);
    expect(rows['102'].machine_id).toBeNull();
    expect(rows['100'].details).toMatchObject({ type: 'qemu', typeLabel: 'VM', cores: 2, memoryGb: 4, diskGb: 32, location: 'pve1', status: 'running', ipv4: '198.51.100.7', ipv6: '2001:db8:aa::7/128' });
    expect(rows['102'].details).toMatchObject({ status: 'off', ipv4: null });
    expect(rows['105'].details).toMatchObject({ type: 'lxc', typeLabel: 'Container', cores: 1, memoryGb: 1, diskGb: 8 });

    expect(uniqueValues(pve.calls.map((call) => call.host))).toStrictEqual([FakeProxmox.HOST]);
    expect(uniqueValues(pve.calls.map((call) => call.resolve))).toStrictEqual([['pve.example.com:8006:' + FakeProxmox.IP]]);
    expect(pve.calls.map((call) => call.pin).filter(Boolean)).toStrictEqual([]);
    Http.assertSent((request) => request.hasHeader('Authorization', 'PVEAPIToken=' + FakeProxmox.TOKEN));
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected homelab (Proxmox)');

    const url = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(url);
    show.assertInertia((page) =>
        page
            .where('integration.summary', '2 nodes · 4 servers')
            .where('integration.facts', [
                { label: 'Address', value: 'pve.example.com:8006' },
                { label: 'Proxmox VE', value: '8.2.4' },
                { label: 'Cluster', value: 'homelab' },
                { label: 'Nodes', value: '2' },
                { label: 'VMs', value: '3' },
                { label: 'Containers', value: '1' },
                { label: 'Token ID', value: 'serveros@pve!panel' },
                { label: 'Certificate', value: 'Trusted authority' },
            ])
            .where('provider.fields.0.key', 'url')
            .where('provider.fields.1.secret', true)
            .where('provider.fields.2.key', 'fingerprint')
            .where('usage', (usage: string[]) => Object.values(usage).includes('1 container is listed read only. ServerOS doesn’t change containers.')),
    );
    const deferred = await deferredOnly(owner, url, show);
    const list = (deferred.servers as { list: Row[] }).list;
    expect(list.find((server) => server.name === 'pihole')!.can).toStrictEqual(['servers']);
    expect(list.find((server) => server.name === 'web-1')!.can).toEqual(expect.arrayContaining(['resize', 'power', 'snapshots', 'delete_servers']));
    expect(new Set(list.map((server) => server.id)).size).toBe(4);
    for (const text of [show.getContent(), JSON.stringify(deferred), JSON.stringify(await Activity.query().get()), JSON.stringify(integration)]) {
        expect(text).not.toContain('fake-proxmox-secret');
    }

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page) =>
        page.where('cloudServer.integration.name', 'Proxmox').where('cloudServer.rules.sizing', 'custom').where('cloudServer.rules.powerOff', false),
    );
    (await actingAs(owner).get(workspace.url(`/machines/${pihole.id}`))).assertInertia((page) => page.where('cloudServer.can', ['servers']));
    (await actingAs(owner).postJson(pveUrl(workspace, pihole, '/reboot'))).assertNotFound();
    (await actingAs(owner).postJson(pveUrl(workspace, pihole, '/snapshots'), { name: 'x' })).assertNotFound();
});

test('a pinned certificate fingerprint is checked in the handshake, against the address that was checked', async () => {
    const pve = FakeProxmox.install().vm(100, 'web-1');
    pve.certificate = FakeProxmox.FINGERPRINT;
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const shown = FakeProxmox.FINGERPRINT.match(/.{2}/g)!.join(':').toUpperCase();

    (await pveConnect(workspace)).assertSessionHasErrors({
        'credentials.fingerprint': 'ServerOS doesn’t trust that address’s certificate. Proxmox makes its own, so pin it: paste its SHA-256 fingerprint from the node’s System › Certificates.',
    });
    const refused = (await pveConnect(workspace, { fingerprint: '0f'.repeat(32) })).assertSessionHasErrors({
        'credentials.fingerprint': 'The certificate there doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.',
    });
    expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('pve.example.com');
    expect(uniqueValues(pve.calls.map((call) => call.path))).toStrictEqual(['version']);
    // where('pin', '!=', null): a loose comparison, so an empty pin doesn't count either.
    expect(pve.calls.filter((call) => call.pin !== null && call.pin !== '').length).toBe(1);
    pve.calls = [];
    (await pveConnect(workspace, { fingerprint: 'not a fingerprint' })).assertSessionHasErrors({
        'credentials.fingerprint': 'That isn’t a SHA-256 fingerprint. It’s 64 hex digits, in pairs like AB:CD:EF.',
    });
    expect(pve.calls).toStrictEqual([]);
    expect(await Integration.query().count()).toBe(0);

    (await pveConnect(workspace, { fingerprint: 'SHA256 Fingerprint=' + shown })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.credential('fingerprint')).toBe(FakeProxmox.FINGERPRINT);
    expect(integration.meta).toMatchObject({ pinned: true, fingerprint: shown });
    expect(uniqueValues(pve.calls.map((call) => call.host))).toStrictEqual([FakeProxmox.IP]);
    expect(uniqueValues(pve.calls.map((call) => call.hostHeader))).toStrictEqual(['pve.example.com:8006']);
    expect(uniqueValues(pve.calls.map((call) => call.verify))).toStrictEqual([false]);
    expect(uniqueValues(pve.calls.map((call) => call.pin))).toStrictEqual([FakeProxmox.FINGERPRINT]);
    expect(pve.calls.map((call) => call.resolve).filter(Boolean)).toStrictEqual([]);
    expect((await IntegrationServer.query().sole()).server_id).toBe('100');
    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page.where('integration.facts', (facts: Row[]) =>
            Object.values(facts).some((fact) => fact.label === 'Certificate' && fact.value === 'Pinned, ending ' + shown.slice(-11)),
        ),
    );

    pve.certificate = 'ee'.repeat(32);
    (await actingAs(owner).post(workspace.url(`/integrations/${integration.id}/check`))).assertRedirect();
    expect((await integration.fresh())!.last_error).toBe(
        'The certificate at pve.example.com doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.',
    );
});

pestTest(
    'a Proxmox address in a private network is refused on the hosted panel before anything is sent',
    {
        'plain http': ['http://pve.example.com:8006'],
        loopback: ['https://127.0.0.1:8006'],
        'a private address': ['https://192.168.1.10:8006'],
        'a name that points inside': ['https://pve.lan:8006'],
        'link local': ['https://169.254.169.254'],
        'a path in it': ['https://pve.example.com:8006/ui'],
        'a password in it': ['https://root:secret@pve.example.com'],
    },
    async (url: string) => {
        FakeProxmox.install();
        const workspace = await WorkspaceFactory.new().create();

        (await pveConnect(workspace, { url })).assertSessionHasErrors('credentials.url');

        expect(await Integration.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

test('a self-hosted panel reaches Proxmox on its own network once private addresses are allowed, but never link-local', async () => {
    const pve = FakeProxmox.install().vm(100, 'web-1');
    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': false });
    const workspace = await WorkspaceFactory.new().create();

    (await pveConnect(workspace, { url: 'pve.lan' })).assertSessionHasErrors({
        'credentials.url': 'Proxmox couldn’t use these details. Check them and try again.',
    });
    Http.assertNothingSent();

    config({ 'monitors.allow_private': true });
    (await pveConnect(workspace, { url: 'https://metadata.example.com' })).assertSessionHasErrors('credentials.url');
    Http.assertNothingSent();

    (await pveConnect(workspace, { url: 'pve.lan' })).assertSessionHasNoErrors();
    expect((await Integration.query().sole()).credential('url')).toBe('https://pve.lan:8006');
    expect(uniqueValues(pve.calls.map((call) => call.resolve))).toStrictEqual([['pve.lan:8006:192.168.1.10']]);
});

test('a token Proxmox turns down, or one that can’t see VMs, is never saved, and missing privileges are shown', async () => {
    const pve = FakeProxmox.install().vm(100, 'web-1');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await pveConnect(workspace, { token: 'serveros@pve!panel=wrong-secret-for-tests' })).assertSessionHasErrors({
        'credentials.token': 'Proxmox turned these details down. Check they’re copied in full and still valid.',
    });
    (await pveConnect(workspace, { token: 'just-a-secret' })).assertSessionHasErrors({
        'credentials.token': 'That isn’t a Proxmox API token. Paste it as user@realm!tokenid=secret.',
    });
    pve.permissions = { '/': { 'Sys.Audit': 1 } };
    (await pveConnect(workspace)).assertSessionHasErrors({
        'credentials.token': 'This token can’t see any VMs. Give it the PVEVMAdmin role on /, or untick Privilege Separation.',
    });
    expect(await Integration.query().count()).toBe(0);

    pve.permissions = {
        '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Config.CPU': 1, 'VM.Config.Memory': 1, 'VM.Config.Disk': 1, 'VM.Config.Cloudinit': 1, 'VM.Clone': 1, 'VM.Allocate': 1 },
        '/storage': { 'Datastore.AllocateSpace': 1 },
    };
    pve.cluster = null;
    pve.nodes = { pve1: pve.nodes.pve1 };
    (await pveConnect(workspace)).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('pve1');
    expect((integration.meta as Row).missing).toBe('VM.Snapshot, VM.Monitor');
    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page.where(
            'integration.facts',
            (facts: Row[]) =>
                Object.values(facts).some((fact) => fact.label === 'Cluster' && fact.value === 'Single node') &&
                Object.values(facts).some((fact) => fact.label === 'Missing privileges' && fact.value === 'VM.Snapshot, VM.Monitor'),
        ),
    );
});

test('a new VM is cloned from the template, sized, given cloud-init, started, and ServerOS goes in through the guest agent', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const pve = FakeProxmox.install()
        .vm(9000, 'ubuntu-24-04', 'pve2', {}, { template: 1, status: 'stopped' })
        .vm(9001, 'debian-12-plain', 'pve1', { agent: '0' }, { template: 1, status: 'stopped' })
        .vm(9002, 'no-cloud-init', 'pve1', { ide2: 'none,media=cdrom' }, { template: 1, status: 'stopped' });
    pve.taskPolls = 2;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await pveAccount(workspace);

    const options = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    expect(options.json('rules.sizing')).toBe('custom');
    expect(options.json('types')).toStrictEqual([]);
    expect((options.json('locations') as Row[]).map((l) => l.name)).toStrictEqual(['pve1', 'pve2']);
    expect((options.json('images') as Row[]).map((i) => i.label)).toStrictEqual(['ubuntu-24-04', 'debian-12-plain', 'no-cloud-init']);
    matchArray(options.json('images.0'), { id: '9000', recommended: true, location: 'pve2', size: { cores: 2, memoryGb: 4, diskGb: 32 }, agent: true, cloudInit: true });
    matchArray(options.json('images.1'), { agent: false, cloudInit: true });
    matchArray(options.json('images.2'), { agent: true, cloudInit: false });

    const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly sam@laptop';
    const form = { name: 'web-3', image: '9000', cores: 4, memory_gb: 8, disk_gb: 64, user: 'deploy', ssh_keys: key, address: '192.168.1.50/24', gateway: '192.168.1.1' };
    const post = (changes: Row = {}) => actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), { ...form, ...changes });
    (await post({ disk_gb: 20 })).assertJsonValidationErrors({ disk_gb: 'The template’s disk is 32 GB, so it can’t be smaller.' });
    (await post({ ssh_keys: 'not a key' })).assertJsonValidationErrors('ssh_keys');
    (await post({ address: '192.168.1.50' })).assertJsonValidationErrors('address');
    (await post({ image: '100' })).assertJsonValidationErrors('image');
    expect(pve.called('POST')).toStrictEqual([]);

    (await post()).assertCreated().assertJsonPath('operation.steps.0', { key: 'create', label: 'Make the server', state: 'current' });

    expect(pve.bodyOf('POST', 'nodes/pve2/qemu/9000/clone')).toStrictEqual({ newid: 200, name: 'web-3', full: 1, description: 'Made from ServerOS.' });
    const operation = await IntegrationOperation.query().sole();
    const row = await IntegrationServer.query().sole();
    expect(operation.only(['kind', 'step'])).toStrictEqual({ kind: 'create', step: 'create' });
    expect(String(operation.action_id).startsWith('UPID:pve2:')).toBe(true);
    matchArray(operation.input, {
        name: 'web-3',
        location: 'pve2',
        image: '9000',
        size: { cores: 4, memoryGb: 8, diskGb: 64 },
        user: 'deploy',
        public_keys: [key],
        address: '192.168.1.50/24',
        gateway: '192.168.1.1',
    });
    expect(JSON.stringify(operation.input)).not.toContain('--token');
    expect(row.only(['server_id', 'name'])).toStrictEqual({ server_id: '200', name: 'web-3' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(
        `${owner.name} made the server web-3 at Proxmox (4 vCPU · 8 GB · 64 GB in pve2)`,
    );

    const operations = ServerOperations.make();
    expect(await operations.advance(operation)).toBe(5);
    expect(operation.step).toBe('create');
    expect(await operations.advance(operation)).toBe(5);
    expect(operation.step).toBe('boot');
    expect(pve.bodyOf('PUT', 'nodes/pve2/qemu/200/config')).toStrictEqual({
        cores: 4,
        memory: 8192,
        ciuser: 'deploy',
        sshkeys: rawurlencode(key),
        ipconfig0: 'ip=192.168.1.50/24,gw=192.168.1.1',
    });
    expect(pve.bodyOf('PUT', 'nodes/pve2/qemu/200/resize')).toStrictEqual({ disk: 'scsi0', size: '64G' });
    expect(pve.called('POST')).toContain('POST nodes/pve2/qemu/200/status/start');
    expect(pve.guests.get(200)!.config).toMatchObject({ cores: '4', memory: '8192', ciuser: 'deploy', scsi0: 'local-lvm:vm-200-disk-0,size=64G' });

    expect(await operations.advance(operation)).toBe(5);
    expect(await operations.advance(operation)).toBe(20);
    expect((await operation.fresh())!.step).toBe('install');
    expect(pve.guests.get(200)!.status).toBe('running');

    expect(await operations.advance(operation)).toBe(20);
    const exec = Object.values(pve.execs)[0];
    expect(exec.command).toStrictEqual(['bash', '-s']);
    expect(exec.input).toContain('cloud-init status --wait');
    expect(exec.input).toContain('get.docker.com');
    expect(exec.input).toContain('--token=');
    expect(await ServerOperations.props((await operation.fresh())!)).toMatchObject({ note: 'Installing ServerOS through the guest agent.', command: null });
    const match = /--token='([a-f0-9]{64})'/.exec(exec.input);
    const enrolment = await DaemonEnrolment.query().sole();
    expect(createHash('sha256').update(match?.[1] ?? '').digest('hex')).toBe(enrolment.token_hash);

    await operations.advance(operation);
    await operations.advance(operation);
    expect(((await operation.fresh())!.result as Row).runner).toBe('ran');

    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-3' });
    await CloudServers.make().claim(enrolment, machine);
    expect((await row.fresh())!.machine_id).toBe(machine.id);
    expect((await operation.fresh())!.state).toBe('done');
});

test('a template without the guest agent shows the one-line command to run, and a silent agent falls back to it', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const pve = FakeProxmox.install()
        .vm(9001, 'debian-12-plain', 'pve1', { agent: '0' }, { template: 1, status: 'stopped' })
        .vm(9000, 'ubuntu-24-04', 'pve1', {}, { template: 1, status: 'stopped', agent: { up: false, interfaces: [] } });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await pveAccount(workspace);
    const operations = ServerOperations.make();
    const make = async (name: string, image: string): Promise<IntegrationOperation> => {
        (await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), { name, image, cores: 2, memory_gb: 4, disk_gb: 32 })).assertCreated();
        const operation = (await IntegrationOperation.query().latest('id').first())!;
        for (let i = 0; i < 6 && operation.step !== 'install'; i++) {
            await operations.advance(operation);
        }

        return operation;
    };

    const plain = await make('plain-1', '9001');
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/200/config')).toStrictEqual({ ipconfig0: 'ip=dhcp' });
    expect(pve.called('PUT')).not.toContain('PUT nodes/pve1/qemu/200/resize');
    await operations.advance(plain);
    const props = await ServerOperations.props((await plain.fresh())!);
    expect(props.note).toBe('It has no guest agent, so run this on it as root. It joins when it’s done.');
    expect(String(props.command).startsWith('(command -v docker >/dev/null 2>&1 || curl -fsSL https://get.docker.com | sh) && curl -fsSL ')).toBe(true);
    expect(props.command).toContain('--token=');
    expect(pve.execs).toStrictEqual({});
    (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/operations/${plain.id}`))).assertOk().assertJsonPath('operation.command', props.command);

    const silent = await make('quiet-1', '9000');
    await operations.advance(silent);
    expect((await ServerOperations.props((await silent.fresh())!)).note).toBe('Waiting for its guest agent to answer, to run the install.');
    expect((await ServerOperations.props((await silent.fresh())!)).command).toBeNull();
    travel(11).minutes();
    await operations.advance(silent);
    expect(await ServerOperations.props((await silent.fresh())!)).toMatchObject({ note: 'Its guest agent didn’t answer, so run this on it as root. It joins when it’s done.' });
    expect((await ServerOperations.props((await silent.fresh())!)).command).toContain('--token=');

    await silent.forceFill({ state: 'failed' }).save();
    expect((await ServerOperations.props((await silent.fresh())!)).command).toBeNull();
});

test('an install the guest agent ran that failed fails the change with its output, without the token', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const pve = FakeProxmox.install().vm(9000, 'ubuntu-24-04', 'pve1', {}, { template: 1, status: 'stopped' });
    pve.execPolls = 0;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await pveAccount(workspace);
    (await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), { name: 'web-4', image: '9000', cores: 2, memory_gb: 4, disk_gb: 32 })).assertCreated();
    const operation = await IntegrationOperation.query().sole();
    const operations = ServerOperations.make();
    for (let i = 0; i < 6 && operation.step !== 'install'; i++) {
        await operations.advance(operation);
    }
    await operations.advance(operation);
    const pid = Number(Object.keys(pve.execs)[0]);
    const token = await DaemonEnrolment.query().sole();
    pve.execs[pid].exitcode = 1;
    pve.execs[pid].out = 'enrol failed for token ' + 'ab'.repeat(32) + ': this machine is already enrolled';

    await operations.advance(operation);

    expect((await operation.fresh())!.state).toBe('failed');
    expect((await operation.fresh())!.error).toBe('The install stopped with an error: enrol failed for token …: this machine is already enrolled');
    expect((await token.fresh())!.expires_at!.getTime()).toBeLessThan(now().getTime());
});

test('cores and memory change live where Proxmox can, restart it where it can’t, and the disk only grows', async () => {
    const [workspace, machine, , pve] = await pveLinkedMachine();
    const owner = await ownerOf(workspace);
    pve.guests.get(100)!.config = { ...pve.guests.get(100)!.config, hotplug: 'network,disk,usb,memory', numa: 1 };

    const types = (await actingAs(owner).getJson(pveUrl(workspace, machine, '/types'))).assertOk();
    expect(types.json('sizing')).toBe('custom');
    expect(types.json('limits')).toStrictEqual({ maxCores: 16, maxMemoryGb: 64, minDiskGb: 32, liveCores: false, liveMemory: true });
    expect(types.json('server.cores')).toBe(2);

    const resize = (size: Row) => actingAs(owner).postJson(pveUrl(workspace, machine, '/resize'), size);
    (await resize({ cores: 32, memory_gb: 4, disk_gb: 32 })).assertJsonValidationErrors({ cores: 'Its host has 16 cores, so it can’t have more.' });
    (await resize({ cores: 2, memory_gb: 4, disk_gb: 16 })).assertJsonValidationErrors({ disk_gb: 'Disks only grow. It has 32 GB now.' });
    (await resize({ cores: 2, memory_gb: 4, disk_gb: 32 })).assertJsonValidationErrors({ form: 'That’s the size it has now.' });
    expect(pve.called('PUT')).toStrictEqual([]);

    (await resize({ cores: 2, memory_gb: 8, disk_gb: 40 })).assertCreated();
    const live = await IntegrationOperation.query().sole();
    expect(live.state).toBe('done');
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/resize')).toStrictEqual({ disk: 'scsi0', size: '40G' });
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/config')).toStrictEqual({ memory: 8192 });
    expect(pve.called('POST')).toStrictEqual([]);
    expect((await ServerOperations.props(live)).steps).toStrictEqual([{ key: 'change', label: 'Change the size', state: 'done' }]);
    expect((await ServerOperations.props(live)).note).toBeNull();
    expect((await cloudServerOf(machine)).details).toMatchObject({ cores: 2, memoryGb: 8, diskGb: 40 });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_resize').sole())).toBe(
        `${owner.name} started resizing web-1 from 2 vCPU · 4 GB · 32 GB to 2 vCPU · 8 GB · 40 GB`,
    );

    pve.calls = [];
    (await resize({ cores: 4, memory_gb: 8, disk_gb: 40 })).assertCreated();
    const restarted = (await IntegrationOperation.query().latest('id').first())!;
    expect(restarted.state).toBe('done');
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/config')).toStrictEqual({ cores: 4 });
    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/reboot']);
    expect(pve.guests.get(100)!.config.cores).toBe('4');
    expect(pve.guests.get(100)!.pending).toStrictEqual({});

    pve.calls = [];
    (await resize({ cores: 6, memory_gb: 8, disk_gb: 40, restart: false })).assertCreated();
    const later = (await IntegrationOperation.query().latest('id').first())!;
    expect(later.state).toBe('done');
    expect(pve.called('POST')).toStrictEqual([]);
    expect(pve.guests.get(100)!.pending).toStrictEqual({ cores: '6' });
    expect((await ServerOperations.props(later)).note).toBe('Saved. The new size applies the next time it restarts.');
});

test('a restart Proxmox couldn’t do after a resize says the size is saved for the next one', async () => {
    const [workspace, machine, , pve] = await pveLinkedMachine();
    const owner = await ownerOf(workspace);
    Queue.fake([AdvanceIntegrationOperation]);

    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/resize'), { cores: 4, memory_gb: 4, disk_gb: 32 })).assertCreated();
    const operation = await IntegrationOperation.query().sole();
    const operations = ServerOperations.make();
    await operations.advance(operation);
    pve.failTask(String(operation.action_id), 'VM quit/powerdown failed - got timeout');
    pve.finishTasks();
    await operations.advance(operation);

    expect((await operation.fresh())!.state).toBe('failed');
    expect((await operation.fresh())!.error).toBe('The new size is saved, but it didn’t restart: VM quit/powerdown failed - got timeout. It applies the next time it restarts.');
});

test('restart reboots the VM, power cycle stops it and starts it once the stop is done, and both need permission', async () => {
    const [workspace, machine, , pve] = await pveLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through Proxmox.' });
    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/power-cycle'))).assertOk().assertJsonPath('operation.kind', 'power_cycle');

    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/reboot', 'POST nodes/pve1/qemu/100/status/stop', 'POST nodes/pve1/qemu/100/status/start']);
    expect(pve.guests.get(100)!.status).toBe('running');
    expect((await IntegrationOperation.query().sole()).only(['kind', 'state'])).toStrictEqual({ kind: 'power_cycle', state: 'done' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_power_cycle').sole())).toBe(`${owner.name} power cycled web-1 through Proxmox`);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(pveUrl(workspace, machine, '/reboot'))).assertForbidden();

    pve.failNext('POST', 'nodes/pve1/qemu/100/status/reboot', 500, { message: 'VM is locked (backup)\n' });
    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({ form: 'Proxmox said: VM is locked (backup).' });
    pve.failNext('POST', 'nodes/pve1/qemu/100/status/reboot', 403, { message: 'Permission check failed (/vms/100, VM.PowerMgmt)\n' });
    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({
        form: 'This token isn’t allowed to do that in Proxmox (Permission check failed (/vms/100, VM.PowerMgmt)). Give it a role with that privilege, like PVEVMAdmin on /.',
    });
    expect(pve.called('POST').filter((c) => c.endsWith('/reboot')).length).toBe(3);
});

test('snapshots are the VM’s own, newest first, named from what was typed, and deleted by VM and name', async () => {
    const [workspace, machine, , pve] = await pveLinkedMachine();
    const owner = await ownerOf(workspace);
    pve.snapshotOf(100, 'before-upgrade', 'before upgrade', 1763000000).snapshotOf(100, 'nightly', '', 1763900000);
    pve.taskPolls = 10;
    const atom = (time: number) => Carbon.createFromTimestamp(time).toAtomString();

    (await actingAs(owner).getJson(pveUrl(workspace, machine, '/snapshots'))).assertOk().assertJsonPath('snapshots', [
        { id: '100-nightly', name: 'nightly', status: 'available', sizeGb: null, diskGb: null, createdAt: atom(1763900000) },
        { id: '100-before-upgrade', name: 'before upgrade', status: 'available', sizeGb: null, diskGb: null, createdAt: atom(1763000000) },
    ]);

    const taken = (await actingAs(owner).postJson(pveUrl(workspace, machine, '/snapshots'), { name: 'Before upgrade!' })).assertCreated();
    expect(taken.json('snapshot')).toMatchObject({ id: '100-before-upgrade-2', name: 'Before upgrade!', status: 'creating' });
    expect(pve.bodyOf('POST', 'nodes/pve1/qemu/100/snapshot')).toStrictEqual({ snapname: 'before-upgrade-2', description: 'Before upgrade!' });
    (await actingAs(owner).getJson(pveUrl(workspace, machine, '/snapshots'))).assertJsonPath('snapshots.0.status', 'creating');
    (await actingAs(owner).deleteJson(pveUrl(workspace, machine, '/snapshots/100-before-upgrade-2'))).assertJsonValidationErrors({
        form: 'It’s still being taken. Delete it once it’s ready.',
    });

    (await actingAs(owner).postJson(pveUrl(workspace, machine, '/snapshots'), { name: '2026 nightly' })).assertCreated().assertJsonPath('snapshot.id', '100-s-2026-nightly');
    (await actingAs(owner).deleteJson(pveUrl(workspace, machine, '/snapshots/100-nightly'))).assertOk();
    (await actingAs(owner).deleteJson(pveUrl(workspace, machine, '/snapshots/101-nightly'))).assertNotFound();

    expect(pve.called('DELETE')).toStrictEqual(['DELETE nodes/pve1/qemu/100/snapshot/nightly']);
    expect(Object.keys(pve.guests.get(100)!.snapshots)).toStrictEqual(['before-upgrade', 'before-upgrade-2', 's-2026-nightly']);
    expect(await Activity.query().orderBy('id').pluck<string>('action')).toStrictEqual(['machine.snapshot_create', 'machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server stops the VM first, then destroys it with its disks and backup jobs', async () => {
    const [workspace, machine, , pve] = await pveLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(pveUrl(workspace, machine, ''), { confirm: 'web-2' })).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(pveUrl(workspace, machine, ''), { confirm: 'web-1' })).assertRedirect();

    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/stop']);
    expect(pve.called('DELETE')).toStrictEqual(['DELETE nodes/pve1/qemu/100']);
    expect(pve.calls.find((c) => c.method === 'DELETE')!.query).toStrictEqual({ purge: '1', 'destroy-unreferenced-disks': '1' });
    expect(pve.guests.get(100)!.lock).toBe('destroyed');
    expect(await Machine.query().find(machine.id)).toBeNull();
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(
        `${owner.name} deleted the server of web-1 at Proxmox, and removed the machine`,
    );
});

test('Proxmox’s own errors on reads aren’t tried again, but a node it can’t reach is', async () => {
    const [, , integration, pve] = await pveLinkedMachine();

    pve.failNext('GET', 'cluster/resources', 596, { message: 'Connection timed out\n' });
    expect(await CloudServers.make().sync(integration)).toHaveLength(1);
    expect(pve.called('GET')).toContain('GET cluster/resources');
    expect(pve.called('GET').filter((c) => c === 'GET cluster/resources').length).toBe(2);

    pve.calls = [];
    pve.failNext('GET', 'cluster/resources', 500, { message: 'cluster not ready - no quorum?\n' });
    const failed = await CloudServers.make()
        .sync(integration)
        .then(() => null, (e: unknown) => e);
    expect(failed).toBeInstanceOf(IntegrationFailed);
    expect((failed as IntegrationFailed).message).toContain('Proxmox said: cluster not ready - no quorum?');
    expect(pve.called('GET')).toStrictEqual(['GET cluster/resources']);
    expect((await integration.fresh())!.status).toBe(Integration.CONNECTED);
});
