/** tests/Feature/CloudServersApiTest.php */
import { createHash } from 'node:crypto';
import yaml from 'js-yaml';
import { beforeEach, expect, test, vi } from 'vitest';
import { NewServer } from '@/server/support/Integrations/Servers/NewServer';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { extensions } from '@/server/support/Extensions/Extensions';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { SetupField } from '@/server/support/Servers/SetupField';
import { SetupProfile } from '@/server/support/Servers/SetupProfile';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, withHeader, type TestResponse } from '@tests/harness';
import { FakeHetzner } from '@tests/Support/FakeHetzner';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const CLOUD_SERVER = { name: 'Host-1', location: 'fsn1', type: 'cx22', image: 'ubuntu-24.04' };

let hetzner: FakeHetzner;
let workspace: Workspace;
let owner: User;
let account: Integration;
let key: string;

beforeEach(async () => {
    app.instance('sleep', { usleep: vi.fn() });
    Queue.fake([AdvanceIntegrationOperation]);
    config({ 'daemon.install_ready': true });
    hetzner = FakeHetzner.install();
    workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    owner = (await workspace.related<User>('owner'))!;
    account = await cloudAccount(workspace);
    key = await cloudKey();
});

async function cloudAccount(of: Workspace, provider = 'hetzner', label = 'Acme prod'): Promise<Integration> {
    return of.integrations().create({
        provider,
        label,
        credentials: { token: FakeHetzner.TOKEN },
        fingerprint: Integration.fingerprintOf(provider, { token: label }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function cloudKey(scopes: string[] = [Scopes.READ, Scopes.WRITE], user: User = owner): Promise<string> {
    return (await McpToken.issueKey(workspace, user, 'CI', scopes, McpToken.API))[1];
}

function cloudApi(method: string, path: string, body: Bag = {}, as: string = key): Promise<TestResponse> {
    return withHeader('Authorization', `Bearer ${as}`).json(method, `/api/v1/${path}`, body);
}

function agentProfile(): void {
    extensions().addSetupProfile(
        new SetupProfile({
            key: 'my-agent',
            label: 'My agent',
            description: 'Installs my agent.',
            fields: [new SetupField('password', 'Its password.', ['min:4']), new SetupField('note', 'A note.', [], false)],
            lines: (values) => ['curl -fsSL https://example.com/agent.sh -o /root/agent.sh', `bash /root/agent.sh ${values.password}` + (values.note === undefined ? '' : ` ${values.note}`)],
        }),
    );
}

async function cloudMachine(): Promise<Machine> {
    hetzner.server(42, 'web-1', '198.51.100.7');
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    await CloudServers.make().sync(account);
    hetzner.calls = [];

    return machine;
}

test('the accounts that can make servers are listed, with what each can make', async () => {
    await cloudAccount(workspace, 'proxmox', 'Home lab');
    await cloudAccount(workspace, 'sentry', 'Errors');
    await cloudAccount(await WorkspaceFactory.new().create(), 'hetzner', 'Theirs');

    (await cloudApi('GET', 'cloud-accounts')).assertOk().assertJsonPath('data.accounts', [{ id: account.id, provider: 'hetzner', name: 'Acme prod', status: 'connected' }]);

    let options: Bag = {};
    for (const reference of [account.id, 'acme prod']) {
        options = (await cloudApi('GET', `cloud-accounts/${encodeURIComponent(String(reference))}/options`)).assertOk().json('data') as Bag;
    }
    expect((options.locations as Bag[]).find((location) => location.id === 'fsn1')).toMatchObject({ id: 'fsn1', name: 'Falkenstein' });
    expect(options.types[0]).toMatchObject({ id: 'cx22', name: 'CX22', cpus: 2, memoryMb: 4096, diskGb: 40, architecture: 'x86' });
    expect(options.types[0].price).toStrictEqual({ monthly: 4.59, hourly: options.types[0].prices.fsn1.hourly, currency: 'EUR' });
    expect(options.types[0].locations).toContain('fsn1');
    expect((options.images as Bag[]).map((image) => image.id)).toContain('ubuntu-24.04');
    expect(options.sshKeys).toStrictEqual([{ id: '7', name: 'sam@laptop' }]);

    (await cloudApi('GET', 'cloud-accounts/999/options')).assertUnprocessable().assertJsonPath('error.type', 'unprocessable');
});

test('making a server sends the provider the same cloud-init as the dashboard, with its tags and policy waiting on the join', async () => {
    const policy = await workspace.machinePolicies().create({ name: 'Hosts', docker_cleanup: false });

    const made = (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id, sshKeys: ['7'], tags: ['env:prod'], policy: 'hosts' })).assertOk().json('data') as Bag;

    const body = hetzner.bodyOf('POST', 'servers') as Bag;
    const enrolment = await DaemonEnrolment.query().sole();
    const operation = await IntegrationOperation.query().sole();
    const match = /--token='([a-f0-9]{64})'/.exec(String(body.user_data));
    expect(body).toMatchObject({ name: 'host-1', location: 'fsn1', server_type: 'cx22', image: 'ubuntu-24.04', ssh_keys: [7] });
    expect(createHash('sha256').update(match![1]).digest('hex')).toBe(enrolment.token_hash);
    expect(enrolment.machine_policy_id).toBe(policy.id);
    expect(enrolment.metadata).toStrictEqual({ tags: [(await Tag.query().where('key', 'env:prod').sole()).id] });
    expect(enrolment.user_id).toBe(owner.id);
    expect(made.operation).toMatchObject({ id: operation.id, state: 'running', name: 'host-1', account: account.id, serverId: operation.server_id, error: null });
    expect(made.machineId).toBeNull();
    expect(made.enrolmentId).toBe(enrolment.id);
    const activity = await Activity.query().where('action', 'machine.server_create').sole();
    expect((activity.meta as Bag).via).toBe('api');
    expect(await ActivityLine.sentence(activity)).toBe(`${owner.name} made the server host-1 at Hetzner Cloud (CX22 in Falkenstein)`);
    Queue.assertPushed(AdvanceIntegrationOperation);
});

test('an operation is followed until the machine joins, or says why it failed', async () => {
    const id = (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id })).json('data.operation.id');

    (await cloudApi('GET', `cloud-servers/operations/${id}`))
        .assertOk()
        .assertJsonPath('data.operation.state', 'running')
        .assertJsonPath('data.operation.steps', [
            { key: 'create', label: 'Make the server', state: 'done' },
            { key: 'boot', label: 'Start it', state: 'current' },
            { key: 'install', label: 'Install ServerOS and join', state: 'todo' },
        ])
        .assertJsonPath('data.machineId', null);

    const machine = await MachineFactory.new().for(workspace).create({ name: 'host-1' });
    await CloudServers.make().claim(await DaemonEnrolment.query().sole(), machine);
    (await cloudApi('GET', `cloud-servers/operations/${id}`)).assertOk().assertJsonPath('data.operation.state', 'done').assertJsonPath('data.machineId', machine.id);

    const failed = (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, name: 'host-2', account: account.id })).json('data.operation') as Bag;
    hetzner.servers.delete(Number(failed.serverId));
    await IntegrationOperation.query().whereKey(failed.id).update({ action_id: null });
    await ServerOperations.make().advance((await IntegrationOperation.query().findOrFail(failed.id))!);
    (await cloudApi('GET', `cloud-servers/operations/${failed.id}`))
        .assertOk()
        .assertJsonPath('data.operation.state', 'failed')
        .assertJsonPath('data.operation.error', 'The server was deleted before it joined.');

    const resize = await account.operations().create({ kind: 'resize', server_id: '42', state: 'running', step: 'stop' });
    const theirs = await (await cloudAccount(await WorkspaceFactory.new().create())).operations().create({ kind: 'create', server_id: '43', state: 'running', step: 'boot' });
    for (const other of [resize.id, theirs.id]) {
        (await cloudApi('GET', `cloud-servers/operations/${other}`)).assertUnprocessable();
    }
});

