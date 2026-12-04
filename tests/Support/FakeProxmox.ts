/**
 * Mirrors tests/Support/FakeProxmox.php.
 *
 * A small stand-in for the Proxmox VE API, so tests never call a real one.
 * It keeps nodes, VMs, containers and their snapshots, runs every change as
 * a task that finishes after a few more calls, knows the QEMU
 * guest agent, records every call with the transport options it was sent
 * with, and can be told to fail the next calls to a path.
 *
 * `certificate` is the SHA-256 fingerprint of the certificate it answers
 * with, or null for one a trusted authority signed: a request pinned to
 * another fingerprint, or one that isn't pinned to a self-signed one, fails
 * the way PHP's and curl's TLS do, before anything is answered.
 *
 *   const pve = FakeProxmox.install().vm(9000, 'ubuntu-template', 'pve1', {}, { template: 1 }).vm(101, 'web-1');
 *   pve.failNext('POST', 'nodes/pve1/qemu/101/status/start', 500, { message: 'boom\n' });
 *   expect(pve.guests.get(101)?.status).toBe('running');   // PHP: $fake->guests[101]['status']
 *   expect(pve.calls.at(-1)?.pin).toBe(FakeProxmox.FINGERPRINT);
 *
 * Deviation from PHP: `guests` is a Map keyed by vmid (PHP's int-keyed array keeps
 * insertion order; a JS object would sort the ids), so `$fake->guests[101]` is
 * `fake.guests.get(101)`.
 */
import { createHash } from 'node:crypto';
import { CURLOPT_RESOLVE, type FakeResponse, type FakeValue, type HttpOptions, Http, type Request, parseStr, phpJsonEncode } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { time } from '@/server/laravel/clock';
import { intval, rtrim, strval } from '@/server/laravel/php';
import { has, isEmptyArray, isPhpArray, rawurldecode } from './support/phpFakeHelpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

type Params = Record<string, Json>;

export interface Task {
    node: string;
    polls: number;
    exit: string;
    apply: (() => void) | null;
}

export interface Exec {
    vmid: number;
    command: Json;
    input: string;
    polls: number;
    exitcode: number;
    out: string;
}

export interface Call {
    method: string;
    path: string;
    body: Params;
    query: Params;
    host: string;
    hostHeader: string;
    verify: Json;
    pin: string | null;
    resolve: Json;
}

function sha1(value: string): string {
    return createHash('sha1').update(value, 'utf8').digest('hex');
}

/** sprintf('%08X', $n). */
function hex8(n: number): string {
    return n.toString(16).toUpperCase().padStart(8, '0');
}

/** PHP json_encode of an array: an empty one is `[]`. */
function encodeArray(value: Params): string {
    return isEmptyArray(value) ? '[]' : phpJsonEncode(value);
}

export class FakeProxmox {
    static readonly TOKEN = 'serveros@pve!panel=fake-proxmox-secret-for-tests';

    static readonly HOST = 'pve.example.com';

    static readonly IP = '203.0.113.20';

    static readonly FINGERPRINT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    static readonly GIB = '1073741824';

    certificate: string | null = null;

    version = '8.2.4';

    cluster: string | null = 'homelab';

    nodes: Record<string, Params> = {
        pve1: { node: 'pve1', status: 'online', maxcpu: 16, maxmem: 68719476736 },
        pve2: { node: 'pve2', status: 'online', maxcpu: 8, maxmem: 34359738368 },
    };

    permissions: Record<string, Record<string, number>> = {
        '/': {
            'VM.Audit': 1,
            'VM.PowerMgmt': 1,
            'VM.Config.CPU': 1,
            'VM.Config.Memory': 1,
            'VM.Config.Disk': 1,
            'VM.Config.Cloudinit': 1,
            'VM.Snapshot': 1,
            'VM.Clone': 1,
            'VM.Allocate': 1,
            'Datastore.AllocateSpace': 1,
            'VM.Monitor': 1,
            'Sys.Audit': 1,
        },
    };

