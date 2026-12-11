/** tests/Feature/Mcp/ImportToolsTest.php */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Factory, Http } from '@/server/httpClient';
import { MoveImport as MoveImportJob } from '@/server/jobs/MoveImport';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ImportFromDokploy } from '@/server/mcp/tools/Import/ImportFromDokploy';
import { Activity } from '@/server/models/Activity';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import { McpToken, Scopes } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { DokploySnapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { Imports } from '@/server/support/Imports/Imports';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, matchArray, mcpCall, mcpKey, withToken } from '@tests/harness';

type Bag = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ImportTools'] });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(): Promise<string[]> {
                return ['203.0.113.20'];
            }
        })(),
    );
});

test('an agent reads Dokploy through its API and sees what would move, without secrets', async () => {
    Http.fake({
        'dokploy.example.com/api/project.all*': Http.response([
            {
                projectId: 'prj_blog',
                name: 'Blog',
                environments: [
                    {
                        environmentId: 'env_prod',
                        name: 'production',
                        applications: [],
                        compose: [],
                        mariadb: [{ mariadbId: 'mdb_1', name: 'Blog DB' }],
                        postgres: [],
                        mysql: [],
                        mongo: [],
                        redis: [],
                        libsql: [],
                    },
                ],
            },
        ]),
        'dokploy.example.com/api/mariadb.one*': Http.response({
            mariadbId: 'mdb_1',
            name: 'Blog DB',
            appName: 'blog-db-x1y2z3',
            databaseName: 'blog',
            databaseUser: 'blog',
            databasePassword: 'mariadb-secret',
            databaseRootPassword: 'root-secret',
            dockerImage: 'mariadb:11',
            mounts: [],
        }),
        'dokploy.example.com/api/*': Http.response({ message: 'Not found' }, 404),
    });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const key = await mcpKey(workspace);

    const started = await mcpCall(workspace, key, 'import_from_dokploy', { url: 'https://dokploy.example.com/', api_key: 'dk_1', machine: 'web-1' });
    expect(started.error).toBe(false);
    expect((started.data as Data).import).toMatchObject({ label: 'https://dokploy.example.com', source: 'api', machine: machine.id });
    expect(String((started.data as Data).url).endsWith(`/imports/${(await Import.query().sole()).id}`)).toBe(true);

    const read = await mcpCall(workspace, key, 'get_import', { import: (await Import.query().sole()).id });
    const data = read.data as Data;
    expect(data.import.status).toBe('ready');
    expect(data.preview.rows).toHaveLength(1);
    expect(data.preview.rows[0]).toMatchObject({ name: 'Blog DB', type: 'MariaDB', target: 'blog-db', state: 'ready' });
    expect(read.text).not.toContain('mariadb-secret');
    expect(read.text).not.toContain('root-secret');
    expect(read.text).not.toContain('dk_1');

    const recent = await mcpCall(workspace, key, 'get_import');
    expect((recent.data as Data).imports).toHaveLength(1);

    const activity = await Activity.query().sole();
    expect(activity.action).toBe('import.create');
    expect(activity.subject).toBe('https://dokploy.example.com');
    expect(activity.meta).toMatchObject({ via: 'mcp', source: 'api' });

    // The same tools answer the REST API.
    const [, apiKey] = await McpToken.issueKey(workspace, (await workspace.related<User>('owner'))!, 'CI', [...Scopes.ALL], McpToken.API);
    (await withToken(apiKey).getJson(`/api/v1/imports/${(await Import.query().sole()).id}`))
        .assertOk()
        .assertJsonPath('data.import.status', 'ready')
        .assertJsonPath('data.preview.rows.0.target', 'blog-db');
});

test('importing takes a key that may change things and an admin, and stays in its workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();

    const readOnly = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'import_from_dokploy', { url: 'https://dokploy.example.com', api_key: 'k' });
    expect(readOnly.error).toBe(true);

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const asMember = await mcpCall(workspace, await mcpKey(workspace, member), 'get_import');
    expect(asMember.error).toBe(true);

    const other = await WorkspaceFactory.new().create();
    const theirs = await Import.query().forceCreate({ workspace_id: other.id, platform: 'dokploy', source: 'api', label: 'https://dokploy.example.com', status: Import.READY });
    const missing = await mcpCall(workspace, await mcpKey(workspace), 'get_import', { import: theirs.id });
    expect(missing.error).toBe(true);
    expect(missing.text).toContain(`No import #${theirs.id} in this workspace`);

    const bad = await mcpCall(workspace, await mcpKey(workspace), 'import_from_dokploy', { url: 'ftp://nope', api_key: 'k' });
    expect(bad.error).toBe(true);
    expect(await Import.query().where('workspace_id', workspace.id).count()).toBe(0);
});