test('a server that can’t be made says why, and gives its join token back', async () => {
    const make = async (changes: Bag) => (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id, tags: ['new-tag'], ...changes })).assertUnprocessable();

    (await make({ name: 'host 1' })).assertJsonPath('error', { type: 'invalid_arguments', message: 'Invalid arguments: The name takes letters, numbers and dashes, like web-3.' });
    (await make({ type: 'cx42', location: 'hel1' })).assertJsonPath('error', { type: 'invalid_arguments', message: 'Invalid arguments: That server type can’t be made in this location. Pick another.' });
    (await make({ type: 'cax11', image: 'debian-12' })).assertJsonPath('error.message', 'Invalid arguments: That system doesn’t run on this server type. Pick another.');
    (await make({ sshKeys: ['8'] })).assertJsonPath('error.message', 'Invalid arguments: One of the SSH keys isn’t in this project any more.');
    (await make({ account: 'Nope' })).assertJsonPath('error.type', 'unprocessable');
    (await make({ policy: 'Nope' })).assertJsonPath('error.type', 'unprocessable');
    (await make({ setup: { profile: 'nope' } })).assertJsonPath('error.message', 'There’s no setup profile “nope” here. list_setup_profiles shows them.');
    (await make({ setup: [] })).assertJsonPath('error.type', 'invalid_arguments');
    expect(hetzner.called('POST')).toStrictEqual([]);
    expect(await Tag.query().count()).toBe(0);
    expect(await DaemonEnrolment.query().count()).toBe(0);

    hetzner.failNext('POST', 'servers', 403, { error: { code: 'resource_limit_exceeded', message: 'server limit exceeded' } });
    (await make({})).assertJsonPath('error', { type: 'unprocessable', message: 'Hetzner says this project has reached a limit: server limit exceeded.' });
    expect((await DaemonEnrolment.query().sole()).expires_at!.isPast()).toBe(true);
    expect(await IntegrationOperation.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'machine.server_create').count()).toBe(0);
});

