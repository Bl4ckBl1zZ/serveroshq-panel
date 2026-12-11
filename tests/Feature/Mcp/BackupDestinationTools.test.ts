/** tests/Feature/Mcp/BackupDestinationToolsTest.php */
/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type FakeValue } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, getJson, matchArray, mcpCall, mcpKey, withHeader, type TestResponse } from '@tests/harness';

type Row = Record<string, any>;

const DEST_ACCESS = 'AKIAEXAMPLE0007XYZ';
const DEST_SECRET = 'not-a-real-secret-0123456789';

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\BackupTools'] });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.owner()) as User;

/** A panel whose gateway queues work, and whose storage answers with `storage` (a 200 by default). No request leaves the test. */
async function destToolSetup(storage: FakeValue | null = null): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        '*': storage ?? Http.response('', 200),
    });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return [host.includes('internal') ? '10.0.0.5' : '52.95.150.10'];
            }
        })(),
    );

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });

    return [workspace, await destToolMachine(workspace, 'game-box'), await mcpKey(workspace)];
}

async function destToolMachine(workspace: Workspace, name: string, online = true): Promise<Machine> {
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({ name, ip_address: '203.0.113.' + crypto.randomInt(2, 251) });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: online ? now() : now().subHour(), inventory: { services: [] } }).save();

    return machine;
}

async function destToolBucket(workspace: Workspace, name = 'R2'): Promise<BackupDestination> {
    const destination = new BackupDestination({
        name,
        type: 's3',
        settings: {
            endpoint: 'acc.r2.cloudflarestorage.com',
            region: 'auto',
            bucket: 'worlds',
            access_key: DEST_ACCESS,
            secret_key: DEST_SECRET,
            path_style: true,
            prefix: 'serveros',
        },
    });
    destination.workspace_id = workspace.id;
    await destination.save();

    return destination;
}

async function destToolReceiver(workspace: Workspace, machine: Machine, status = 'ready'): Promise<BackupDestination> {
    const destination = new BackupDestination({ name: 'Vault', type: 'machine', machine_id: machine.id });
    destination.workspace_id = workspace.id;
    await destination.forceFill({ public_key: 'ssh-ed25519 AAAAvault', status }).save();

    return destination;
}

function destToolS3Fields(overrides: Row = {}): Row {
    return {
        type: 's3',
        name: 'Worlds',
        endpoint: 'https://s3.eu-west-2.amazonaws.com/',
        region: 'eu-west-2',
        bucket: 'my-worlds',
        access_key: DEST_ACCESS,
        secret_key: DEST_SECRET,
        prefix: '/serveros/',
        ...overrides,
    };
}

async function destToolViewer(workspace: Workspace, audience: string = McpToken.WORKSPACE): Promise<string> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    return (await McpToken.issueKey(workspace, viewer, 'Viewer key', [...Scopes.ALL], audience))[1];
}

const destToolPuts = (): number => Http.recorded().filter(([request]) => request.method() === 'PUT').length;

function destApi(method: string, path: string, key: string, body: Row = {}): Promise<TestResponse> {
    return withHeader('Authorization', `Bearer ${key}`).json(method, `/api/v1/${path}`, body);
}

function expectNoSecrets(text: string): void {
    expect(text).not.toContain(DEST_SECRET);
    expect(text).not.toContain(DEST_ACCESS);
}

const allJson = async (): Promise<string> => JSON.stringify((await McpToolCall.query().get()).map((call) => call.toArray()));

test('add_backup_destination adds a bucket once a test upload works, and never shows or logs its keys', async () => {
    const [workspace, , key] = await destToolSetup();

    const result = await mcpCall(workspace, key, 'add_backup_destination', destToolS3Fields({ type: null }));
    const data = result.data as Row;

    expect(result.error).toBe(false);
    matchArray(data.destination, { name: 'Worlds', type: 's3', where: 's3://my-worlds/serveros', status: 'ready', accessKey: '…7XYZ', machines: [] });
    expect(data.note).toContain('A test upload went through');
    expectNoSecrets(result.text);

    const destination = await BackupDestination.query().sole();
    expect(destination.workspace_id).toBe(workspace.id);
    matchArray(destination.settings, { endpoint: 's3.eu-west-2.amazonaws.com', prefix: 'serveros', secret_key: DEST_SECRET, path_style: false });
    expect(destination.getRawOriginal('settings')).not.toContain(DEST_SECRET);
    Http.assertSent(
        (r) =>
            r.method() === 'PUT' &&
            r.url() === 'https://my-worlds.s3.eu-west-2.amazonaws.com/serveros/.serveros-check' &&
            r.header('Authorization')[0].startsWith('AWS4-HMAC-SHA256 Credential=' + DEST_ACCESS + '/'),
    );

    const activity = await Activity.query().where('action', 'backup_destination.add').sole();
    expect(activity.subject).toBe('Worlds');
    matchArray(activity.meta, { type: 's3', via: 'mcp' });

    const call = await McpToolCall.query().where('tool', 'add_backup_destination').sole();
    matchArray(call.arguments, { access_key: '[hidden]', secret_key: '[hidden]', bucket: 'my-worlds' });
    expectNoSecrets((await allJson()) + JSON.stringify((await Activity.query().get()).map((a) => a.toArray())));
});

