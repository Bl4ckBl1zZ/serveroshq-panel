/**
 * The provider side of connecting Proxmox (ProxmoxProvider::verify, facts, summary, usage and
 * ProxmoxClient's address, token and certificate handling), against FakeProxmox. The feature
 * tests that drive these through IntegrationAccountController wait on integrations-devnet;
 * these check the same answers without the controller.
 */
import { beforeEach, expect, test, vi } from 'vitest';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { ProxmoxClient } from '@/server/support/Integrations/Proxmox/ProxmoxClient';
import { ProxmoxProvider } from '@/server/support/Integrations/Proxmox/ProxmoxProvider';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerSize } from '@/server/support/Integrations/Servers/ServerSize';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config } from '@tests/harness';
import { FakeProxmox } from '@tests/Support/FakeProxmox';

beforeEach(() => {
    app.instance('sleep', { usleep: vi.fn() });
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

const credentials = (changes: Record<string, string> = {}) => ({ url: 'https://pve.example.com:8006', token: FakeProxmox.TOKEN, fingerprint: '', ...changes });

async function failure(promise: Promise<unknown>): Promise<IntegrationFailed> {
    const error = await promise.then(
        () => null,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(IntegrationFailed);

    return error as IntegrationFailed;
}

async function saved(workspace: Workspace, account: { label: string; meta: Record<string, unknown>; credentials: Record<string, string> }): Promise<Integration> {
    const all = { ...credentials(), ...account.credentials };

    return workspace.integrations().create({
        provider: 'proxmox',
        label: account.label,
        credentials: all,
        fingerprint: Integration.fingerprintOf('proxmox', all),
        meta: account.meta,
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

test('the address, token and fingerprint are tidied the way PHP keeps them', () => {
    expect(ProxmoxClient.normalise('pve.example.com')).toBe('https://pve.example.com:8006');
    expect(ProxmoxClient.normalise('https://PVE.example.com:8443/api2/json/')).toBe('https://pve.example.com:8443');
    expect(ProxmoxClient.normalise('https://[2001:db8::1]')).toBe('https://[2001:db8::1]:8006');
    for (const url of ['http://pve.example.com:8006', 'https://pve.example.com:8006/ui', 'https://root:secret@pve.example.com', 'https://pve.example.com?x=1', '', 'https://bad_host']) {
        expect(ProxmoxClient.normalise(url)).toBeNull();
    }
    expect(ProxmoxClient.token('PVEAPIToken=' + FakeProxmox.TOKEN)).toBe(FakeProxmox.TOKEN);
    expect(ProxmoxClient.token('just-a-secret')).toBeNull();
    expect(ProxmoxClient.tokenId(FakeProxmox.TOKEN)).toBe('serveros@pve!panel');
    const shown = ProxmoxClient.showFingerprint(FakeProxmox.FINGERPRINT);
    expect(shown).toBe('A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90:A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90');
    expect(ProxmoxClient.fingerprint('SHA256 Fingerprint=' + shown)).toBe(FakeProxmox.FINGERPRINT);
    expect(ProxmoxClient.fingerprint('not a fingerprint')).toBeNull();
    expect(ProxmoxClient.nodeOfTask('UPID:pve2:0001:0002:00000003:qmclone:9000:root@pam:')).toBe('pve2');
    expect(ProxmoxClient.nodeOfTask('nope')).toBeNull();
});

test('verify names the account after the cluster, counts what it can see and keeps the tidied credentials', async () => {
    const pve = FakeProxmox.install()
        .vm(100, 'web-1', 'pve1')
        .withAgentAddresses(100, ['198.51.100.7/24', '2001:db8:aa::7/64'])
        .vm(101, 'db-1', 'pve2', { agent: '0', ipconfig0: 'ip=10.0.0.4/24,gw=10.0.0.1' })
        .vm(102, 'spare', 'pve1', {}, { status: 'stopped' })
        .vm(9000, 'ubuntu-24-04', 'pve1', {}, { template: 1, status: 'stopped' })
        .container(105, 'pihole', '198.51.100.9/24');

    const account = await new ProxmoxProvider().verify(credentials({ url: 'pve.example.com', token: 'PVEAPIToken=' + FakeProxmox.TOKEN }));

    expect(account.label).toBe('homelab');
    expect(account.credentials).toStrictEqual({ url: 'https://pve.example.com:8006', token: FakeProxmox.TOKEN, fingerprint: '' });
    expect(account.meta).toMatchObject({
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
    expect([...new Set(pve.calls.map((c) => c.host))]).toStrictEqual([FakeProxmox.HOST]);
    expect([...new Set(pve.calls.map((c) => JSON.stringify(c.resolve)))]).toStrictEqual([JSON.stringify(['pve.example.com:8006:' + FakeProxmox.IP])]);
    expect(pve.calls.filter((c) => c.pin !== null)).toStrictEqual([]);
    Http.assertSent((request) => request.hasHeader('Authorization', 'PVEAPIToken=' + FakeProxmox.TOKEN));

    const workspace = await WorkspaceFactory.new().create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1', ip_address: '10.0.0.4' });
    const pihole = await MachineFactory.new().for(workspace).create({ name: 'pihole', ip_address: '198.51.100.9' });
    const integration = await saved(workspace, account);
    const rows = Object.fromEntries((await CloudServers.make().sync(integration)).map((row) => [row.server_id, row]));
    expect(Object.keys(rows).sort()).toStrictEqual(['100', '101', '102', '105']);
    expect(rows['100'].machine_id).toBe(web.id);
    expect(rows['101'].machine_id).toBe(db.id);
    expect(rows['105'].machine_id).toBe(pihole.id);
    expect(rows['102'].machine_id).toBeNull();
    expect(rows['100'].details).toMatchObject({ type: 'qemu', typeLabel: 'VM', cores: 2, memoryGb: 4, diskGb: 32, location: 'pve1', status: 'running', ipv4: '198.51.100.7', ipv6: '2001:db8:aa::7/128' });
    expect(rows['102'].details).toMatchObject({ status: 'off', ipv4: null });
    expect(rows['105'].details).toMatchObject({ type: 'lxc', typeLabel: 'Container', cores: 1, memoryGb: 1, diskGb: 8 });

    const provider = new ProxmoxProvider();
    expect(await provider.summary(integration)).toBe('2 nodes · 4 servers');
    expect(await provider.facts(integration)).toStrictEqual([
        { label: 'Address', value: 'pve.example.com:8006' },
        { label: 'Proxmox VE', value: '8.2.4' },
        { label: 'Cluster', value: 'homelab' },
        { label: 'Nodes', value: '2' },
        { label: 'VMs', value: '3' },
        { label: 'Containers', value: '1' },
        { label: 'Token ID', value: 'serveros@pve!panel' },
        { label: 'Certificate', value: 'Trusted authority' },
    ]);
    expect(await provider.usage(integration)).toContain('1 container is listed read only. ServerOS doesn’t change containers.');
    expect(provider.fields().map((f) => [f.key, f.secret])).toStrictEqual([
        ['url', false],
        ['token', true],
        ['fingerprint', false],
    ]);
    expect(provider.capabilitiesOf((await provider.server(integration, '105'))!).map((c) => c.value)).toStrictEqual(['servers']);
    expect(provider.capabilitiesOf((await provider.server(integration, '100'))!).map((c) => c.value)).toEqual(expect.arrayContaining(['resize', 'power', 'snapshots', 'delete_servers']));
    expect(provider.rules().toArray()).toMatchObject({ sizing: 'custom', powerOff: false });
});

test('a pinned certificate is checked in the handshake against the checked address, and an unpinned self-signed one is refused', async () => {
    const pve = FakeProxmox.install().vm(100, 'web-1');
    pve.certificate = FakeProxmox.FINGERPRINT;
    const provider = new ProxmoxProvider();
    const shown = ProxmoxClient.showFingerprint(FakeProxmox.FINGERPRINT);

    let e = await failure(provider.verify(credentials()));
    expect([e.field, e.message]).toStrictEqual([
        'fingerprint',
        'ServerOS doesn’t trust the certificate at pve.example.com. Proxmox makes its own, so pin it: paste its SHA-256 fingerprint from the node’s System › Certificates.',
    ]);
    e = await failure(provider.verify(credentials({ fingerprint: '0f'.repeat(32) })));
    expect([e.field, e.message]).toStrictEqual(['fingerprint', 'The certificate at pve.example.com doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.']);
    expect([...new Set(pve.calls.map((c) => c.path))]).toStrictEqual(['version']);
    expect(pve.calls.filter((c) => c.pin !== null)).toHaveLength(1);
    pve.calls = [];
    e = await failure(provider.verify(credentials({ fingerprint: 'not a fingerprint' })));
    expect([e.field, e.message]).toStrictEqual(['fingerprint', 'That isn’t a SHA-256 fingerprint. It’s 64 hex digits, in pairs like AB:CD:EF.']);
    expect(pve.calls).toStrictEqual([]);

    const account = await provider.verify(credentials({ fingerprint: 'SHA256 Fingerprint=' + shown }));
    expect(account.credentials.fingerprint).toBe(FakeProxmox.FINGERPRINT);
    expect(account.meta).toMatchObject({ pinned: true, fingerprint: shown });
    expect([...new Set(pve.calls.map((c) => c.host))]).toStrictEqual([FakeProxmox.IP]);
    expect([...new Set(pve.calls.map((c) => c.hostHeader))]).toStrictEqual(['pve.example.com:8006']);
    expect([...new Set(pve.calls.map((c) => c.verify))]).toStrictEqual([false]);
    expect([...new Set(pve.calls.map((c) => c.pin))]).toStrictEqual([FakeProxmox.FINGERPRINT]);
    expect(pve.calls.filter((c) => c.resolve !== null)).toStrictEqual([]);

    const workspace = await WorkspaceFactory.new().create();
    const integration = await saved(workspace, account);
    expect(await provider.facts(integration)).toContainEqual({ label: 'Certificate', value: 'Pinned, ending ' + shown.slice(-11) });
    pve.certificate = 'ee'.repeat(32);
    e = await failure(provider.servers(integration));
    expect(e.message).toBe('The certificate at pve.example.com doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.');
});

test('a private, link-local or malformed address is refused before anything is sent, and a self-hosted panel can allow private ones', async () => {
    FakeProxmox.install().vm(100, 'web-1');
    const provider = new ProxmoxProvider();

    for (const url of [
        'http://pve.example.com:8006',
        'https://127.0.0.1:8006',
        'https://192.168.1.10:8006',
        'https://pve.lan:8006',
        'https://169.254.169.254',
        'https://pve.example.com:8006/ui',
        'https://root:secret@pve.example.com',
    ]) {
        expect((await failure(provider.verify(credentials({ url })))).field).toBe('url');
    }
    Http.assertNothingSent();

    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': false });
    expect((await failure(provider.verify(credentials({ url: 'pve.lan' })))).message).toBe(
        'ServerOS can’t reach pve.lan, or it points into a private network. To use a private address, set MONITORS_ALLOW_PRIVATE=true.',
    );
    config({ 'monitors.allow_private': true });
    expect((await failure(provider.verify(credentials({ url: 'https://metadata.example.com' })))).field).toBe('url');
    Http.assertNothingSent();

    const account = await provider.verify(credentials({ url: 'pve.lan' }));
    expect(account.credentials.url).toBe('https://pve.lan:8006');
});

test('a token Proxmox turns down or that can’t see VMs is refused, and missing privileges are kept', async () => {
    const pve = FakeProxmox.install().vm(100, 'web-1');
    const provider = new ProxmoxProvider();

    let e = await failure(provider.verify(credentials({ token: 'serveros@pve!panel=wrong-secret-for-tests' })));
    expect(e.message).toBe('Proxmox turned the token down. Check it’s copied in full and hasn’t been deleted.');
    expect(e.refusedCredentials()).toBe(true);
    e = await failure(provider.verify(credentials({ token: 'just-a-secret' })));
    expect([e.field, e.message]).toStrictEqual(['token', 'That isn’t a Proxmox API token. Paste it as user@realm!tokenid=secret.']);
    pve.permissions = { '/': { 'Sys.Audit': 1 } };
    e = await failure(provider.verify(credentials()));
    expect([e.field, e.message]).toStrictEqual(['token', 'This token can’t see any VMs. Give it the PVEVMAdmin role on /, or untick Privilege Separation.']);

    pve.permissions = {
        '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Config.CPU': 1, 'VM.Config.Memory': 1, 'VM.Config.Disk': 1, 'VM.Config.Cloudinit': 1, 'VM.Clone': 1, 'VM.Allocate': 1 },
        '/storage': { 'Datastore.AllocateSpace': 1 },
    };
    pve.cluster = null;
    pve.nodes = { pve1: pve.nodes.pve1 };
    const account = await provider.verify(credentials());
    expect(account.label).toBe('pve1');
    expect(account.meta.missing).toBe('VM.Snapshot, VM.Monitor');

    const integration = await saved(await WorkspaceFactory.new().create(), account);
    const facts = await provider.facts(integration);
    expect(facts).toContainEqual({ label: 'Cluster', value: 'Single node' });
    expect(facts).toContainEqual({ label: 'Missing privileges', value: 'VM.Snapshot, VM.Monitor' });
});

async function linked(): Promise<[Integration, FakeProxmox, ProxmoxProvider]> {
    const pve = FakeProxmox.install().vm(100, 'web-1').withAgentAddresses(100, ['198.51.100.7/24']);
    const workspace = await WorkspaceFactory.new().create();
    const integration = await saved(workspace, { label: 'homelab', meta: { nodes: 2, servers: 1 }, credentials: {} });
    pve.calls = [];

    return [integration, pve, new ProxmoxProvider()];
}

test('size limits and a resize: the disk grows first, memory changes live, cores wait for a restart or are left pending', async () => {
    const [integration, pve, provider] = await linked();
    pve.guests.get(100)!.config = { ...pve.guests.get(100)!.config, hotplug: 'network,disk,usb,memory', numa: 1 };
    const server = (await provider.server(integration, '100'))!;

    expect((await provider.sizeLimits(integration, server)).toArray()).toStrictEqual({ maxCores: 16, maxMemoryGb: 64, minDiskGb: 32, liveCores: false, liveMemory: true });

    const live = await provider.resizeTo(integration, '100', new ServerSize(2, 8, 40), true);
    expect([live.actionId, live.applied]).toStrictEqual([null, true]);
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/resize')).toStrictEqual({ disk: 'scsi0', size: '40G' });
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/config')).toStrictEqual({ memory: 8192 });
    expect(pve.called('POST')).toStrictEqual([]);

    pve.calls = [];
    const restarted = await provider.resizeTo(integration, '100', new ServerSize(4, 8, 40), true);
    expect(String(restarted.actionId).startsWith('UPID:pve1:')).toBe(true);
    expect(pve.bodyOf('PUT', 'nodes/pve1/qemu/100/config')).toStrictEqual({ cores: 4 });
    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/reboot']);
    pve.finishTasks();
    expect((await provider.action(integration, restarted.actionId!)).state).toBe('done');
    expect(pve.guests.get(100)!.config.cores).toBe('4');

    pve.calls = [];
    const later = await provider.resizeTo(integration, '100', new ServerSize(6, 8, 40), false);
    expect([later.actionId, later.applied]).toStrictEqual([null, false]);
    expect(pve.guests.get(100)!.pending).toStrictEqual({ cores: '6' });
    expect(await provider.resizeTo(integration, '100', new ServerSize(6, 8, 40), false)).toMatchObject({ actionId: null });
    await expect(provider.resize(integration, '100', 'x', false)).rejects.toThrow('Proxmox VMs are resized by size, not by type.');
});

test('power goes through VM tasks, and Proxmox’s own words come back for a locked VM or a missing privilege', async () => {
    const [integration, pve, provider] = await linked();

    expect(String(await provider.reboot(integration, '100')).startsWith('UPID:pve1:')).toBe(true);
    pve.finishTasks();
    expect(String(await provider.powerCycle(integration, '100')).startsWith('UPID:pve1:')).toBe(true);
    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/reboot', 'POST nodes/pve1/qemu/100/status/stop', 'POST nodes/pve1/qemu/100/status/start']);

    pve.failNext('POST', 'nodes/pve1/qemu/100/status/reboot', 500, { message: 'VM is locked (backup)\n' });
    let e = await failure(provider.reboot(integration, '100'));
    expect([e.message, e.reason]).toStrictEqual(['Proxmox said: VM is locked (backup).', IntegrationFailed.CONFLICT]);
    pve.failNext('POST', 'nodes/pve1/qemu/100/status/reboot', 403, { message: 'Permission check failed (/vms/100, VM.PowerMgmt)\n' });
    e = await failure(provider.reboot(integration, '100'));
    expect([e.message, e.reason]).toStrictEqual([
        'This token isn’t allowed to do that in Proxmox (Permission check failed (/vms/100, VM.PowerMgmt)). Give it a role with that privilege, like PVEVMAdmin on /.',
        IntegrationFailed.PERMISSION,
    ]);
    expect(pve.called('POST').filter((c) => c.endsWith('/reboot'))).toHaveLength(3);
    e = await failure(provider.reboot(integration, '105'));
    expect(e.reason).toBe(IntegrationFailed.NOT_FOUND);
});

test('snapshots are named from what was typed, listed newest first, and deleted by VM and name; delete stops the VM and purges it', async () => {
    const [integration, pve, provider] = await linked();
    pve.snapshotOf(100, 'before-upgrade', 'before upgrade', 1763000000).snapshotOf(100, 'nightly', '', 1763900000);
    pve.taskPolls = 10;

    expect((await provider.snapshots(integration, '100')).map((s) => s.toArray())).toStrictEqual([
        { id: '100-nightly', name: 'nightly', status: 'available', sizeGb: null, diskGb: null, createdAt: Carbon.createFromTimestamp(1763900000).toAtomString() },
        { id: '100-before-upgrade', name: 'before upgrade', status: 'available', sizeGb: null, diskGb: null, createdAt: Carbon.createFromTimestamp(1763000000).toAtomString() },
    ]);
    expect(await provider.snapshot(integration, '100', 'Before upgrade!')).toMatchObject({ id: '100-before-upgrade-2', name: 'Before upgrade!', status: 'creating' });
    expect(pve.bodyOf('POST', 'nodes/pve1/qemu/100/snapshot')).toStrictEqual({ snapname: 'before-upgrade-2', description: 'Before upgrade!' });
    expect((await provider.snapshots(integration, '100'))[0].status).toBe('creating');
    expect((await provider.snapshot(integration, '100', '2026 nightly')).id).toBe('100-s-2026-nightly');
    pve.finishTasks();
    await provider.deleteSnapshot(integration, '100-nightly');
    expect(pve.called('DELETE')).toStrictEqual(['DELETE nodes/pve1/qemu/100/snapshot/nightly']);
    expect((await failure(provider.deleteSnapshot(integration, 'nightly'))).reason).toBe(IntegrationFailed.NOT_FOUND);
    expect((await failure(provider.deleteSnapshot(integration, '101-nightly'))).reason).toBe(IntegrationFailed.NOT_FOUND);

    pve.taskPolls = 1;
    pve.calls = [];
    await provider.delete(integration, '100');
    expect(pve.called('POST')).toStrictEqual(['POST nodes/pve1/qemu/100/status/stop']);
    expect(pve.called('DELETE')).toStrictEqual(['DELETE nodes/pve1/qemu/100']);
    expect(pve.calls.find((c) => c.method === 'DELETE')!.query).toStrictEqual({ purge: '1', 'destroy-unreferenced-disks': '1' });
    expect(pve.guests.get(100)!.lock).toBe('destroyed');
});