test('a server’s name takes only plain letters, digits and hyphens', () => {
    const [, body, flags] = /^\/(.*)\/(\w*)$/.exec(NewServer.NAME)!;
    const name = new RegExp(body, flags.replace('D', '') + 'u');
    for (const good of ['web', 'Web-01', 'a']) expect(name.test(good)).toBe(true);
    for (const bad of ['ſerver', 'web_1', '-web', 'web-', 'wéb', '']) expect(name.test(bad)).toBe(false);
});

test('a workspace at its machine limit can’t make one', async () => {
    await workspace.forceFill({ machine_limit_override: 1 }).save();
    await MachineFactory.new().for(workspace).create();

    (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id }))
        .assertUnprocessable()
        .assertJsonPath('error.message', 'Your plan’s machines are all in use. Make room or upgrade, then make the server.');
    expect(hetzner.called('POST')).toStrictEqual([]);
});

test('making and deleting need a key that makes changes, and every part needs a role that manages machines', async () => {
    const machine = await cloudMachine();
    const readOnly = await cloudKey([Scopes.READ]);
    (await cloudApi('GET', 'cloud-accounts', {}, readOnly)).assertOk();
    (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id }, readOnly)).assertForbidden();
    (await cloudApi('DELETE', `machines/${machine.id}/cloud-server`, { confirm: 'web-1' }, readOnly)).assertForbidden();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const theirs = await cloudKey([Scopes.READ, Scopes.WRITE], viewer);
    for (const [method, path] of [
        ['GET', 'cloud-accounts'],
        ['GET', `cloud-accounts/${account.id}/options`],
        ['GET', 'setup-profiles'],
        ['GET', 'cloud-servers/operations/1'],
        ['POST', 'cloud-servers'],
        ['DELETE', `machines/${machine.id}/cloud-server`],
    ]) {
        (await cloudApi(method, path, {}, theirs)).assertForbidden();
    }
    expect(hetzner.calls).toStrictEqual([]);
});

test('setup profiles are listed with their fields, and the panel has none of its own', async () => {
    const before = (await cloudApi('GET', 'setup-profiles')).assertOk().json('data.profiles') as Bag[];
    expect(before).toStrictEqual([]);
    agentProfile();

    expect((await cloudApi('GET', 'setup-profiles')).assertOk().json('data.profiles')).toStrictEqual([
        {
            key: 'my-agent',
            label: 'My agent',
            description: 'Installs my agent.',
            fields: [
                { name: 'password', description: 'Its password.', required: true },
                { name: 'note', description: 'A note.', required: false },
            ],
        },
    ]);
});

test('a setup profile runs after the ServerOS install with its values quoted, and they’re never kept', async () => {
    agentProfile();
    const secret = 'it\'s $(reboot); "hunter2" é';

    (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id, setup: { profile: 'my-agent', values: { password: secret } } })).assertOk();

    const data = yaml.load(String((hetzner.bodyOf('POST', 'servers') as Bag).user_data)) as Bag;
    const lines = (data.write_files[0].content as string).trimEnd().split('\n');
    expect(lines).toHaveLength(7);
    expect(lines[4]).toContain('--token=');
    expect(lines[5]).toBe('curl -fsSL https://example.com/agent.sh -o /root/agent.sh');
    expect(lines[6]).toBe(`bash /root/agent.sh 'it'\\''s $(reboot); "hunter2" é'`);
    expect(data.runcmd).toStrictEqual([['bash', '/root/serveros-install.sh']]);

    const call = await McpToolCall.query().where('tool', 'create_cloud_server').sole();
    expect((call.arguments as Bag).setup).toStrictEqual({ profile: 'my-agent', values: '[hidden]' });
    expect(((await Activity.query().where('action', 'machine.server_create').sole()).meta as Bag).setup).toBe('my-agent');
    for (const table of ['integration_operations', 'integration_servers', 'integrations', 'activities', 'mcp_tool_calls', 'daemon_enrolments'] as const) {
        expect(JSON.stringify(await db().selectFrom(table).selectAll().execute()), table).not.toContain('hunter2');
    }
});