test('add_backup_destination checks a bucket’s fields as the Backups page does', async () => {
    const [workspace, , key] = await destToolSetup();
    const add = async (overrides: Row) => (await mcpCall(workspace, key, 'add_backup_destination', destToolS3Fields(overrides))).text;

    let text = await add({ secret_key: null });
    expect(text).toContain('Invalid arguments');
    expect(text).toContain('secret key');
    expect(await add({ endpoint: 'not a host' })).toContain("Use the storage endpoint's host");
    text = await add({ bucket: 'No_Caps' });
    expect(text).toContain('Invalid arguments');
    expect(text).toContain('bucket');
    text = await add({ prefix: 'a b' });
    expect(text).toContain('Invalid arguments');
    expect(text).toContain('prefix');
    text = await add({ name: 'x'.repeat(61) });
    expect(text).toContain('Invalid arguments');
    expect(text).toContain('name');
    text = await add({ type: 'ftp' });
    expect(text).toContain('Invalid arguments');
    expect(text).toContain('type');
    text = await add({ endpoint: 'minio.internal.example:9000' });
    expect(text).toContain("Couldn't reach minio.internal.example:9000, or it points into a private network.");
    expect(text).not.toContain('Invalid arguments');

    expect(await BackupDestination.query().count()).toBe(0);
    expect(destToolPuts()).toBe(0);
    expect(await Activity.query().where('action', 'backup_destination.add').count()).toBe(0);
});

test('a bucket that turns the keys down is not added, and the answer says why', async () => {
    const [workspace, , key] = await destToolSetup(Http.response('<Error><Code>SignatureDoesNotMatch</Code></Error>', 403));

    const result = await mcpCall(workspace, key, 'add_backup_destination', destToolS3Fields());

    expect(result.error).toBe(true);
    expect(result.text).toContain('Those keys were turned down. Check the access key and secret.');
    expect(result.text).not.toContain('Invalid arguments');
    expect(await BackupDestination.query().count()).toBe(0);
    expectNoSecrets(result.text);
});

test('add_backup_destination sets another machine up to take backups, if it’s online', async () => {
    const [workspace, , key] = await destToolSetup();
    const vault = await destToolMachine(workspace, 'vault');
    await destToolMachine(workspace, 'asleep', false);
    const theirs = await destToolMachine(await WorkspaceFactory.new().create(), 'theirs');

    expect((await mcpCall(workspace, key, 'add_backup_destination', { type: 'machine', name: 'Vault' })).text).toContain('Say which machine');
    expect((await mcpCall(workspace, key, 'add_backup_destination', { name: 'Asleep', machine: 'asleep' })).text).toContain('asleep is offline');
    expect((await mcpCall(workspace, key, 'add_backup_destination', { name: 'Theirs', machine: String(theirs.id) })).text).toContain('No machine');
    expect(await BackupDestination.query().count()).toBe(0);

    const result = await mcpCall(workspace, key, 'add_backup_destination', { name: ' Vault ', machine: 'vault' });

    expect(result.error).toBe(false);
    matchArray((result.data as Row).destination, {
        name: 'Vault',
        type: 'machine',
        status: 'setting_up',
        accessKey: null,
        receivingMachine: { id: vault.id, name: 'vault' },
    });
    const destination = await BackupDestination.query().sole();
    const job = await DaemonJob.query().where('kind', 'backup_receiver').sole();
    expect(job.machine_id).toBe(vault.id);
    expect((job.command as Row).job.public_key).toBe(destination.public_key);
    expect(result.text).not.toContain('PRIVATE KEY');
    expect(result.text).not.toContain(String(destination.public_key));
    matchArray((await Activity.query().where('action', 'backup_destination.add').sole()).meta, { type: 'machine', via: 'mcp' });
});

