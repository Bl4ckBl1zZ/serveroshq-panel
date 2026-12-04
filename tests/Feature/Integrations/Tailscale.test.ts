/** tests/Feature/Integrations/TailscaleTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { AdvanceTailnetChange } from '@/server/jobs/AdvanceTailnetChange';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { TailscaleChange } from '@/server/models/TailscaleChange';
import { TailscaleDevice } from '@/server/models/TailscaleDevice';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { TailnetChanges } from '@/server/support/Integrations/Tailscale/TailnetChanges';
import { TailscaleInstall } from '@/server/support/Integrations/Tailscale/TailscaleInstall';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, postJson, travel, withoutDefer, matchArray } from '@tests/harness';
import { FakeTailscale } from '@tests/Support/FakeTailscale';
import { deferredOnly, finishJob, sentJobs } from './devnet.helpers';

type Row = Record<string, unknown>;

let tailscale: FakeTailscale;

beforeEach(() => {
    // Sleep::fake()
    app.instance('sleep', { usleep: () => undefined });
    Queue.fake([AdvanceTailnetChange]);
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    withoutDefer();
    tailscale = FakeTailscale.install();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
});

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function tsAccount(
    workspace: Workspace,
    credentials: Record<string, string> = { token: FakeTailscale.TOKEN, tailnet: '-', client_id: '' },
    settings: Record<string, unknown> = {},
): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'tailscale',
        label: 'tail1234.ts.net',
        credentials,
        fingerprint: Integration.fingerprintOf('tailscale', credentials),
        meta: { tailnet: credentials.tailnet ?? '-', dns: 'tail1234.ts.net', devices: 0, oauth: (credentials.client_id ?? '') !== '' },
        settings: Object.keys(settings).length === 0 ? null : settings,
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function tsMachine(workspace: Workspace, name = 'web-1', attributes: Row = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: '203.0.113.7' });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.50',
            facts: { hostname: name, interfaces: [{ name: 'eth0', addresses: ['203.0.113.7/32'] }] },
            ...attributes,
        })
        .save();

    return machine;
}

async function tsFinish(machine: Machine, jobId: string, state = 'succeeded', extra: Row = {}): Promise<void> {
    await finishJob(String(machine.uid), { job_id: jobId, state, log: [], result: [], ...extra });
}

async function tsAdvance(change: TailscaleChange): Promise<number | null> {
    return TailnetChanges.make().advance((await change.fresh())!);
}

async function tsMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

async function tsAccountProps(workspace: Workspace, integration: Integration): Promise<Row> {
    const me = await owner(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    const page = (await actingAs(me).get(url)).assertOk();

    return (await deferredOnly(me, url, page)).tailscale as Row;
}

async function activitiesJson(): Promise<string> {
    return JSON.stringify((await Activity.query().get()).map((a) => a.toArray()));
}

test('connecting with an access token lists the tailnet’s devices, and the token never leaves the server', async () => {
    const workspace = await WorkspaceFactory.new().create();
    tailscale.device('laptop', '100.64.0.9');

    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), { credentials: { token: FakeTailscale.TOKEN, tailnet: '-', client_id: '' } })).assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('tail1234.ts.net');
    expect(integration.meta).toMatchObject({ tailnet: '-', dns: 'tail1234.ts.net', devices: 1, oauth: false });
    expect(tailscale.called()).toEqual(['GET tailnet/-/devices']);
    expect(tailscale.calls[0].query).toEqual({ fields: 'all' });
    expect(await activitiesJson()).not.toContain(FakeTailscale.TOKEN);

    (await get(workspace.url('/integrations/' + integration.id)))
        .assertOk()
        .assertInertia((page) =>
            page.where('integration.summary', '1 device').where('provider.capabilities.0.key', 'tailnet').where('integration.facts.0', { label: 'Tailnet', value: 'The token’s own' }),
        );
    expect(JSON.stringify((await get(workspace.url('/integrations/' + integration.id))).inertiaPage())).not.toContain(FakeTailscale.TOKEN);
});

test('a refused token, an unknown tailnet and an OAuth secret without its client are turned down', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), { credentials: { token: 'not-the-right-token-at-all', tailnet: '-' } })).assertSessionHasErrors({
        'credentials.token': 'Tailscale turned the token down. Check it’s copied in full and hasn’t been deleted.',
    });
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), { credentials: { token: FakeTailscale.TOKEN, tailnet: 'other.example' } })).assertSessionHasErrors(
        'credentials.token',
    );
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), { credentials: { token: 'tskey-client-fake-for-tests-only', tailnet: '-' } })).assertSessionHasErrors({
        'credentials.client_id': 'That’s an OAuth client secret. Add the client’s ID too.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('an OAuth client is swapped for an access token once, then used for every call', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (
        await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), {
            credentials: { token: FakeTailscale.CLIENT_SECRET, tailnet: 'acme.example', client_id: FakeTailscale.CLIENT_ID },
        })
    ).assertRedirect();
    const integration = await Integration.query().sole();
    await tsAccountProps(workspace, integration);

    expect(integration.label).toBe('acme.example');
    expect(integration.meta!.oauth).toBe(true);
    expect(tailscale.called()).toEqual(['POST oauth/token', 'GET tailnet/acme.example/devices', 'GET tailnet/acme.example/devices']);
    expect(tailscale.calls[0].body).toMatchObject({ grant_type: 'client_credentials', client_id: FakeTailscale.CLIENT_ID });

    (
        await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/tailscale'), {
            credentials: { token: 'a-wrong-client-secret-value', tailnet: '-', client_id: FakeTailscale.CLIENT_ID },
        })
    ).assertSessionHasErrors({ 'credentials.token': 'Tailscale turned the OAuth client down. Check the client ID and secret are copied in full and the client hasn’t been deleted.' });
});

test('the account page lists devices and matches machines by tailnet address, public endpoint and hostname, only when it’s the only match', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const db = await tsMachine(workspace, 'db-1', { ip_address: '198.51.100.4', facts: { hostname: 'db-1', interfaces: [{ name: 'tailscale0', addresses: ['100.64.0.5/32'] }] } });
    const api = await tsMachine(workspace, 'api-1', { ip_address: '198.51.100.9', facts: { hostname: 'srv-9' } });
    const web = await tsMachine(workspace, 'web-1', { ip_address: '198.51.100.10' });
    await tsMachine(workspace, 'twin-a', { ip_address: '192.0.2.50', facts: { hostname: 'twin' } });
    await tsMachine(workspace, 'twin-b', { ip_address: '192.0.2.51', facts: { hostname: 'twin' } });
    tailscale.device('db-1-old-name', '100.64.0.5');
    tailscale.device('srv-9-renamed', '100.64.0.6', { clientConnectivity: { endpoints: ['198.51.100.9:41641', '[2001:db8::9]:41641'] } });
    tailscale.device('web-1', '100.64.0.7');
    tailscale.device('twin', '100.64.0.8');
    tailscale.device('friends-laptop', '100.64.0.10', { isExternal: true });

    const props = await tsAccountProps(workspace, integration);

    const byHost = Object.fromEntries((props.devices as Row[]).map((d) => [d.hostname as string, d]));
    expect((byHost['db-1-old-name'].machine as Row).id).toBe(db.id);
    expect(byHost['db-1-old-name'].linkedBy).toBe('address');
    expect((byHost['srv-9-renamed'].machine as Row).id).toBe(api.id);
    expect((byHost['web-1'].machine as Row).id).toBe(web.id);
    expect(byHost['web-1'].linkedBy).toBe('hostname');
    expect(byHost['web-1']).toMatchObject({ name: 'web-1.tail1234.ts.net', address: '100.64.0.7', online: true });
    expect(byHost.twin.machine).toBeNull();
    expect(byHost['friends-laptop'].machine).toBeNull();
    expect((props.machines as Row[]).map((m) => m.name)).toEqual(['twin-a', 'twin-b']);
    expect(props.tags).toEqual(['tag:serveros']);
    expect((await integration.fresh())!.meta!.devices).toBe(5);

    delete tailscale.devices[Object.keys(tailscale.devices)[0]];
    await tsAccountProps(workspace, integration);
    expect(await TailscaleDevice.query().where('machine_id', db.id).exists()).toBe(false);
});

test('duplicate Tailscale hostnames do not link an arbitrary device to one machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace, 'web-1');
    tailscale.device('web-1', '100.64.0.7');
    tailscale.device('web-1', '100.64.0.8');

    const props = await tsAccountProps(workspace, integration);

    expect((props.devices as Row[]).map((d) => d.machine).filter((m) => m !== null && m !== undefined)).toEqual([]);
    expect((props.machines as Row[]).map((m) => m.id)).toContain(machine.id);
});

test('add to tailnet makes a one-off key, deploys Tailscale with it, and links the device that turns up', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace, 'Web 1');

    const response = (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`), { integration: integration.id })).assertAccepted();
    expect(response.json('change')).toMatchObject({ kind: 'join', state: 'running', step: 'install', hostname: 'web-1' });

    const key = tailscale.lastKey()!;
    expect(key).toMatchObject({ reusable: false, preauthorized: true, ephemeral: false, tags: ['tag:serveros'], expirySeconds: 900, description: 'ServerOS Web 1' });

    const sent = sentJobs();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'deploy', service: 'tailscale', compose_file: 'compose.yaml', snapshot_before: false });
    expect(sent[0].env).toStrictEqual({ TS_HOSTNAME: 'web-1', TS_EXTRA_ARGS: '--advertise-tags=tag:serveros', TS_AUTHKEY: key.key });
    expect(sent[0].files['compose.yaml']).toContain('network_mode: host');
    expect(sent[0].files['compose.yaml']).toContain('/dev/net/tun');
    expect(sent[0].files['compose.yaml']).toContain('NET_ADMIN');
    expect(sent[0].files['compose.yaml']).toContain('TS_AUTH_ONCE: "true"');

    const job = await DaemonJob.query().where('kind', 'deploy').sole();
    const change = await TailscaleChange.query().sole();
    expect(JSON.stringify(job.command)).not.toContain(key.key);
    expect(JSON.stringify(change.toArray())).not.toContain(key.key);
    expect(await activitiesJson()).not.toContain(key.key);
    expect((await Activity.query().where('action', 'machine.tailnet_join').sole()).meta).toEqual({ tailnet: 'tail1234.ts.net' });
    expect(JSON.stringify(response.json())).not.toContain(key.key);
    Queue.assertPushed(AdvanceTailnetChange);

    expect(await tsAdvance(change)).toBe(5);

    await tsFinish(machine, job.id, 'succeeded');
    expect(await tsAdvance(change)).toBe(5);
    expect((await change.fresh())!.step).toBe('connect');

    tailscale.joinWith(key.key, 'web-1', '100.101.102.103');
    expect(await tsAdvance(change)).toBeNull();

    const device = await TailscaleDevice.query().where('machine_id', machine.id).sole();
    const done = (await change.fresh())!;
    expect(done.state).toBe('done');
    expect(done.result).toEqual({ name: 'web-1.tail1234.ts.net', address: '100.101.102.103' });
    expect(device.linked_by).toBe('joined');
    expect(device.tags).toEqual(['tag:serveros']);
    expect(tailscale.keys[key.id].deleted).toBe(true);

    const tailnet = ((await get(workspace.url(`/machines/${machine.id}/settings`))).assertOk().inertiaProps() as Row).tailnet as Row;
    expect(tailnet.device).toMatchObject({ name: 'web-1.tail1234.ts.net', address: '100.101.102.103', online: true });
    expect((tailnet.device as Row).integration).toStrictEqual({ id: integration.id, label: 'tail1234.ts.net' });
    (await get(workspace.url(`/machines/${machine.id}`))).assertOk().assertInertia((page) => page.where('tailnet.device.address', '100.101.102.103'));

    (await postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertStatus(409).assertJson({ error: 'Web 1 is already on this tailnet, as web-1.tail1234.ts.net.' });
});

test('a device that never turns up fails the change and revokes its key', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await tsAccount(workspace);
    const machine = await tsMachine(workspace);
    (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertAccepted();
    const change = await TailscaleChange.query().sole();
    await tsFinish(machine, String(change.job_id));
    await tsAdvance(change);

    travel(6).minutes();
    expect(await tsAdvance(change)).toBeNull();
    const failed = (await change.fresh())!;
    expect(failed.state).toBe('failed');
    expect(failed.error).toContain('it didn’t turn up on the tailnet');
    expect((await TailnetChanges.props(failed)).canRunCommands).toBe(true);
    expect(tailscale.lastKey()!.deleted).toBe(true);
});

test('when the daemon refuses in read-only mode the change says so, offers the commands and revokes the key', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await tsAccount(workspace);
    const machine = await tsMachine(workspace);
    (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertAccepted();
    const change = await TailscaleChange.query().sole();

    await tsFinish(machine, String(change.job_id), 'refused', { error: { phase: 'policy', message: 'machine is in read-only mode' } });
    await tsAdvance(change);

    const failed = (await change.fresh())!;
    expect(failed.state).toBe('failed');
    expect(failed.error).toBe('The daemon on web-1 is in read-only mode, so it can’t change the machine.');
    expect((await TailnetChanges.props(failed)).canRunCommands).toBe(true);
    expect(tailscale.lastKey()!.deleted).toBe(true);
});

test('when the panel can’t send work, nothing is made and the commands are offered instead, with a key shown once', async () => {
    config({ 'daemon.commands_enabled': false });
    const workspace = await WorkspaceFactory.new().create();
    await tsAccount(workspace, undefined, { tags: ['tag:serveros', 'tag:web'] });
    const machine = await tsMachine(workspace);

    (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`)))
        .assertStatus(409)
        .assertJson({ manual: true, error: 'Sending work to machines isn’t turned on for this panel.' });
    expect(tailscale.keys).toEqual({});
    expect(await TailscaleChange.query().count()).toBe(0);
    expect(await Activity.query().count()).toBe(0);

    const response = (await postJson(workspace.url(`/machines/${machine.id}/tailnet/commands`))).assertCreated();
    const key = tailscale.lastKey()!;
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.json('commands')).toEqual([
        'curl -fsSL https://tailscale.com/install.sh | sh',
        'sudo tailscale up --auth-key=' + key.key + ' --hostname=web-1 --advertise-tags=tag:serveros,tag:web',
    ]);
    expect(response.json('change')).toMatchObject({ manual: true, step: 'connect' });
    expect(Object.fromEntries((response.json('change.steps') as Row[]).map((s) => [s.key, s.state]))).toEqual({ connect: 'current' });
    expect(JSON.stringify((await TailscaleChange.query().sole()).toArray())).not.toContain(key.key);
    expect(await activitiesJson()).not.toContain(key.key);
    expect((await Activity.query().sole()).action).toBe('machine.tailnet_key');
    expect(sentJobs()).toEqual([]);

    const change = await TailscaleChange.query().sole();
    expect(await tsAdvance(change)).toBe(10);
    tailscale.joinWith(key.key, 'web-1');
    await tsAdvance(change);
    expect((await change.fresh())!.state).toBe('done');
    expect(await TailscaleDevice.query().where('machine_id', machine.id).value('linked_by')).toBe('joined');
});

test('Tailscale already on the machine isn’t installed twice, and its commands skip the install', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await tsAccount(workspace);
    const machine = await tsMachine(workspace, undefined, { inventory: { services: [{ key: 'systemd:tailscaled.service', name: 'tailscaled', kind: 'other' }] } });

    (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertStatus(409).assertJson({ manual: true });
    expect(tailscale.keys).toEqual({});

    const commands = (await postJson(workspace.url(`/machines/${machine.id}/tailnet/commands`))).assertCreated().json('commands') as string[];
    expect(commands).toHaveLength(1);
    expect(commands[0].startsWith('sudo tailscale up --auth-key=')).toBe(true);
});

test('a tag the tailnet doesn’t allow comes back in words, and nothing is sent to the machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace);

    (await actingAs(await owner(workspace)).putJson(workspace.url(`/integrations/${integration.id}/tailnet`), { tags: ['tag:prod'] })).assertOk().assertJson({ tags: ['tag:prod'] });
    expect(await ActivityLine.describe(await Activity.query().where('action', 'integration.tailscale_tags').sole(), false)).toMatchObject({
        verb: 'changed the tags for new machines on',
        after: 'to tag:prod',
    });
    (await actingAs(await owner(workspace)).putJson(workspace.url(`/integrations/${integration.id}/tailnet`), { tags: ['prod'] })).assertStatus(422).assertJsonValidationErrors('tags.0');

    (await actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertStatus(409).assertJson({
        error: 'Tailscale won’t make a key with those tags. Add each tag to tagOwners in your tailnet’s access controls, or change the tags ServerOS uses.',
    });
    expect(sentJobs()).toEqual([]);
});

test('remove from tailnet logs out, removes the container and deletes the device', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace, undefined, {
        inventory: { services: [{ key: 'docker:aaaabbbbcccc', name: 'serveros-tailscale', kind: 'container', details: { compose_project: 'serveros-tailscale' } }] },
    });
    const nodeId = tailscale.device('web-1', '100.64.0.7');
    await tsAccountProps(workspace, integration);

    (await actingAs(await owner(workspace)).deleteJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertAccepted().assertJson({ commands: null });
    expect(sentJobs()).toStrictEqual([{ type: 'service_exec', service: 'docker:aaaabbbbcccc', command: 'tailscale logout', timeout_secs: 60 }]);
    const change = await TailscaleChange.query().sole();

    await tsFinish(machine, String(change.job_id), 'succeeded', { result: { exit_code: 0 } });
    expect(await tsAdvance(change)).toBe(5);
    expect(sentJobs()[1]).toStrictEqual({ type: 'service_remove', service: 'docker:aaaabbbbcccc', delete_data: true });

    await tsFinish(machine, String((await change.fresh())!.job_id));
    expect(await tsAdvance(change)).toBeNull();
    expect((await change.fresh())!.state).toBe('done');
    expect(tailscale.devices).not.toHaveProperty(nodeId);
    expect(tailscale.writes()).toEqual(['DELETE device/' + nodeId]);
    expect(await TailscaleDevice.query().count()).toBe(0);
    expect(await ActivityLine.describe(await Activity.query().where('action', 'machine.tailnet_leave').sole(), false)).toMatchObject({ verb: 'took', after: 'off the tail1234.ts.net tailnet' });
});

test('remove from tailnet on an offline machine deletes the device now and gives the commands to clean up', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace, undefined, { last_seen_at: now().subHour() });
    const nodeId = tailscale.device('web-1', '100.64.0.7');
    await tsAccountProps(workspace, integration);

    (await actingAs(await owner(workspace)).deleteJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertAccepted().assertJson({ commands: ['sudo tailscale logout'] });

    expect(sentJobs()).toEqual([]);
    expect(tailscale.devices).not.toHaveProperty(nodeId);
    expect((await TailscaleChange.query().sole()).state).toBe('done');
    expect((await Activity.query().where('action', 'machine.tailnet_leave').sole()).meta).toEqual({ tailnet: 'tail1234.ts.net', manual: true });
});

test('the account page adds several machines at once and says which couldn’t', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const web = await tsMachine(workspace, 'web-1');
    const off = await tsMachine(workspace, 'db-1', { last_seen_at: now().subHour() });
    const elsewhere = await tsMachine(await WorkspaceFactory.new().create(), 'theirs');

    (await actingAs(await owner(workspace)).postJson(workspace.url(`/integrations/${integration.id}/tailnet/machines`), { machines: [web.id, elsewhere.id] }))
        .assertStatus(422)
        .assertJsonValidationErrors('machines.1');

    const results = (await postJson(workspace.url(`/integrations/${integration.id}/tailnet/machines`), { machines: [web.id, off.id] })).assertAccepted().assertJson({ started: 1 }).json('results') as Row[];
    const byName = Object.fromEntries(results.map((r) => [r.name as string, r]));
    expect(byName['web-1'].ok).toBe(true);
    expect(byName['db-1']).toMatchObject({ ok: false, manual: true });
    expect(byName['db-1'].error).toContain('db-1 is offline');
    expect(sentJobs()).toHaveLength(1);

    const props = await tsAccountProps(workspace, integration);
    expect((props.machines as Row[]).map((m) => m.name)).toEqual(['db-1']);
    expect((props.machines as Row[])[0].blocked).toContain('db-1 is offline');
    matchArray((props.changes as Row[])[0], { kind: 'join', state: 'running', machine: { id: web.id, name: 'web-1' } });
});

test('only people who manage machines can do any of it, and only in their own workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    const machine = await tsMachine(workspace);
    const viewer = await tsMember(workspace, 'viewer');

    (await actingAs(viewer).postJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertForbidden();
    (await postJson(workspace.url(`/machines/${machine.id}/tailnet/commands`))).assertForbidden();
    (await actingAs(viewer).deleteJson(workspace.url(`/machines/${machine.id}/tailnet`))).assertForbidden();
    (await actingAs(viewer).putJson(workspace.url(`/integrations/${integration.id}/tailnet`), { tags: [] })).assertForbidden();
    expect(((await actingAs(viewer).get(workspace.url(`/machines/${machine.id}`))).inertiaProps() as Row).tailnet ?? null).toBeNull();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await owner(other)).postJson(other.url(`/machines/${machine.id}/tailnet`))).assertNotFound();
    (await postJson(other.url(`/integrations/${integration.id}/tailnet/machines`), { machines: [machine.id] })).assertNotFound();
    expect(tailscale.calls).toEqual([]);
});

test('disconnecting says which machines stay on the tailnet and changes nothing at Tailscale', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await tsAccount(workspace);
    await tsMachine(workspace);
    tailscale.device('web-1', '100.64.0.7');
    await tsAccountProps(workspace, integration);

    (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page
            .where('dependents', ['1 machine stays on the tailnet, but ServerOS stops showing its address and can’t take it off.'])
            .where('usage.0', 'web-1 is on this tailnet. Its page shows its tailnet name and address.'),
    );

    (await actingAs(await owner(workspace)).delete(workspace.url('/integrations/' + integration.id), { confirm: 'tail1234.ts.net' })).assertRedirect();
    expect(await Integration.query().count()).toBe(0);
    expect(await TailscaleDevice.query().count()).toBe(0);
    expect(tailscale.writes()).toEqual([]);
});

test('the install has the hostname as a DNS label and the commands to clean up match how it was installed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    expect(TailscaleInstall.hostname(await tsMachine(workspace, 'Ünïcode Box_02!'))).toBe('unicode-box-02');
    expect(TailscaleInstall.hostname(await tsMachine(workspace, '!!!')).startsWith('machine-')).toBe(true);
    expect(TailscaleInstall.leaveCommands(await tsMachine(workspace, 'x', { inventory: { services: [{ key: 'docker:abc', name: 'serveros-tailscale' }] } }))).toEqual([
        'sudo docker exec serveros-tailscale tailscale logout',
        'sudo docker rm -f serveros-tailscale',
        'sudo docker volume rm serveros-tailscale_state',
    ]);
});