test('the import tool says it calls outside, and an agent can’t start a second read while one runs', async () => {
    expect(new ImportFromDokploy().openWorld()).toBe(true);

    const workspace = await WorkspaceFactory.new().create();
    await Import.query().forceCreate({ workspace_id: workspace.id, platform: 'dokploy', source: 'api', label: 'https://dokploy.example.com', status: Import.READING });
    const second = await mcpCall(workspace, await mcpKey(workspace), 'import_from_dokploy', { url: 'https://dokploy.example.com', api_key: 'k' });
    expect(second.error).toBe(true);
    expect(second.text).toContain('An import is still being read.');
    expect(await Import.query().count()).toBe(1);
});

/** A machine on line, sending to a faked gateway. */
async function movingMachine(workspace: Workspace): Promise<Machine> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.53', facts: { docker_version: '28.5.0' } }).save();

    return machine;
}

const blogSnapshot = () =>
    DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Blog' },
            environments: [{ environmentId: 'e', name: 'production' }],
            services: [{ kind: 'redis', redisId: 'r1', environmentId: 'e', name: 'cache', appName: 'blog-cache-x1', databasePassword: 'redis-secret' }],
        },
    ]);

test('an agent moves a read import, and only with a machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await movingMachine(workspace);
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot: blogSnapshot(),
    });
    const key = await mcpKey(workspace);

    const none = await mcpCall(workspace, key, 'move_import', { import: record.id });
    expect(none.error).toBe(true);
    expect(none.text).toContain('Choose the machine');

    await record.forceFill({ machine_id: machine.id }).save();
    const moved = await mcpCall(workspace, key, 'move_import', { import: record.id });
    expect(moved.error).toBe(false);
    matchArray((moved.data as Data).moves['redis:r1'], { state: 'deploying', service: 'cache' });
    expect(moved.text).not.toContain('redis-secret');
    expect(((await mcpCall(workspace, key, 'get_import', { import: record.id })).data as Data).moves['redis:r1'].state).toBe('deploying');
});

test('an agent moves a Compose app only with a key that may run commands', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await movingMachine(workspace);
    // Its text passes every check, and still sees every process on the machine as root.
    const snapshot = DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Edge' },
            environments: [{ environmentId: 'e', name: 'production' }],
            services: [
                {
                    kind: 'compose',
                    composeId: 'c1',
                    environmentId: 'e',
                    name: 'edge',
                    appName: 'edge-x1',
                    sourceType: 'raw',
                    composeType: 'docker-compose',
                    composeFile: 'services:\n  web:\n    image: alpine\n    pid: host\n    cap_add:\n      - SYS_ADMIN\n',
                },
            ],
        },
    ]);
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot,
    });

    const writeOnly = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'move_import', { import: record.id });
    expect(writeOnly.error).toBe(true);
    expect(writeOnly.text).toContain('moving it needs a connection allowed to run commands');
    expect(await ImportItem.query().count()).toBe(0);

    const commands = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE, Scopes.COMMANDS]), 'move_import', { import: record.id });
    expect(commands.error).toBe(false);
    expect((commands.data as Data).moves['compose:c1'].state).toBe('deploying');
});

test('an agent is told an import is already moving, rather than queuing a move that does nothing', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot: blogSnapshot(),
    });
    // A move from the page holds the import's lock.
    await Cache.lock(`import-move:${record.id}`, 90).get();

    const moved = await mcpCall(workspace, await mcpKey(workspace), 'move_import', { import: record.id });
    expect(moved.error).toBe(true);
    expect(moved.text).toContain('It’s already moving.');
    expect(await Activity.query().where('action', 'import.move').count()).toBe(0);
    Queue.assertNothingPushed();
});

test('an agent is told to read an import again once what it read is cleared', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot: null,
    });

    const moved = await mcpCall(workspace, await mcpKey(workspace), 'move_import', { import: record.id });
    expect(moved.error).toBe(true);
    expect(moved.text).toContain('What it read was cleared after 30 days');
    expect(moved.text).toContain('import_from_dokploy');
    expect(((await mcpCall(workspace, await mcpKey(workspace), 'get_import', { import: record.id })).data as Data).import.cleared).toBe(true);
    Queue.assertNothingPushed();
});