test('check_backup_destination tries a test upload with the saved keys, and changes nothing', async () => {
    const [workspace, , key] = await destToolSetup();
    const r2 = await destToolBucket(workspace);
    const before = (await r2.fresh())!.updated_at!;

    const result = await mcpCall(workspace, key, 'check_backup_destination', { destination: 'r2' });
    const data = result.data as Row;

    expect(result.error).toBe(false);
    matchArray(data, { ok: true, problem: null, note: 'R2 took a test upload.' });
    matchArray(data.destination, { id: r2.id, accessKey: '…7XYZ', status: 'ready' });
    expectNoSecrets(result.text);
    Http.assertSent(
        (r) =>
            r.method() === 'PUT' &&
            r.url() === 'https://acc.r2.cloudflarestorage.com/worlds/serveros/.serveros-check' &&
            r.header('Authorization')[0].startsWith('AWS4-HMAC-SHA256 Credential=' + DEST_ACCESS + '/'),
    );
    expect((await r2.fresh())!.updated_at!.equalTo(before)).toBe(true);
    expect(await Activity.query().count()).toBe(0);
});

test('check_backup_destination says why a bucket turns the upload down', async () => {
    const [workspace, , key] = await destToolSetup(Http.response('<Error><Code>NoSuchBucket</Code></Error>', 404));
    const r2 = await destToolBucket(workspace);

    const result = await mcpCall(workspace, key, 'check_backup_destination', { destination: String(r2.id) });
    const data = result.data as Row;

    expect(result.error).toBe(false);
    matchArray(data, { ok: false, problem: "There's no bucket called worlds there." });
    expect(data.note).toContain('Backups can’t go to R2 right now');
    expect((await r2.fresh())!.status).toBe('ready');
});

test('check_backup_destination never names the endpoint, as the list doesn’t', async () => {
    const [workspace, , key] = await destToolSetup();
    const r2 = await destToolBucket(workspace);
    await r2.forceFill({ settings: { ...r2.settings!, endpoint: 'minio.internal.example:9000' } }).save();

    const result = await mcpCall(workspace, key, 'check_backup_destination', { destination: 'R2' });

    matchArray(result.data, { ok: false, problem: "Couldn't reach the storage endpoint, or it points into a private network." });
    expect(result.text).not.toContain('minio.internal');
    const [, apiKey] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    expect((await destApi('POST', `backups/destinations/${r2.id}/check`, apiKey)).json('data.problem')).toBe("Couldn't reach the storage endpoint, or it points into a private network.");
});

test('check_backup_destination looks at a machine’s set up and whether it’s online', async () => {
    const [workspace, , key] = await destToolSetup();
    const vault = await destToolMachine(workspace, 'vault');
    const receiver = await destToolReceiver(workspace, vault, 'setting_up');
    const check = async () => (await mcpCall(workspace, key, 'check_backup_destination', { destination: 'Vault' })).data as Row;

    matchArray(await check(), { ok: false, problem: 'vault is still being set up to take backups.' });

    await receiver.forceFill({ status: 'failed', status_message: 'Port 22 is closed.' }).save();
    matchArray(await check(), { ok: false, problem: 'Port 22 is closed.' });

    await receiver.forceFill({ status: 'ready', status_message: null }).save();
    matchArray(await check(), { ok: true, problem: null, note: 'Vault is set up and online.' });

    await vault.forceFill({ last_seen_at: now().subHour() }).save();
    expect((await check()).problem).toContain('vault is offline');
    expect(destToolPuts()).toBe(0);
});

test('checks and adds share one limit per person with the Backups page: 20 a minute in all', async () => {
    const [workspace, , key] = await destToolSetup();
    const owner = await ownerOf(workspace);
    const r2 = await destToolBucket(workspace);
    for (let i = 1; i <= 18; i++) {
        await RateLimiter.hit(`backup-destinations:${workspace.id}:${owner.id}`, 60);
    }

    (await actingAs(owner).put(workspace.url() + `/backup-destinations/${r2.id}`, { ...destToolS3Fields({ name: 'R2' }), secret_key: '' })).assertSessionHasNoErrors();
    expect(((await mcpCall(workspace, key, 'check_backup_destination', { destination: 'R2' })).data as Row).ok).toBe(true);
    expect(destToolPuts()).toBe(2);
    expect((await mcpCall(workspace, key, 'check_backup_destination', { destination: 'R2' })).text).toContain('That’s a lot of checks in a minute.');
    expect((await mcpCall(workspace, key, 'add_backup_destination', destToolS3Fields())).text).toContain('That’s a lot of destinations added in a minute.');
    (await actingAs(owner).post(workspace.url() + '/backup-destinations', destToolS3Fields())).assertStatus(429);

    expect(destToolPuts()).toBe(2);
    expect(await BackupDestination.query().count()).toBe(1);
});