    /** vmid => guest, in the order they were added (PHP's int-keyed array). */
    guests = new Map<number, Params>();

    tasks: Record<string, Task> = {};

    execs: Record<number, Exec> = {};

    calls: Call[] = [];

    /** Calls before a task is done. */
    taskPolls = 1;

    /** Reads of an exec's status before it's done. */
    execPolls = 1;

    /** Whether a disk resize answers with a task (Proxmox VE 8) or nothing (7). */
    resizeTasks = true;

    private failures: Record<string, { status: number; body: Params }[]> = {};

    private nextId = 200;

    private nextTask = 1;

    private nextPid = 4000;

    static install(strict = true): FakeProxmox {
        const fake = new FakeProxmox();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ '*:8006/api2/json/*': (request: Request, options: HttpOptions) => fake.handle(request, options) });

        return fake;
    }

    /** A QEMU VM, or a template with template: 1. */
    vm(vmid: number, name: string, node = 'pve1', config: Params = {}, overrides: Params = {}): this {
        this.guests.set(vmid, {
            type: 'qemu',
            vmid,
            name,
            node,
            status: 'running',
            template: 0,
            lock: null,
            config: {
                name,
                cores: 2,
                sockets: 1,
                memory: '4096',
                ostype: 'l26',
                agent: '1',
                boot: 'order=scsi0;net0',
                scsi0: `local-lvm:vm-${vmid}-disk-0,size=32G`,
                ide2: `local-lvm:vm-${vmid}-cloudinit,media=cdrom`,
                net0: 'virtio=BC:24:11:00:00:01,bridge=vmbr0',
                hotplug: 'network,disk,usb',
                numa: 0,
                ...config,
            },
            pending: {},
            snapshots: {},
            agent: { up: true, interfaces: [] },
            ...overrides,
        });

        return this;
    }

    withAgentAddresses(vmid: number, addresses: string[], iface = 'eth0'): this {
        this.guest(vmid).agent.interfaces = [
            { name: 'lo', 'ip-addresses': [{ 'ip-address': '127.0.0.1', 'ip-address-type': 'ipv4', prefix: 8 }] },
            { name: 'docker0', 'ip-addresses': [{ 'ip-address': '172.17.0.1', 'ip-address-type': 'ipv4', prefix: 16 }] },
            {
                name: iface,
                'hardware-address': 'bc:24:11:00:00:01',
                'ip-addresses': addresses.map((ip) => ({
                    'ip-address': ip.split('/')[0],
                    'ip-address-type': ip.includes(':') ? 'ipv6' : 'ipv4',
                    prefix: intval(ip.split('/')[1] ?? 24),
                })),
            },
        ];

        return this;
    }

    container(vmid: number, name: string, inet: string | null, node = 'pve1', overrides: Params = {}): this {
        this.guests.set(vmid, {
            type: 'lxc',
            vmid,
            name,
            node,
            status: 'running',
            template: 0,
            lock: null,
            maxcpu: 1,
            maxmem: 1073741824,
            maxdisk: 8589934592,
            interfaces: [
                { name: 'lo', inet: '127.0.0.1/8', inet6: '::1/128', hwaddr: '00:00:00:00:00:00' },
                inet === null ? null : { name: 'eth0', inet, hwaddr: 'bc:24:11:00:00:09' },
            ].filter((i) => i !== null),
            config: {},
            pending: {},
            snapshots: {},
            agent: { up: false, interfaces: [] },
            ...overrides,
        });

        return this;
    }

    snapshotOf(vmid: number, name: string, description: string, time: number): this {
        this.guest(vmid).snapshots[name] = { name, description, snaptime: time, vmstate: 0, parent: null };

        return this;
    }

    failNext(method: string, path: string, status: number, body: Params = {}): this {
        const key = method.toUpperCase() + ' ' + path;
        (this.failures[key] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    bodyOf(method: string, path: string): Params | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    /** Lets every task finish now. */
    finishTasks(): void {
        for (const upid of Object.keys(this.tasks)) {
            this.tasks[upid].polls = 0;
            this.settle(upid);
        }
    }

    handle(request: Request, options: HttpOptions): FakeValue {
        const url = parseUri(request.url());
        const path = url.path.replace(/^\/api2\/json\//, '');
        const parsed = parseStr(url.query);
        const query: Params = isEmptyArray(parsed) ? [] : parsed;
        const method = request.method().toUpperCase();
        const body = request.data();
        const fingerprint = options.stream_context?.ssl?.peer_fingerprint;
        const pin = isPhpArray(fingerprint) ? (fingerprint.sha256 ?? null) : null;
        this.calls.push({
            method,
            path,
            body: isPhpArray(body) && !isEmptyArray(body) ? body : [],
            query,
            host: url.host,
            hostHeader: request.header('Host')[0] ?? '',
            verify: options.verify ?? null,
            pin: typeof pin === 'string' ? pin : null,
            resolve: options.curl?.[CURLOPT_RESOLVE] ?? null,
        });

        if (pin !== null && pin !== this.certificate) {
            return Http.failedConnection('Error creating resource: [message] fopen(): peer_fingerprint match failure; [file] StreamHandler.php');
        }
        if (pin === null && this.certificate !== null) {
            return Http.failedConnection('cURL error 60: SSL certificate problem: self-signed certificate (see https://curl.haxx.se/libcurl/c/libcurl-errors.html)');
        }

        const key = method + ' ' + path;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Params };

            return Http.response({ data: null, ...failure.body }, failure.status);
        }
        if ((request.header('Authorization')[0] ?? '') !== 'PVEAPIToken=' + FakeProxmox.TOKEN) {
            return Http.response({ data: null, message: 'authentication failure\n' }, 401);
        }
        this.tick();

        return this.route(method, path, isPhpArray(body) && !isEmptyArray(body) ? body : [], query);
    }

    private guest(vmid: number): Params {
        return this.guests.get(vmid) as Params;
    }

    private route(method: string, path: string, body: Params, query: Params): FakeResponse {
        const p = path.split('/');
        if (method === 'GET' && path === 'version') {
            return this.ok({ version: this.version, release: this.version.slice(0, 3), repoid: 'b8a8a8a8' });
        }
        if (method === 'GET' && path === 'nodes') {
            return this.ok(Object.values(this.nodes));
        }
        if (method === 'GET' && path === 'cluster/status') {
            return this.ok([
                ...(this.cluster === null ? [] : [{ type: 'cluster', id: 'cluster', name: this.cluster, nodes: Object.keys(this.nodes).length, quorate: 1, version: 4 }]),
                ...Object.values(this.nodes).map((n) => ({ type: 'node', id: 'node/' + n.node, name: n.node, online: 1, local: 0 })),
            ]);
        }
        if (method === 'GET' && path === 'access/permissions') {
            return this.ok(this.permissions);
        }
        if (method === 'GET' && path === 'cluster/resources') {
            return this.ok([...this.guests.keys()].map((vmid) => this.resource(vmid)));
        }
        if (method === 'GET' && path === 'cluster/nextid') {
            return this.ok(String(this.nextId));
        }
        if (p[0] === 'nodes' && (p[2] ?? null) === 'tasks' && (p[4] ?? null) === 'status' && method === 'GET') {
            return has(this.tasks, rawurldecode(p[3])) ? this.ok(this.taskStatus(rawurldecode(p[3]))) : this.error(500, 'no such task');
        }
        if (p[0] !== 'nodes' || !['qemu', 'lxc'].includes(p[2] ?? null) || p[3] === undefined) {
            return this.error(501, `Method '${method} /${path}' not implemented`);
        }

        const node = p[1];
        const vmid = intval(p[3]);
        const guest = this.guests.get(vmid) ?? null;
        if (guest === null || guest.node !== node || guest.type !== p[2]) {
            return this.error(500, `Configuration file 'nodes/${node}/${p[2]}-server/${vmid}.conf' does not exist`);
        }
        const rest = p.slice(4).join('/');

        if (method === 'GET' && p[2] === 'lxc' && rest === 'interfaces') return guest.status === 'running' ? this.ok(guest.interfaces) : this.error(500, 'CT is not running');
        if (method === 'GET' && rest === 'config') return this.ok(this.config(vmid));
        if (method === 'PUT' && rest === 'config') return this.setConfig(vmid, body);
        if (method === 'GET' && rest === 'pending') return this.ok(this.pending(vmid));
        if (method === 'PUT' && rest === 'resize') return this.resize(vmid, body);
        if (method === 'GET' && rest === 'status/current') return this.ok({ status: guest.status, vmid, name: guest.name, lock: guest.lock, agent: 1 });
        if (method === 'POST' && rest.startsWith('status/')) return this.power(vmid, rest.slice(7));
        if (method === 'POST' && rest === 'clone') return this.cloneOf(vmid, body);
        if (method === 'GET' && rest === 'snapshot') return this.ok([...Object.values(guest.snapshots), { name: 'current', description: 'You are here!', running: 1 }]);
        if (method === 'POST' && rest === 'snapshot') return this.takeSnapshot(vmid, body);
        if (method === 'DELETE' && rest.startsWith('snapshot/')) return this.deleteSnapshot(vmid, rawurldecode(rest.slice(9)));
        if (method === 'DELETE' && rest === '') return this.destroy(vmid, query);
        if (method === 'POST' && rest === 'agent/ping') return this.agentUp(vmid) ? this.ok(null) : this.error(500, 'QEMU guest agent is not running');
        if (method === 'GET' && rest === 'agent/network-get-interfaces') {
            return this.agentUp(vmid) ? this.ok({ result: guest.agent.interfaces }) : this.error(500, 'QEMU guest agent is not running');
        }
        if (method === 'POST' && rest === 'agent/exec') return this.exec(vmid, body);
        if (method === 'GET' && rest === 'agent/exec-status') return this.execStatus(intval(query.pid ?? 0));

        return this.error(501, `Method '${method} /${path}' not implemented`);
    }

    private ok(data: Json): FakeResponse {
        return Http.response({ data });
    }

    private error(status: number, message: string): FakeResponse {
        return Http.response({ data: null, message: message + '\n' }, status);
    }

    private agentUp(vmid: number): boolean {
        const guest = this.guest(vmid);

        return guest.status === 'running' && Boolean(guest.agent.up) && strval(guest.config.agent ?? '0').startsWith('1');
    }

    private resource(vmid: number): Params {
        const g = this.guest(vmid);
        if (g.type === 'lxc') {
            return {
                id: `lxc/${vmid}`,
                type: 'lxc',
                vmid,
                name: g.name,
                node: g.node,
                status: g.status,
                template: g.template,
                maxcpu: g.maxcpu,
                maxmem: g.maxmem,
                maxdisk: g.maxdisk,
                ...(g.lock === null ? {} : { lock: g.lock }),
            };
        }
        const c = g.config;
        const m = /size=(\d+)G/.exec(strval(c.scsi0 ?? ''));

        return {
            id: `qemu/${vmid}`,
            type: 'qemu',
            vmid,
            name: g.name,
            node: g.node,
            status: g.status,
            template: g.template,
            maxcpu: intval(c.cores) * intval(c.sockets ?? 1),
            maxmem: intval(c.memory) * 1048576,
            maxdisk: intval(m?.[1] ?? 0) * intval(FakeProxmox.GIB),
            ...(g.lock === null ? {} : { lock: g.lock }),
        };
    }

    /** config with pending changes applied, like Proxmox's GET */
    private config(vmid: number): Params {
        const g = this.guest(vmid);

        return { ...g.config, ...g.pending, digest: sha1(encodeArray(g.config)), ...(g.template ? { template: 1 } : {}) };
    }

    private pending(vmid: number): Params[] {
        const g = this.guest(vmid);
        const out: Params[] = [];
        for (const key of Object.keys({ ...g.config, ...g.pending })) {
            const row: Params = { key, value: g.config[key] ?? null };
            if (Object.hasOwn(g.pending, key)) {
                row.pending = g.pending[key];
            }
            out.push(row);
        }

        return out;
    }

    private setConfig(vmid: number, body: Params): FakeResponse {
        const g = this.guest(vmid);
        if (g.lock !== null) {
            return this.error(500, `VM is locked (${g.lock})`);
        }
        if (has(body, 'sshkeys') && rawurldecode(strval(body.sshkeys)) === strval(body.sshkeys) && strval(body.sshkeys).includes(' ')) {
            return Http.response({ data: null, errors: { sshkeys: 'invalid urlencoded string' }, message: 'Parameter verification failed.\n' }, 400);
        }
        if (has(body, 'memory') && intval(body.memory) < 16) {
            return Http.response({ data: null, errors: { memory: 'value must be >= 16' }, message: 'Parameter verification failed.\n' }, 400);
        }
        for (const [key, value] of Object.entries(body)) {
            let live: boolean;
            switch (key) {
                case 'cores':
                case 'sockets':
                    live = false;
                    break;
                case 'memory':
                    live = strval(g.config.hotplug).includes('memory') && intval(g.config.numa) === 1;
                    break;
                default:
                    live = true;
            }
            if (g.status === 'running' && !live) {
                g.pending[key] = strval(value);
            } else {
                g.config[key] = strval(value);
                delete g.pending[key];
            }
        }

        return this.ok(null);
    }

    private resize(vmid: number, body: Params): FakeResponse {
        const disk = strval(body.disk ?? '');
        const value = strval(this.guest(vmid).config[disk] ?? '');
        const m = /size=(\d+)G/.exec(value);
        if (m === null) {
            return this.error(500, `disk '${disk}' does not exist`);
        }
        const to = intval(rtrim(strval(body.size ?? ''), 'G'));
        if (to < intval(m[1])) {
            return this.error(500, 'shrinking disks is not supported');
        }
        this.guest(vmid).config[disk] = value.replace(/size=\d+G/g, `size=${to}G`);

        return this.resizeTasks ? this.ok(this.task(this.guest(vmid).node, 'resize', vmid)) : this.ok(null);
    }

    private power(vmid: number, what: string): FakeResponse {
        const g = this.guest(vmid);
        if (what === 'start' && g.status === 'running') {
            return this.error(500, `VM ${vmid} already running`);
        }
        if (['stop', 'shutdown', 'reboot'].includes(what) && g.status !== 'running') {
            return this.error(500, `VM ${vmid} not running`);
        }
        if (g.lock !== null) {
            return this.error(500, `VM is locked (${g.lock})`);
        }

        return this.ok(
            this.task(g.node, 'qm' + what, vmid, () => {
                const guest = this.guest(vmid);
                guest.status = ['stop', 'shutdown'].includes(what) ? 'stopped' : 'running';
                if (what !== 'reboot' && what !== 'start') {
                    return;
                }
                for (const [key, value] of Object.entries(guest.pending)) {
                    guest.config[key] = value;
                }
                guest.pending = {};
            }),
        );
    }

    private cloneOf(template: number, body: Params): FakeResponse {
        // PHP copies the array, nested ones included.
        const source = structuredClone(this.guest(template));
        const newid = intval(body.newid ?? 0);
        if (this.guests.has(newid)) {
            return this.error(500, `unable to create VM ${newid}: config file already exists`);
        }
        this.nextId = Math.max(this.nextId, newid + 1);
        const config: Params = { ...source.config };
        for (const [key, value] of Object.entries(config)) {
            config[key] = typeof value === 'string' ? value.split(`vm-${template}-`).join(`vm-${newid}-`) : value;
        }
        this.guests.set(newid, {
            ...source,
            vmid: newid,
            name: strval(body.name),
            template: 0,
            status: 'stopped',
            lock: 'clone',
            config: { ...config, name: strval(body.name) },
            snapshots: {},
            pending: {},
        });

        return this.ok(
            this.task(source.node, 'qmclone', template, () => {
                this.guest(newid).lock = null;
            }),
        );
    }

    private takeSnapshot(vmid: number, body: Params): FakeResponse {
        const name = strval(body.snapname ?? '');
        if (!/^[a-z][a-z0-9_-]{1,39}$/i.test(name)) {
            return Http.response({ data: null, errors: { snapname: 'invalid format - invalid configuration ID' }, message: 'Parameter verification failed.\n' }, 400);
        }
        const guest = this.guest(vmid);
        if (Object.hasOwn(guest.snapshots, name)) {
            return this.error(500, `snapshot name '${name}' already used`);
        }
        guest.snapshots[name] = { name, description: strval(body.description ?? ''), snaptime: time(), vmstate: 0, parent: null };
        guest.lock = 'snapshot';

        return this.ok(
            this.task(guest.node, 'qmsnapshot', vmid, () => {
                this.guest(vmid).lock = null;
            }),
        );
    }

    private deleteSnapshot(vmid: number, name: string): FakeResponse {
        const guest = this.guest(vmid);
        if (!Object.hasOwn(guest.snapshots, name)) {
            return this.error(500, `snapshot '${name}' does not exist`);
        }
        delete guest.snapshots[name];

        return this.ok(this.task(guest.node, 'qmdelsnapshot', vmid));
    }

    private destroy(vmid: number, query: Params): FakeResponse {
        void query;
        const guest = this.guest(vmid);
        if (guest.status === 'running') {
            return this.error(500, `VM ${vmid} is running - destroy failed`);
        }
        const node = guest.node;
        guest.lock = 'destroyed';

        return this.ok(
            this.task(node, 'qmdestroy', vmid, () => {
                this.guests.delete(vmid);
            }),
        );
    }

    private exec(vmid: number, body: Params): FakeResponse {
        if (!this.agentUp(vmid)) {
            return this.error(500, 'QEMU guest agent is not running');
        }
        const pid = this.nextPid++;
        this.execs[pid] = { vmid, command: body.command ?? null, input: strval(body['input-data'] ?? ''), polls: this.execPolls, exitcode: 0, out: 'Installed serverosd.\n' };

        return this.ok({ pid });
    }

    private execStatus(pid: number): FakeResponse {
        if (!Object.hasOwn(this.execs, pid)) {
            return this.error(500, `Agent error: PID ${pid} does not exist`);
        }
        if (this.execs[pid].polls-- > 0) {
            return this.ok({ exited: 0 });
        }

        return this.ok({ exited: 1, exitcode: this.execs[pid].exitcode, 'out-data': this.execs[pid].out });
    }

    private task(node: string, type: string, vmid: number, apply: (() => void) | null = null): string {
        const n = this.nextTask++;
        const upid = `UPID:${node}:${hex8(4000 + n)}:${hex8(100 + n)}:${hex8(1764000000 + n)}:${type}:${vmid}:${FakeProxmox.TOKEN.split('=')[0]}:`;
        this.tasks[upid] = { node, polls: this.taskPolls, exit: 'OK', apply };

        return upid;
    }

    /** Makes the next task of a kind fail with Proxmox's words. */
    failTask(upid: string, exit: string): void {
        this.tasks[upid].exit = exit;
        this.tasks[upid].apply = null;
    }

    // Time passes with every call: each task that's still going gets one step nearer done.
    private tick(): void {
        for (const upid of Object.keys(this.tasks)) {
            if (this.tasks[upid].polls > 0) {
                this.tasks[upid].polls--;
            }
            this.settle(upid);
        }
    }

    private settle(upid: string): void {
        const task = this.tasks[upid];
        if (task.polls <= 0 && task.apply !== null) {
            task.apply();
            task.apply = null;
        }
    }

    private taskStatus(upid: string): Params {
        const task = this.tasks[upid];

        return task.polls > 0 ? { status: 'running', upid, node: task.node } : { status: 'stopped', exitstatus: task.exit, upid, node: task.node };
    }
}