test('a Compose app that turns ready after a write-only agent moved the import is left for the page', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await movingMachine(workspace);
    Queue.fake();
    const compose = (file: string) => ({
        kind: 'compose',
        composeId: 'c1',
        environmentId: 'e',
        name: 'edge',
        appName: 'edge-x1',
        sourceType: 'raw',
        composeType: 'docker-compose',
        composeFile: file,
    });
    const snapshot = (file: string) =>
        DokploySnapshot.make([
            {
                project: { projectId: 'p', name: 'Edge' },
                environments: [{ environmentId: 'e', name: 'production' }],
                services: [compose(file), { kind: 'redis', redisId: 'r1', environmentId: 'e', name: 'cache', appName: 'edge-cache-x1', databasePassword: 'redis-secret' }],
            },
        ]);
    // Its Compose app waits (it shares a folder with Dokploy's copy), so a write-only key may move the rest.
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        user_id: workspace.owner_id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot: snapshot('services:\n  web:\n    image: alpine\n    pid: host\n    volumes:\n      - /srv/edge:/data\n'),
    });

    const moved = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'move_import', { import: record.id });
    expect(moved.error).toBe(false);
    Queue.assertPushed(MoveImportJob, (pushed: MoveImportJob) => pushed.compose === false);
    const job = Queue.pushed(MoveImportJob)[0];

    // Fixed in Dokploy and read again before the run: it's ready now, and still isn't the key's to deploy.
    await record.forceFill({ snapshot: snapshot('services:\n  web:\n    image: alpine\n    pid: host\n') }).save();
    await job.handle();

    const moves = await Imports.moves(record);
    expect(moves['redis:r1'].state).toBe(ImportItem.DEPLOYING);
    matchArray(moves['compose:c1'], {
        state: ImportItem.FAILED,
        service: 'edge',
        error: 'Moving a Compose app takes a connection allowed to run commands. Move it from the import page.',
    });

    // With a key that may run commands, it goes.
    await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE, Scopes.COMMANDS]), 'move_import', { import: record.id });
    Queue.assertPushed(MoveImportJob, (pushed: MoveImportJob) => pushed.compose === true);
});

test('an agent reads an import again with a new key, from the address it was read from', async () => {
    const answers = (name: string): Bag => ({
        'dokploy.example.com/api/project.all*': Http.response([
            {
                projectId: 'prj_blog',
                name: 'Blog',
                environments: [
                    {
                        environmentId: 'env_prod',
                        name: 'production',
                        applications: [],
                        compose: [],
                        mariadb: [{ mariadbId: 'mdb_1', name }],
                        postgres: [],
                        mysql: [],
                        mongo: [],
                        redis: [],
                        libsql: [],
                    },
                ],
            },
        ]),
        'dokploy.example.com/api/mariadb.one*': Http.response({
            mariadbId: 'mdb_1',
            name,
            appName: 'blog-db-x1y2z3',
            databaseName: 'blog',
            databaseRootPassword: 'root-secret',
            dockerImage: 'mariadb:11',
            mounts: [],
        }),
        'dokploy.example.com/api/*': Http.response({ message: 'Not found' }, 404),
    });
    Http.fake(answers('Blog DB') as never);
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);
    const first = await mcpCall(workspace, key, 'import_from_dokploy', { url: 'https://dokploy.example.com', api_key: 'dk_1' });
    const record = (await Import.query().find((first.data as Data).import.id))!;

    Http.swap(new Factory());
    Http.fake(answers('Blog database') as never);
    const again = await mcpCall(workspace, key, 'import_from_dokploy', { import: record.id, api_key: 'dk_2' });
    expect(again.error).toBe(false);
    expect((again.data as Data).import).toMatchObject({ id: record.id, status: 'ready' });
    expect(await Import.query().count()).toBe(1);
    expect(((await mcpCall(workspace, key, 'get_import', { import: record.id })).data as Data).preview.rows[0].name).toBe('Blog database');
    Http.assertSent((request) => JSON.stringify(request.header('x-api-key')) === JSON.stringify(['dk_2']) && request.url().startsWith('https://dokploy.example.com/'));

    // One read from an export reads again from a new export, on the page.
    const file = await Import.query().forceCreate({ workspace_id: workspace.id, platform: 'dokploy', source: 'file', label: 'shop.dokploy', status: Import.READY });
    expect((await mcpCall(workspace, key, 'import_from_dokploy', { import: file.id, api_key: 'dk_2' })).text).toContain('read from an export file');
    // Another workspace's import isn't found.
    const other = await WorkspaceFactory.new().create();
    expect((await mcpCall(other, await mcpKey(other), 'import_from_dokploy', { import: record.id, api_key: 'dk_2' })).text).toContain(`No import #${record.id} in this workspace`);
});

test('an agent reads an import again only from its own address, and not while a read runs', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);
    const record = await Import.query().forceCreate({ workspace_id: workspace.id, platform: 'dokploy', source: 'api', label: 'https://dokploy.example.com', status: Import.READY });

    expect((await mcpCall(workspace, key, 'import_from_dokploy', { import: record.id, api_key: 'dk_2', url: 'https://elsewhere.example.com' })).error).toBe(true);

    await Import.query().forceCreate({ workspace_id: workspace.id, platform: 'dokploy', source: 'api', label: 'https://other.example.com', status: Import.READING });
    expect((await mcpCall(workspace, key, 'import_from_dokploy', { import: record.id, api_key: 'dk_2' })).text).toContain('An import is still being read');
    const after = (await record.fresh())!;
    expect(after.status).toBe(Import.READY);
    expect(after.credentials).toBeNull();
});

test('an agent copies an import’s data only once something has moved', async () => {
    config({ 'imports.dokploy.copy': true });
    const workspace = await WorkspaceFactory.new().create();
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot: DokploySnapshot.make([]),
    });

    const copy = await mcpCall(workspace, await mcpKey(workspace), 'copy_import_data', { import: record.id });
    expect(copy.error).toBe(true);
    expect(copy.text).toContain('Nothing has moved yet');
});