test.each<[string, Bag, string]>([
    ['missing', {}, 'The password field is required.'],
    ['its own rule', { password: 'abc' }, 'The password field must be at least 4 characters.'],
    ['not text', { password: ['hunter2'] }, 'The password field must be a string.'],
    ['a line break', { password: 'hunter2\nreboot' }, 'The password field format is invalid.'],
    ['a Unicode line break', { password: 'hunter2\u2028reboot' }, 'The password field format is invalid.'],
    ['a field it doesn’t have', { password: 'hunter2', hunter2: 'x' }, 'The setup profile my-agent only takes these values: password, note.'],
])('a setup profile’s values are checked before anything is made: %s', async (_case, values, why) => {
    agentProfile();

    const answer = (await cloudApi('POST', 'cloud-servers', { ...CLOUD_SERVER, account: account.id, setup: { profile: 'my-agent', values } }))
        .assertUnprocessable()
        .assertJsonPath('error.type', 'invalid_arguments');

    expect(answer.json('error.message')).toBe(`Invalid arguments: ${why}`);
    expect(hetzner.called('POST')).toStrictEqual([]);
    expect(await DaemonEnrolment.query().count()).toBe(0);
    expect((await McpToolCall.query().sole()).error).not.toContain('hunter2');
});

test('deleting a machine’s cloud server needs its name, deletes it at the provider and removes the machine', async () => {
    const machine = await cloudMachine();
    const url = `machines/${machine.id}/cloud-server`;
    await BackupDestination.query().forceCreate({ workspace_id: workspace.id, machine_id: machine.id, name: 'Vault', type: 'sftp', status: 'ok' });

    const warning = (await cloudApi('DELETE', url)).assertUnprocessable().json('error.message');
    expect(warning).toContain('This deletes the server at Hetzner Cloud with everything on it');
    expect(warning).toContain('“Vault”');
    expect(warning).toContain('“web-1”');
    (await cloudApi('DELETE', url, { confirm: 'web-2' })).assertUnprocessable();
    expect(hetzner.called('DELETE')).toStrictEqual([]);

    hetzner.failNext('DELETE', 'servers/42', 403, { error: { code: 'forbidden', message: 'insufficient permissions' } });
    (await cloudApi('DELETE', url, { confirm: 'web-1' })).assertUnprocessable().assertJsonPath('error.type', 'unprocessable');
    expect(await machine.fresh()).not.toBeNull();
    expect(await IntegrationServer.query().count()).toBe(1);

    (await cloudApi('DELETE', url, { confirm: 'web-1' }))
        .assertOk()
        .assertJsonPath('data.deleted', { id: machine.id, name: 'web-1' })
        .assertJsonPath('data.server', { id: '42', account: account.id, provider: 'Hetzner Cloud' });
    expect(await machine.fresh()).toBeNull();
    expect(hetzner.servers.has(42)).toBe(false);
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(
        `${owner.name} deleted the server of web-1 at Hetzner Cloud, and removed the machine`,
    );
});

test('a machine with no cloud server, or one being changed, isn’t deleted', async () => {
    const plain = await MachineFactory.new().for(workspace).create({ name: 'plain' });
    (await cloudApi('DELETE', `machines/${plain.id}/cloud-server`, { confirm: 'plain' }))
        .assertUnprocessable()
        .assertJsonPath('error.message', 'plain isn’t linked to a cloud server that can be deleted from here. remove_machine takes it off ServerOS and leaves its server running.');

    const machine = await cloudMachine();
    await account.operations().create({ kind: 'resize', machine_id: machine.id, server_id: '42', state: 'running', step: 'stop' });
    (await cloudApi('DELETE', `machines/${machine.id}/cloud-server`, { confirm: 'web-1' }))
        .assertUnprocessable()
        .assertJsonPath('error.message', 'Something else is changing this server. Wait for it to finish.');
    expect(hetzner.called('DELETE')).toStrictEqual([]);
    expect(await Machine.query().count()).toBe(2);
});

test('a machine in a move under way keeps its cloud server', async () => {
    const machine = await cloudMachine();
    const to = await MachineFactory.new().for(workspace).create({ name: 'web-2' });
    await MachineMove.query().create({ workspace_id: workspace.id, from_machine_id: machine.id, to_machine_id: to.id, state: 'copying' });

    (await cloudApi('DELETE', `machines/${machine.id}/cloud-server`, { confirm: 'web-1' }))
        .assertUnprocessable()
        .assertJsonPath('error.message', 'A move from web-1 to web-2 is under way. Finish, roll back or cancel it before removing web-1. Nothing was changed.');
    expect(hetzner.called('DELETE')).toStrictEqual([]);
    expect(await machine.fresh()).not.toBeNull();
});
