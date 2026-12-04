/** tests/Feature/Mcp/ImportToolsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Factory, Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { ImportFromDokploy } from '@/server/mcp/tools/Import/ImportFromDokploy';
import { Activity } from '@/server/models/Activity';
import { Import } from '@/server/models/Import';
import { McpToken, Scopes } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, withToken } from '@tests/harness';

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