test('remove_backup_destination needs the name typed back, and turns off the schedules that used it', async () => {
    const [workspace, machine, key] = await destToolSetup();
    const r2 = await destToolBucket(workspace);
    await machine.forceFill({ backup_destination_id: r2.id, backup_schedule: 'daily' }).save();

    expect((await mcpCall(workspace, key, 'remove_backup_destination', { destination: 'R2' })).text).toContain('This can’t be undone');
    expect((await mcpCall(workspace, key, 'remove_backup_destination', { destination: 'R2', confirm: 'r2' })).text).toContain('confirm doesn’t match');
    expect(await BackupDestination.query().count()).toBe(1);

    const result = await mcpCall(workspace, key, 'remove_backup_destination', { destination: 'R2', confirm: 'R2' });
    const data = result.data as Row;

    expect(result.error).toBe(false);
    expect(data.removed).toEqual({ id: r2.id, name: 'R2', type: 's3', where: 's3://worlds/serveros' });
    expect(data.machinesStopped).toEqual(['game-box']);
    expect(await BackupDestination.query().count()).toBe(0);
    const fresh = (await machine.fresh())!;
    expect({ backup_destination_id: fresh.backup_destination_id, backup_schedule: fresh.backup_schedule }).toEqual({ backup_destination_id: null, backup_schedule: 'off' });
    matchArray((await Activity.query().where('action', 'backup_destination.remove').sole()).meta, { via: 'mcp' });
    expectNoSecrets(result.text);
});

test('removing a machine destination stops its key working there', async () => {
    const [workspace, , key] = await destToolSetup();
    const vault = await destToolMachine(workspace, 'vault');
    await destToolReceiver(workspace, vault);

    await mcpCall(workspace, key, 'remove_backup_destination', { destination: 'Vault', confirm: 'Vault' });

    const job = await DaemonJob.query().where('kind', 'backup_receiver').sole();
    expect(await BackupDestination.query().count()).toBe(0);
    expect(job.machine_id).toBe(vault.id);
    matchArray((job.command as Row).job, { public_key: '', public_keys: [] });
});

test('destination tools need a role that manages machines, a connection that may change things, and stay in the workspace', async () => {
    const [workspace, , key] = await destToolSetup();
    const r2 = await destToolBucket(workspace);
    const theirs = await destToolBucket(await WorkspaceFactory.new().create(), 'Theirs');
    const viewer = await destToolViewer(workspace);
    const readOnly = await mcpKey(workspace, null, [Scopes.READ]);

    for (const refused of [viewer, readOnly]) {
        expect((await mcpCall(workspace, refused, 'add_backup_destination', destToolS3Fields())).text).toMatch(/doesn’t allow that|read-only/);
        expect((await mcpCall(workspace, refused, 'check_backup_destination', { destination: 'R2' })).text).toMatch(/doesn’t allow that|read-only/);
        expect((await mcpCall(workspace, refused, 'remove_backup_destination', { destination: 'R2', confirm: 'R2' })).text).toMatch(/doesn’t allow that|read-only/);
    }
    expect((await mcpCall(workspace, viewer, 'check_backup_destination', { destination: 'R2' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, readOnly, 'check_backup_destination', { destination: 'R2' })).text).toContain('read-only');
    expect((await mcpCall(workspace, key, 'check_backup_destination', { destination: String(theirs.id) })).text).toContain('No backup destination');
    expect((await mcpCall(workspace, key, 'remove_backup_destination', { destination: String(theirs.id), confirm: 'Theirs' })).text).toContain('No backup destination');

    expect(((await BackupDestination.query().pluck('name')) as string[]).sort()).toEqual(['R2', 'Theirs']);
    expect(await r2.fresh()).not.toBeNull();
    expect(destToolPuts()).toBe(0);
});

test('the API adds, lists, checks and removes destinations, and never echoes or logs the secret', async () => {
    const [workspace] = await destToolSetup();
    const [, key] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);

    const added = (await destApi('POST', 'backups/destinations', key, destToolS3Fields({ path_style: 'false' }))).assertOk();
    const id = added.json('data.destination.id');
    matchArray(added.json('data.destination'), { name: 'Worlds', type: 's3', accessKey: '…7XYZ' });
    expectNoSecrets(added.content);

    const listed = (await destApi('GET', 'backups/destinations', key)).assertOk().assertJsonPath('data.destinations.0.id', id);
    expectNoSecrets(listed.content);

    (await destApi('POST', `backups/destinations/${id}/check`, key)).assertOk().assertJsonPath('data.ok', true);

    (await destApi('POST', 'backups/destinations', key, destToolS3Fields({ bucket: 'X' }))).assertStatus(422).assertJsonPath('error.type', 'invalid_arguments');
    (await destApi('POST', 'backups/destinations', key, destToolS3Fields({ endpoint: 'minio.internal.example' }))).assertStatus(422).assertJsonPath('error.type', 'unprocessable');
    (await destApi('DELETE', `backups/destinations/${id}`, key)).assertStatus(422).assertJsonPath('error.type', 'unprocessable');
    // A name or id that isn't there is a 422 with the names there are, as for machines.
    const missing = (await destApi('DELETE', 'backups/destinations/999999', key, { confirm: 'Worlds' })).assertStatus(422).assertJsonPath('error.type', 'unprocessable');
    expect(missing.json('error.message')).toContain('No backup destination “999999”');
    expect(missing.json('error.message')).toContain('There are: Worlds.');
    (await destApi('POST', 'machines/999999/backups', key)).assertStatus(422).assertJsonPath('error.type', 'unprocessable');

    const viewer = await destToolViewer(workspace, McpToken.API);
    (await destApi('POST', 'backups/destinations', viewer, destToolS3Fields({ name: 'Nope' }))).assertForbidden().assertJsonPath('error.type', 'forbidden');
    (await destApi('POST', `backups/destinations/${id}/check`, viewer)).assertForbidden();
    (await destApi('DELETE', `backups/destinations/${id}`, viewer, { confirm: 'Worlds' })).assertForbidden();
    (await destApi('GET', 'backups/destinations', viewer)).assertOk();

    (await destApi('DELETE', `backups/destinations/${id}`, key, { confirm: 'Worlds' })).assertOk().assertJsonPath('data.removed.id', id);

    expect(await BackupDestination.query().count()).toBe(0);
    const vias = (await Activity.query().where('workspace_id', workspace.id).get()).map((a) => (a.meta as Row | null)?.via);
    expect([...new Set(vias)]).toEqual(['api']);
    expect(await McpToolCall.query().where('via', 'api').where('tool', 'add_backup_destination').count()).toBe(4);
    expectNoSecrets(await allJson());
});

