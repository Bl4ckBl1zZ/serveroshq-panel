import { afterEach, describe, expect, test } from 'vitest';
import { CURLOPT_RESOLVE, ConnectionException, Http, resetHttpFakes } from '@/server/httpClient';
import { FakeProxmox } from './FakeProxmox';

const BASE = `https://${FakeProxmox.HOST}:8006/api2/json/`;
const RESOLVE = [`${FakeProxmox.HOST}:8006:${FakeProxmox.IP}`];

/** A request the way ProxmoxClient sends one: the token, a pinned address or a pinned certificate. */
const pve = (pin: string | null = null, token: string = FakeProxmox.TOKEN) => {
    const headers = { Authorization: 'PVEAPIToken=' + token, 'User-Agent': 'ServerOS' };

    return pin === null
        ? Http.baseUrl(BASE).asForm().withHeaders(headers).withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: RESOLVE } })
        : Http.baseUrl(`https://${FakeProxmox.IP}:8006/api2/json/`)
              .asForm()
              .withHeaders({ ...headers, Host: FakeProxmox.HOST + ':8006' })
              .withOptions({ allow_redirects: false, verify: false, stream_context: { ssl: { peer_fingerprint: { sha256: pin } } } });
};

afterEach(() => resetHttpFakes());

describe('FakeProxmox', () => {
    test('answers the version, nodes and cluster, recording the transport options', async () => {
        const fake = FakeProxmox.install();
        expect((await pve().get('version')).json()).toEqual({ data: { version: '8.2.4', release: '8.2', repoid: 'b8a8a8a8' } });
        expect((await pve().get('nodes')).json('data.1.node')).toBe('pve2');
        expect((await pve().get('cluster/status')).json('data')).toEqual([
            { type: 'cluster', id: 'cluster', name: 'homelab', nodes: 2, quorate: 1, version: 4 },
            { type: 'node', id: 'node/pve1', name: 'pve1', online: 1, local: 0 },
            { type: 'node', id: 'node/pve2', name: 'pve2', online: 1, local: 0 },
        ]);
        expect(fake.called()).toEqual(['GET version', 'GET nodes', 'GET cluster/status']);
        expect(fake.calls[0]).toMatchObject({ host: FakeProxmox.HOST, hostHeader: FakeProxmox.HOST + ':8006', verify: null, pin: null, resolve: RESOLVE, query: [] });
    });

    test('fails TLS the way PHP and curl do when the certificate is pinned', async () => {
        const fake = FakeProxmox.install();
        fake.certificate = FakeProxmox.FINGERPRINT;
        expect((await pve(FakeProxmox.FINGERPRINT).get('version')).status()).toBe(200);
        expect(fake.calls[0]).toMatchObject({ host: FakeProxmox.IP, hostHeader: FakeProxmox.HOST + ':8006', pin: FakeProxmox.FINGERPRINT, verify: false, resolve: null });

        await expect(pve('0'.repeat(64)).get('version')).rejects.toThrow(ConnectionException);
        await expect(pve('0'.repeat(64)).get('version')).rejects.toThrow('Error creating resource: [message] fopen(): peer_fingerprint match failure; [file] StreamHandler.php');
        await expect(pve().get('version')).rejects.toThrow('cURL error 60: SSL certificate problem: self-signed certificate (see https://curl.haxx.se/libcurl/c/libcurl-errors.html)');
    });

    test('turns down a wrong token and fails the next call to a path', async () => {
        const fake = FakeProxmox.install();
        const denied = await pve(null, 'serveros@pve!panel=wrong').get('nodes');
        expect([denied.status(), denied.json()]).toEqual([401, { data: null, message: 'authentication failure\n' }]);

        fake.failNext('get', 'nodes', 596, { message: 'Connection timed out\n' });
        const failed = await pve().get('nodes');
        expect([failed.status(), failed.json()]).toEqual([596, { data: null, message: 'Connection timed out\n' }]);
        expect((await pve().get('nodes')).status()).toBe(200);
        expect((await pve().get('nodes/pve1/qemu')).json()).toEqual({ data: null, message: "Method 'GET /nodes/pve1/qemu' not implemented\n" });
    });

    test('runs power changes as tasks that finish after a call', async () => {
        const fake = FakeProxmox.install().vm(101, 'web-1', 'pve1', {}, { status: 'stopped' });
        const started = await pve().post('nodes/pve1/qemu/101/status/start');
        const upid = started.json('data') as string;
        expect(upid).toBe('UPID:pve1:00000FA1:00000065:69248101:qmstart:101:serveros@pve!panel:');
        expect(fake.guests.get(101)?.status).toBe('stopped');
        expect(fake.bodyOf('POST', 'nodes/pve1/qemu/101/status/start')).toEqual([]);

        const status = `nodes/pve1/tasks/${encodeURIComponent(upid)}/status`;
        expect((await pve().get(status)).json('data')).toEqual({ status: 'stopped', exitstatus: 'OK', upid, node: 'pve1' });
        expect(fake.guests.get(101)?.status).toBe('running');
        expect((await pve().post('nodes/pve1/qemu/101/status/start')).json('message')).toBe('VM 101 already running\n');
        expect((await pve().get('nodes/pve2/qemu/101/config')).json('message')).toBe("Configuration file 'nodes/pve2/qemu-server/101.conf' does not exist\n");
    });

    test('clones a template into a copy of its own, in insertion order', async () => {
        const fake = FakeProxmox.install()
            .vm(9000, 'ubuntu-template', 'pve1', {}, { template: 1, status: 'stopped' })
            .vm(101, 'web-1');
        const clone = await pve().post('nodes/pve1/qemu/9000/clone', { newid: '150', name: 'api-1', full: '1' });
        expect(clone.json('data')).toMatch(/^UPID:pve1:.*:qmclone:9000:/);
        expect(fake.bodyOf('POST', 'nodes/pve1/qemu/9000/clone')).toEqual({ newid: '150', name: 'api-1', full: '1' });
        fake.withAgentAddresses(150, ['203.0.113.50/24']);
        expect(fake.guests.get(9000)?.agent.interfaces).toEqual([]);
        expect(fake.guests.get(150)?.config.scsi0).toBe('local-lvm:vm-150-disk-0,size=32G');

        const resources = (await pve().get('cluster/resources')).json('data') as { vmid: number; lock?: string }[];
        expect(resources.map((r) => r.vmid)).toEqual([9000, 101, 150]);
        expect(resources[2].lock).toBeUndefined();
        expect((await pve().get('cluster/nextid')).json('data')).toBe('200');
    });

    test('keeps config changes pending on a running VM until it restarts', async () => {
        const fake = FakeProxmox.install().vm(101, 'web-1');
        expect((await pve().put('nodes/pve1/qemu/101/config', { cores: 4, memory: 8192 })).json()).toEqual({ data: null });
        const config = (await pve().get('nodes/pve1/qemu/101/config')).json('data');
        expect(config).toMatchObject({ cores: '4', memory: '8192' });
        expect(config.digest).toMatch(/^[0-9a-f]{40}$/);
        expect(fake.guests.get(101)?.config.cores).toBe(2);
        expect((await pve().get('nodes/pve1/qemu/101/pending')).json('data.1')).toEqual({ key: 'cores', value: 2, pending: '4' });

        const tooSmall = await pve().put('nodes/pve1/qemu/101/config', { memory: 8 });
        expect([tooSmall.status(), tooSmall.json('errors')]).toEqual([400, { memory: 'value must be >= 16' }]);
        expect((await pve().put('nodes/pve1/qemu/101/resize', { disk: 'scsi0', size: '64G' })).json('data')).toMatch(/:resize:101:/);
        expect(fake.guests.get(101)?.config.scsi0).toBe('local-lvm:vm-101-disk-0,size=64G');

        const reboot = (await pve().post('nodes/pve1/qemu/101/status/reboot')).json('data') as string;
        fake.finishTasks();
        expect(fake.tasks[reboot].apply).toBeNull();
        expect(fake.guests.get(101)?.config.cores).toBe('4');
        expect(fake.guests.get(101)?.pending).toEqual({});
    });

    test('takes snapshots and runs commands through the guest agent', async () => {
        const fake = FakeProxmox.install().vm(101, 'web-1').container(200, 'ct-1', '10.0.0.5/24');
        const bad = await pve().post('nodes/pve1/qemu/101/snapshot', { snapname: '1st' });
        expect([bad.status(), bad.json()]).toEqual([400, { data: null, errors: { snapname: 'invalid format - invalid configuration ID' }, message: 'Parameter verification failed.\n' }]);
        await pve().post('nodes/pve1/qemu/101/snapshot', { snapname: 'before-upgrade', description: 'Before' });
        expect(fake.guests.get(101)?.lock).toBe('snapshot');
        expect((await pve().get('nodes/pve1/qemu/101/snapshot')).json('data.1')).toEqual({ name: 'current', description: 'You are here!', running: 1 });
        expect(fake.guests.get(101)?.lock).toBeNull();

        const exec = await pve().post('nodes/pve1/qemu/101/agent/exec', { command: 'sh', 'input-data': 'echo hi' });
        const pid = exec.json('data.pid') as number;
        expect(pid).toBe(4000);
        expect(fake.execs[pid]).toMatchObject({ vmid: 101, command: 'sh', input: 'echo hi' });
        expect((await pve().get('nodes/pve1/qemu/101/agent/exec-status', { pid })).json('data')).toEqual({ exited: 0 });
        expect((await pve().get('nodes/pve1/qemu/101/agent/exec-status', { pid })).json('data')).toEqual({ exited: 1, exitcode: 0, 'out-data': 'Installed serverosd.\n' });

        expect((await pve().get('nodes/pve1/lxc/200/interfaces')).json('data.1')).toEqual({ name: 'eth0', inet: '10.0.0.5/24', hwaddr: 'bc:24:11:00:00:09' });
        expect((await pve().get('nodes/pve1/lxc/200/config')).json('data.digest')).toBe('97d170e1550eee4afc0af065b78cda302a97674c');
    });
});
