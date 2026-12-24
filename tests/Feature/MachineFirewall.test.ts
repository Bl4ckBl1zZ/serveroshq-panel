/** tests/Feature/MachineFirewallTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, mcpRequest, pestTest, postJson, getJson, withHeaders } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Firewall } from '@/server/support/Firewall';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { SecurityScan } from '@/server/support/SecurityScan';

type Bag = Record<string, any>;
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function firewallMachine(firewall: Bag | false | null = null): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    const listener = (port: number, exe: string, address = '0.0.0.0') => ({ proto: 'tcp', address, port, pid: 1, exe, user: 'root' });
    const inventory: Bag = {
        scanned_at: now().getTimestamp(),
        complete: true,
        services: [],
        listeners: [
            listener(22, '/usr/sbin/sshd'),
            listener(443, '/usr/sbin/nginx'),
            listener(5432, '/usr/lib/postgresql/16/bin/postgres'),
            listener(6379, '/usr/bin/redis-server'),
            listener(8080, '/usr/bin/docker-proxy'),
            listener(3306, '/usr/sbin/mysqld', '127.0.0.1'),
        ],
        warnings: [],
    };
    if (firewall !== false) {
        inventory.firewall = firewall ?? {
            backend: 'ufw',
            installed: true,
            active: true,
            default_incoming: 'deny',
            rules: [
                { verdict: 'allow', ports: [{ start: 22, end: 22 }], proto: 'tcp', source: null, ipv6: false, managed: false, text: '22/tcp ALLOW IN Anywhere' },
                { verdict: 'allow', ports: [{ start: 443, end: 443 }], proto: 'tcp', source: null, ipv6: false, managed: false, text: '443/tcp ALLOW IN Anywhere' },
                { verdict: 'allow', ports: [{ start: 5432, end: 5432 }], proto: 'tcp', source: null, ipv6: false, managed: false, text: '5432/tcp ALLOW IN Anywhere' },
                { verdict: 'allow', ports: [{ start: 6004, end: 6004 }], proto: 'tcp', source: null, ipv6: false, managed: false, opaque: true, text: '6004/tcp on eth0 ALLOW IN Anywhere' },
            ],
            ports: [
                { port: 22, proto: 'tcp', exposure: 'open', because: '22/tcp ALLOW IN Anywhere' },
                { port: 443, proto: 'tcp', exposure: 'open', because: '443/tcp ALLOW IN Anywhere' },
                { port: 5432, proto: 'tcp', exposure: 'open', because: '5432/tcp ALLOW IN Anywhere' },
                { port: 6379, proto: 'tcp', exposure: 'blocked', because: 'ufw blocks anything no rule allows' },
                { port: 8080, proto: 'tcp', exposure: 'docker', because: 'Published by a Docker container, so connections get in before the firewall can block them' },
            ],
            unreadable: 0,
            notes: [],
        };
    }
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory }).save();

    return [workspace, machine, workspace.url() + `/machines/${machine.id}`];
}

function firewallJobsSent(): Bag[] {
    return Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => (r.data().command as Bag).job as Bag);
}

const ingest = async (machine: Machine, payload: Bag) =>
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'job_update', payload }] })).assertOk();

test('the machine page shows what the internet can reach', async () => {
    const [workspace, , url] = await firewallMachine();

    const view = (((await actingAs(await ownerOf(workspace)).get(`${url}/ports`)).assertOk().inertiaProps() as Bag).machine as Bag).firewall as Bag;

    expect(view.supported).toBe(true);
    expect(view.unavailable).toBeNull();
    expect(Object.fromEntries((view.ports as Bag[]).map((p) => [p.port, p.exposure]))).toStrictEqual({ 22: 'open', 443: 'open', 5432: 'open', 6379: 'blocked', 8080: 'docker' });
    expect((view.ports as Bag[]).find((p) => p.port === 5432)!.what).toBe('PostgreSQL');
    expect((view.ports as Bag[]).find((p) => p.port === 22)!.ssh).toBe(true);
    expect(view.rules[0].ports).toBe('22');
    expect(view.rules[0].opaque).toBe(false);
    expect(view.rules[3].opaque).toBe(true);
});

test('a daemon that doesn’t read the firewall shows public ports as reachable', async () => {
    const [, machine] = await firewallMachine(false);

    const view = Firewall.view(machine)!;

    expect(view.supported).toBe(false);
    expect(view.unavailable).toContain('sudo serverosd update');
    expect([...new Set(view.ports.map((p) => p.exposure))]).toStrictEqual([null]);
    expect(Firewall.exposedDatabases(machine).map((p) => p.port)).toStrictEqual([5432, 6379]);
});

test('closing a port sends the job, follows it and records who did it', async () => {
    const [workspace, , url] = await firewallMachine();

    const jobId = (await actingAs(await ownerOf(workspace)).postJson(`${url}/firewall`, { action: 'close', port: 5432 })).assertAccepted().json('jobId');

    expect(JSON.stringify(firewallJobsSent())).toBe(JSON.stringify([{ type: 'firewall_rule', action: 'close', rule: '5432/tcp' }]));
    expect((await Activity.query().where('action', 'machine.firewall').first())!.meta).toMatchObject({ action: 'close', port: '5432/tcp' });

    (await postJson(`${url}/firewall`, { action: 'close', port: 6380 })).assertStatus(409);

    (await getJson(`${url}/firewall/${jobId}`)).assertOk().assertJson({ state: 'queued' });
});

test('the daemon’s fresh read of the firewall replaces the old one when the change is done', async () => {
    const [, machine] = await firewallMachine();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'firewall_rule', command: [], state: 'running', log: [] });
    const after = structuredClone((machine.inventory as Bag).firewall) as Bag;
    after.ports[2] = { port: 5432, proto: 'tcp', exposure: 'blocked', because: 'ufw blocks anything no rule allows' };

    await ingest(machine, { job_id: job.id, state: 'succeeded', result: { exposure: 'blocked', firewall: after } });

    expect(Firewall.view((await machine.fresh())!)!.ports.find((p) => p.port === 5432)!.exposure).toBe('blocked');
    expect(Firewall.exposedDatabases((await machine.fresh())!).map((p) => p.port)).toStrictEqual([]);
});

const ingestInventory = async (machine: Machine, payload: Bag) =>
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'inventory', payload }] })
    ).assertOk();

test('the firewall a scan reports is kept, so the machine page can open and close ports', async () => {
    const [, reported] = await firewallMachine();
    const [workspace, machine, url] = await firewallMachine(false);

    await ingestInventory(machine, { ...(reported.inventory as Bag), scanned_at: now().getTimestamp() + 1 });

    await machine.refresh();
    expect(Firewall.view(machine)).toEqual(Firewall.view(reported));
    expect(Firewall.unavailable(Firewall.report(machine))).toBeNull();
    const view = (((await actingAs(await ownerOf(workspace)).get(`${url}/ports`)).assertOk().inertiaProps() as Bag).machine as Bag).firewall as Bag;
    expect(view.supported).toBe(true);
    expect(view.unavailable).toBeNull();
    expect((view.ports as Bag[]).find((p) => p.port === 6379)!.exposure).toBe('blocked');
});

test('a firewall report is kept in the shape the protocol says, from a scan or a change', async () => {
    const [, machine] = await firewallMachine(false);
    const sent = {
        backend: 'ufw',
        installed: 'yes',
        active: true,
        default_incoming: 'maybe',
        rules: [
            'junk',
            { verdict: 'accept', text: 'not a verdict' },
            { verdict: 'allow', ports: [{ start: '5432' }, { end: 9 }, 'x', { start: 8000, end: 8010 }], proto: ['tcp'], source: '10.0.0.0/8', ipv6: 'yes', managed: true, text: 5, extra: ['x'] },
        ],
        ports: [{ port: '5432', proto: 'tcp', exposure: 'wide open', because: ['x'] }, { proto: 'tcp' }, { port: 80 }],
        unreadable: 'many',
        notes: ['one', ['two']],
        extra: 'kept out',
    };
    const kept = {
        backend: 'ufw',
        installed: false,
        active: true,
        default_incoming: null,
        rules: [{ verdict: 'allow', ports: [{ start: 5432, end: 5432 }, { start: 8000, end: 8010 }], proto: null, source: '10.0.0.0/8', ipv6: false, managed: true, opaque: false, text: '' }],
        ports: [{ port: 5432, proto: 'tcp', exposure: 'unknown', because: null }],
        unreadable: 0,
        notes: ['one'],
    };
    const firewallOf = async () => ((await machine.refresh()).inventory as Bag).firewall as unknown;
    const change = async (firewall: unknown) => {
        const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'firewall_rule', command: [], state: 'running', log: [] });
        await ingest(machine, { job_id: job.id, state: 'succeeded', result: { firewall } });
    };

    await ingestInventory(machine, { ...(machine.inventory as Bag), scanned_at: now().getTimestamp() + 1, firewall: sent });
    expect(await firewallOf()).toStrictEqual(kept);

    // Something that isn't a report at all isn't kept, and doesn't replace the one there is.
    await change({ backend: ['ufw'] });
    expect(await firewallOf()).toStrictEqual(kept);

    await change({ ...sent, installed: true });
    expect(await firewallOf()).toStrictEqual({ ...kept, installed: true });

    await ingestInventory(machine, { ...(machine.inventory as Bag), scanned_at: now().getTimestamp() + 2, firewall: 'ufw' });
    expect((await machine.refresh()).inventory).not.toHaveProperty('firewall');
});

test('SSH, Docker’s ports, and a firewall that’s off are refused before anything is sent', async () => {
    let [workspace, , url] = await firewallMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/firewall`, { action: 'close', port: 22 }))
        .assertStatus(409)
        .assertJsonFragment({ error: 'Port 22 is SSH. Closing it could lock everyone out of db-1, so ServerOS won’t.' });
    expect((await actingAs(owner).postJson(`${url}/firewall`, { action: 'close', port: 8080 })).assertStatus(409).json('error')).toContain('127.0.0.1');

    [workspace, , url] = await firewallMachine({ backend: 'ufw', installed: true, active: false, rules: [], ports: [], unreadable: 0, notes: [] });
    expect((await actingAs(await ownerOf(workspace)).postJson(`${url}/firewall`, { action: 'close', port: 5432 })).assertStatus(409).json('error')).toContain('turned off');

    [workspace, , url] = await firewallMachine(false);
    expect((await actingAs(await ownerOf(workspace)).postJson(`${url}/firewall`, { action: 'open', port: 80 })).assertStatus(409).json('error')).toContain('serverosd update');

    expect(firewallJobsSent()).toStrictEqual([]);
});

test('only people who manage machines can change the firewall', async () => {
    const [workspace, , url] = await firewallMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).postJson(`${url}/firewall`, { action: 'open', port: 80 })).assertForbidden();
    (await actingAs(await ownerOf(workspace)).postJson(`${url}/firewall`, { action: 'open', port: 70000 })).assertUnprocessable();
    expect(firewallJobsSent()).toStrictEqual([]);
});

test('a database open to the internet needs attention, and one the firewall closes doesn’t', async () => {
    const [workspace, machine] = await firewallMachine();

    const issue = (await new WorkspaceHealth().issues(workspace)).find((i) => i.id === `machine-${machine.id}-exposed-5432`) as Bag;
    expect(issue.title).toBe('PostgreSQL on db-1 is open to the internet');
    expect(issue.href).toBe(`/machines/${machine.id}/ports`);
    expect(issue.ask).toContain('PostgreSQL (5432) on db-1 can be reached from the internet');
    expect((await new WorkspaceHealth().forMachine(machine)).map((i) => i.id)).toContain(`machine-${machine.id}-exposed-5432`);

    const scan = (await new SecurityScan().report(machine, null)).checks.find((c) => c.key === 'ports')!;
    expect(scan.state).toBe('issue');
    expect(scan.summary).toBe('4 open to the internet · 1 closed by the firewall · 1 local only');
    expect(scan.items.map((i) => i.text)).not.toContain('6379/tcp is open to the internet: Redis should usually only listen locally');
});

test('marking a machine issue as read hides it on the machine page too', async () => {
    const [workspace, machine] = await firewallMachine();
    const id = `machine-${machine.id}-exposed-5432`;
    expect((await new WorkspaceHealth().forMachine(machine)).map((i) => i.id)).toContain(id);

    (await actingAs(await ownerOf(workspace)).post(workspace.url() + '/issues/dismiss', { ids: [id] })).assertRedirect();

    expect((await new WorkspaceHealth().forMachine((await machine.fresh())!)).map((i) => i.id)).not.toContain(id);
    expect((await new WorkspaceHealth().issues((await workspace.fresh())!)).map((i) => i.id)).not.toContain(id);
});

pestTest(
    'only addresses nothing outside can reach count as internal: loopback, link-local, Tailscale and Docker’s own bridges',
    [
        ['0.0.0.0', true], ['::', true], ['[::]', true], ['203.0.113.10', true], ['2a01:4f8::1', true],
        ['172.31.5.10', true], ['10.0.0.5', true], ['192.168.1.2', true], ['fd00::1', true],
        ['::ffff:203.0.113.10', true], ['::ffff:127.0.0.1', false],
        ['127.0.0.1', false], ['::1', false], ['localhost', false], ['169.254.1.1', false], ['fe80::1%eth0', false], ['100.100.1.1', false],
        ['172.18.0.1', false], ['172.19.0.1', false],
    ] as [string, boolean][],
    (address: string, isPublic: boolean) => {
        expect(Firewall.isPublic(address, ['172.18.0.1', '172.19.0.1'])).toBe(isPublic);
    },
);

test('a database Docker publishes only on its bridge isn’t raised as open to the internet', async () => {
    const [workspace, machine] = await firewallMachine(false);
    const inventory = machine.inventory as Bag;
    inventory.listeners = [
        { proto: 'tcp', address: '127.0.0.1', port: 5432, pid: 1, exe: '/usr/bin/docker-proxy', user: 'root' },
        { proto: 'tcp', address: '172.18.0.1', port: 5432, pid: 2, exe: '/usr/bin/docker-proxy', user: 'root' },
        { proto: 'tcp', address: '172.18.0.1', port: 6379, pid: 3, exe: '/usr/bin/docker-proxy', user: 'root' },
    ];
    await machine.forceFill({ inventory, facts: { interfaces: [{ name: 'docker0', addresses: ['172.18.0.1/16'] }, { name: 'eth0', addresses: ['10.0.0.4/24'] }] } }).save();

    expect(Firewall.view(machine)!.ports).toStrictEqual([]);
    expect(Firewall.exposedDatabases(machine)).toStrictEqual([]);
    expect((await new WorkspaceHealth().issues(workspace)).map((i) => i.id).filter((id) => id.includes('exposed'))).toStrictEqual([]);
});

test('a database Docker publishes on another port is still recognised', async () => {
    const [, machine] = await firewallMachine(false);
    const inventory = machine.inventory as Bag;
    inventory.listeners = [
        {
            proto: 'tcp', address: '0.0.0.0', port: 6380, pid: 1, exe: '/usr/bin/docker-proxy', user: 'root',
            cmdline: '/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 6380 -container-ip 172.17.0.2 -container-port 6379 -use-listen-fd',
        },
    ];
    await machine.forceFill({ inventory }).save();

    expect(Firewall.exposedDatabases(machine)).toStrictEqual([{ port: 6380, proto: 'tcp', what: 'Redis', exposure: null }]);
});

test('the assistant can see the firewall and close a port once the person agrees', async () => {
    const [workspace] = await firewallMachine();
    const key = await mcpKey(workspace);

    const firewall = (await mcpCall(workspace, key, 'get_firewall', { machine: 'db-1' })).data as Bag;
    expect((firewall.firewall.ports as Bag[]).find((p) => p.port === 5432)!.exposure).toBe('open');

    const unconfirmed = (await mcpRequest(workspace, key, 'tools/call', { name: 'close_port', arguments: { machine: 'db-1', port: 5432 } })).json('result') as Bag;
    expect(unconfirmed.isError).toBe(true);
    expect(firewallJobsSent()).toStrictEqual([]);

    const ssh = (await mcpRequest(workspace, key, 'tools/call', { name: 'close_port', arguments: { machine: 'db-1', port: 22, confirm: 'db-1' } })).json('result') as Bag;
    expect(ssh.isError).toBe(true);
    expect(ssh.content[0].text).toContain('SSH');

    const closed = (await mcpCall(workspace, key, 'close_port', { machine: 'db-1', port: 5432, confirm: 'db-1' })).data as Bag;
    expect(closed.port).toBe('5432/tcp');
    expect(JSON.stringify(firewallJobsSent())).toBe(JSON.stringify([{ type: 'firewall_rule', action: 'close', rule: '5432/tcp' }]));
});

test('a change that fails its check asks the machine for a fresh scan', async () => {
    const [, machine] = await firewallMachine();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'firewall_rule', command: [], state: 'running', log: [] });

    await ingest(machine, { job_id: job.id, state: 'failed', error: { code: 'firewall', message: '8003/tcp is still blocked after the change' } });

    expect(firewallJobsSent().map((j) => j.type)).toStrictEqual(['discover']);
});