test('the API refuses a secret in the query string, where access logs would keep it', async () => {
    const [workspace] = await destToolSetup();
    const [, key] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    const fields = destToolS3Fields();

    for (const field of ['secret_key', 'access_key']) {
        const query = new URLSearchParams({ [field]: String(fields[field]) }).toString();
        const body = Object.fromEntries(Object.entries(fields).filter(([k]) => k !== field));
        (await destApi('POST', `backups/destinations?${query}`, key, body))
            .assertStatus(400)
            .assertJsonPath('error.type', 'secret_in_query')
            .assertJsonPath('error.message', `Send ${field} in the JSON body, not the query string: query strings end up in access logs.`);
    }

    // The generic tool route doesn't read the query, but turns a secret there down the same way.
    (await destApi('POST', 'tools/add_backup_destination?secret_key=' + DEST_SECRET, key, fields))
        .assertStatus(400)
        .assertJsonPath('error.type', 'secret_in_query')
        .assertJsonPath('error.message', 'Send secret_key in the JSON body, not the query string: query strings end up in access logs.');

    for (const nested of ['x[secret_key]', 'x[y][0][access_key]']) {
        (await destApi('POST', 'backups/destinations?' + nested + '=' + DEST_SECRET, key, fields))
            .assertStatus(400)
            .assertJsonPath('error.type', 'secret_in_query')
            .assertJsonPath('error.message', `Send ${nested} in the JSON body, not the query string: query strings end up in access logs.`);
    }

    expect(await BackupDestination.query().count()).toBe(0);
    expect(destToolPuts()).toBe(0);
    expectNoSecrets(await allJson());

    (await destApi('POST', 'backups/destinations?name=Worlds', key, Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'name')))).assertOk();
});

test('the OpenAPI spec lists the destination routes with their scopes', async () => {
    const spec = (await getJson('/api/v1/openapi.json')).assertOk().json() as Row;

    expect(spec.paths['/backups/destinations'].post['x-scope']).toBe(Scopes.WRITE);
    expect(spec.paths['/backups/destinations/{destination}/check'].post['x-tool']).toBe('check_backup_destination');
    expect(spec.paths['/backups/destinations/{destination}'].delete['x-destructive']).toBe(true);
    expect(JSON.stringify(spec.paths['/backups/destinations'].post)).toContain('secret_key');
});
