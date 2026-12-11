/** tests/Feature/Integrations/NetbirdTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { NetbirdPeer } from '@/server/models/NetbirdPeer';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NetbirdDevices } from '@/server/support/Integrations/Netbird/NetbirdDevices';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, withoutDefer, type TestResponse } from '@tests/harness';
import { FakeNetbird } from '@tests/Support/FakeNetbird';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

let netbird: FakeNetbird;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    // Sleep::fake()
    app.instance('sleep', { usleep: () => undefined });
    withoutDefer();
    config({ 'serveros.edition': 'cloud' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
    netbird = FakeNetbird.install();
});

async function netbirdConnect(workspace: Workspace, token: string = FakeNetbird.TOKEN, url: string | null = null): Promise<TestResponse> {
    const credentials: Record<string, string> = { token };
    if (url !== null) {
        credentials.url = url;
    }

    return actingAs(await owner(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/netbird'), { credentials });
}

async function netbirdAccount(workspace: Workspace): Promise<Integration> {
    const credentials = { token: FakeNetbird.TOKEN, url: 'https://api.netbird.io' };

    return workspace.integrations().create({
        provider: 'netbird',
        label: 'NetBird',
        credentials,
        fingerprint: Integration.fingerprintOf('netbird', credentials),
        meta: { url: 'https://api.netbird.io', peers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function netbirdMachine(workspace: Workspace, name: string, attributes: Row = {}): Promise<Machine> {
    return MachineFactory.new()
        .for(workspace)
        .create({ name, ip_address: '198.51.100.4', ...attributes });
}

const devices = () => NetbirdDevices.make();
const peerWhere = async (column: string, value: unknown, field: keyof NetbirdPeer): Promise<unknown> => (await NetbirdPeer.query().where(column, value).first())?.[field] ?? null;

test('connecting with a token lists the account’s peers, and the token never leaves the server', async () => {
    const workspace = await WorkspaceFactory.new().create();
    netbird.device('web-1', '100.64.0.9');

    (await netbirdConnect(workspace)).assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.provider).toBe('netbird');
    expect(integration.label).toBe('NetBird');
    expect(integration.meta).toMatchObject({ url: 'https://api.netbird.io', peers: 1 });
    expect(integration.credential('token')).toBe(FakeNetbird.TOKEN);
    expect(integration.credential('url')).toBe('https://api.netbird.io');
    expect(netbird.called()).toEqual(['GET peers']);
    expect(netbird.calls[0].auth).toBe('Token ' + FakeNetbird.TOKEN);
    expect(JSON.stringify((await Activity.query().get()).map((a) => a.toArray()))).not.toContain(FakeNetbird.TOKEN);

    (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id)))
        .assertOk()
        .assertInertia((page) => page.where('integration.summary', '1 peer').where('provider.capabilities.0.key', 'netbird'));
    expect(JSON.stringify((await get(workspace.url('/integrations/' + integration.id))).inertiaPage())).not.toContain(FakeNetbird.TOKEN);
});

test('a token NetBird turns down is never saved', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await netbirdConnect(workspace, 'not-the-right-token-at-all')).assertSessionHasErrors({
        'credentials.token': 'NetBird turned the token down. Check it’s copied in full and hasn’t been deleted.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('a private management URL is refused unless MONITORS_ALLOW_PRIVATE is set', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await netbirdConnect(workspace, FakeNetbird.TOKEN, 'https://10.0.0.5')).assertSessionHasErrors('credentials.url');
    expect(await Integration.query().count()).toBe(0);
    Http.assertNothingSent();

    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': true });
    (await netbirdConnect(workspace, FakeNetbird.TOKEN, 'https://10.0.0.5')).assertSessionHasNoErrors();

    expect((await Integration.query().sole()).credential('url')).toBe('https://10.0.0.5');
    expect(netbird.calls[0].host).toBe('10.0.0.5');
});

test('a redirect from the management address is never followed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    netbird.failNext('GET', 'peers', 302, [], { Location: 'https://elsewhere.example/api/peers' });

    (await netbirdConnect(workspace, FakeNetbird.TOKEN, 'https://netbird.example.com')).assertSessionHasErrors('credentials.url');

    expect(await Integration.query().count()).toBe(0);
    expect(netbird.calls).toHaveLength(1);
});

test('account page lists peers and matches machines by peer address, connection IP and hostname', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);

    const byAddress = await netbirdMachine(workspace, 'web-1', { facts: { hostname: 'web-1', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });
    const byConnection = await netbirdMachine(workspace, 'db-1', { ip_address: '203.0.113.9', facts: { hostname: 'db-1', interfaces: [] } });
    const byHostname = await netbirdMachine(workspace, 'cache-1', { facts: { hostname: 'cache-1', interfaces: [] } });

    netbird.device('web-1', '100.64.0.11', { connection_ip: '198.51.100.98' });
    netbird.device('db-host', '100.64.0.12', { connection_ip: '203.0.113.9' });
    netbird.device('cache-1', '100.64.0.14', { connection_ip: '198.51.100.99' });

    const props = await devices().accountProps(account);
    const peers = Object.fromEntries((props.peers as Row[]).map((peer) => [peer.hostname as string, peer]));

    expect(Object.keys(peers)).toHaveLength(3);
    expect((peers['web-1'].machine as Row).id).toBe(byAddress.id);
    expect(peers['web-1'].linkedBy).toBe(NetbirdPeer.ADDRESS);
    expect((peers['db-host'].machine as Row).id).toBe(byConnection.id);
    expect(peers['db-host'].linkedBy).toBe(NetbirdPeer.CONNECTION);
    expect((peers['cache-1'].machine as Row).id).toBe(byHostname.id);
    expect(peers['cache-1'].linkedBy).toBe(NetbirdPeer.HOSTNAME);
    expect(props.error).toBeNull();
    expect((await account.fresh())!.meta!.peers).toBe(3);
});

test('ambiguous peer matches do not link the wrong machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);

    const dup = await netbirdMachine(workspace, 'dup', { ip_address: '198.51.100.5', facts: { hostname: 'dup', interfaces: [] } });
    netbird.device('dup', '100.64.0.30', { connection_ip: '198.51.100.99' });
    netbird.device('dup', '100.64.0.31', { connection_ip: '198.51.100.98' });

    const byAddress = await netbirdMachine(workspace, 'address-host', { facts: { hostname: 'address-host', interfaces: [{ name: 'eth0', addresses: ['100.64.0.21/32'] }] } });
    const byName = await netbirdMachine(workspace, 'name-host', { facts: { hostname: 'name-host', interfaces: [] } });
    netbird.device('name-host', '100.64.0.21', { connection_ip: '198.51.100.97' });

    await devices().sync(account);

    expect(await NetbirdPeer.query().whereNull('machine_id').count()).toBe(2);
    expect(await peerWhere('machine_id', byAddress.id, 'linked_by')).toBe(NetbirdPeer.ADDRESS);
    expect(await NetbirdPeer.query().where('machine_id', byName.id).exists()).toBe(false);
    expect(await NetbirdPeer.query().where('machine_id', dup.id).exists()).toBe(false);
});

test('a shared connection IP never takes the machine whose peer address is on it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const server = await netbirdMachine(workspace, 'server', { ip_address: '203.0.113.9', facts: { hostname: 'server', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });

    // The laptop shares the server's public IP and comes first in the list.
    netbird.device('laptop', '100.64.0.50', { connection_ip: '203.0.113.9' });
    netbird.device('server', '100.64.0.11', { connection_ip: '203.0.113.9' });

    await devices().sync(account);

    expect(await peerWhere('hostname', 'server', 'machine_id')).toBe(server.id);
    expect(await peerWhere('hostname', 'server', 'linked_by')).toBe(NetbirdPeer.ADDRESS);
    expect(await peerWhere('hostname', 'laptop', 'machine_id')).toBeNull();
});

test('a shared connection-IP link is corrected when the peer the machine belongs to appears', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const server = await netbirdMachine(workspace, 'server', { ip_address: '203.0.113.9', facts: { hostname: 'server', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });

    netbird.device('laptop', '100.64.0.50', { connection_ip: '203.0.113.9' });
    await devices().sync(account);
    expect(await peerWhere('hostname', 'laptop', 'machine_id')).toBe(server.id);
    expect(await peerWhere('hostname', 'laptop', 'linked_by')).toBe(NetbirdPeer.CONNECTION);

    netbird.device('server', '100.64.0.11', { connection_ip: '203.0.113.9' });
    await devices().sync(account);

    expect(await peerWhere('hostname', 'server', 'machine_id')).toBe(server.id);
    expect(await peerWhere('hostname', 'server', 'linked_by')).toBe(NetbirdPeer.ADDRESS);
    expect(await peerWhere('hostname', 'laptop', 'machine_id')).toBeNull();
    expect(await peerWhere('hostname', 'laptop', 'linked_by')).toBeNull();
});

test('a connection IP shared with an address-linked peer never links another machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const own = await netbirdMachine(workspace, 'own', { facts: { hostname: 'own', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });
    const other = await netbirdMachine(workspace, 'other', { ip_address: '203.0.113.9', facts: { hostname: 'other', interfaces: [] } });

    // The laptop is the machine whose address it carries; the desktop shares its NAT, so
    // that public IP says nothing about the other machine either.
    netbird.device('own', '100.64.0.11', { connection_ip: '203.0.113.9' });
    netbird.device('desktop', '100.64.0.12', { connection_ip: '203.0.113.9' });

    await devices().sync(account);

    expect(await peerWhere('hostname', 'own', 'machine_id')).toBe(own.id);
    expect(await peerWhere('hostname', 'own', 'linked_by')).toBe(NetbirdPeer.ADDRESS);
    expect(await peerWhere('hostname', 'desktop', 'machine_id')).toBeNull();
    expect(await peerWhere('hostname', 'desktop', 'linked_by')).toBeNull();
    expect(await NetbirdPeer.query().where('machine_id', other.id).exists()).toBe(false);
});

test('a refresh that finds the same links does not write them again', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const machine = await netbirdMachine(workspace, 'web-1', { facts: { hostname: 'web-1', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });
    netbird.device('web-1', '100.64.0.11');

    await devices().sync(account);

    let dirty: string[] = [];
    NetbirdPeer.updating((peer: NetbirdPeer) => {
        dirty = [...dirty, ...Object.keys(peer.getDirty())];
    });

    try {
        await devices().sync(account);
    } finally {
        NetbirdPeer.flushEventListeners();
    }

    expect((await NetbirdPeer.query().sole()).machine_id).toBe(machine.id);
    expect(dirty).not.toContain('machine_id');
    expect(dirty).not.toContain('linked_by');
});

test('a reply that is not a JSON peer list is an error and keeps the peers already synced', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const peer = netbird.device('web-1', '100.64.0.11');
    await devices().sync(account);

    // HTML, an empty JSON object, and an object keyed like a list: only a real JSON array
    // is a peer list.
    for (const body of ['<!doctype html><title>Sign in</title>', '{}', '{"0":{"id":"' + peer + '"}}']) {
        netbird.failNext('GET', 'peers', 200, body);
        const props = await devices().accountProps(account);

        expect(props.error).toBe('NetBird didn’t answer with a peer list. Check the management address is its API.');
        expect(props.peers).toHaveLength(1);
        expect(await NetbirdPeer.query().count()).toBe(1);
        expect((await account.fresh())!.meta!.peers).toBe(1);
    }

    netbird.peers = {};
    const props = await devices().accountProps(account);

    expect(props.error).toBeNull();
    expect(props.peers).toEqual([]);
    expect(await NetbirdPeer.query().count()).toBe(0);
    expect((await account.fresh())!.meta!.peers).toBe(0);
});

test('a peer list with an entry that has no usable id is refused whole', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    netbird.device('web-1', '100.64.0.11');
    await devices().sync(account);

    netbird.failNext('GET', 'peers', 200, [
        { id: 'p000001', hostname: 'web-1' },
        { hostname: 'no-id' },
        { id: '', hostname: 'blank-id' },
        { id: 7, hostname: 'number-id' },
    ]);
    const props = await devices().accountProps(account);

    expect(props.error).toBe('NetBird answered with a peer that has no usable id. Nothing was changed.');
    expect(props.peers).toHaveLength(1);
    expect((props.peers as Row[])[0].hostname).toBe('web-1');
    expect(await NetbirdPeer.query().count()).toBe(1);
});

test('a management server answering HTML is not connected', async () => {
    const workspace = await WorkspaceFactory.new().create();
    netbird.failNext('GET', 'peers', 200, '<!doctype html><title>Sign in</title>');

    (await netbirdConnect(workspace, FakeNetbird.TOKEN, 'https://netbird.example.com')).assertSessionHasErrors('credentials.url');

    expect(await Integration.query().count()).toBe(0);
});

test('a peer another refresh inserted meanwhile is updated instead of failing the refresh', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const peer = netbird.device('web-1', '100.64.0.11');

    let once = true;
    NetbirdPeer.creating(async () => {
        if (!once) {
            return;
        }
        once = false;
        // The other request's insert lands between this one's lookup and its insert.
        await db().insertInto('netbird_peers').values({ integration_id: account.id, peer_id: peer, name: 'other', hostname: 'other' }).execute();
    });

    try {
        await devices().sync(account);
    } finally {
        NetbirdPeer.flushEventListeners();
    }

    expect(await NetbirdPeer.query().count()).toBe(1);
    expect((await NetbirdPeer.query().sole()).name).toBe('web-1');
});

test('vanished peers are removed and a linked peer keeps its machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    const machine = await netbirdMachine(workspace, 'web-1', { facts: { hostname: 'web-1', interfaces: [{ name: 'eth0', addresses: ['100.64.0.11/32'] }] } });

    const kept = netbird.device('web-1', '100.64.0.11');
    const gone = netbird.device('old', '100.64.0.44');

    await devices().sync(account);
    expect(await NetbirdPeer.query().count()).toBe(2);

    delete netbird.peers[gone];
    const rows = await devices().sync(account);

    expect(rows).toHaveLength(1);
    expect(rows[0].peer_id).toBe(kept);
    expect(rows[0].machine_id).toBe(machine.id);
});

test('integration page defers the NetBird peer list', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await netbirdAccount(workspace);
    netbird.device('web-1', '100.64.0.9');

    const url = workspace.url('/integrations/' + account.id);
    const user = await owner(workspace);
    const response = (await actingAs(user).get(url)).assertOk();
    const props = (await deferredOnly(user, url, response)).netbird as Row;

    expect(props.peers).toHaveLength(1);
    expect((props.peers as Row[])[0].hostname).toBe('web-1');
    expect(JSON.stringify(props)).not.toContain(FakeNetbird.TOKEN);
});
