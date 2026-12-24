/** tests/Feature/CoolifyImportTest.php */
import { randomUUID } from 'node:crypto';
import yaml from 'js-yaml';
import { beforeEach, expect, test } from 'vitest';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Import } from '@/server/models/Import';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import type { PreviewRow } from '@/server/support/Imports/Dokploy/DokployPreview';
import type { Snapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { Imports } from '@/server/support/Imports/Imports';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray, mcpCall, mcpKey, UploadedFile } from '@tests/harness';
import { ownerOf, reloadOnly } from './Projects.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

beforeEach(() => {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(): Promise<string[]> {
                return ['203.0.113.30'];
            }
        })(),
    );
});

const HOST = { server: { uuid: 'srv_host' } };
const NO_STORAGE = { persistent_storages: [], file_storages: [] };

/**
 * Coolify's API for a Shop project, trimmed to the fields ServerOS reads: an app from an image and
 * one from a public repository on another server, a Postgres, a Redis running Valkey, a Compose
 * service, and a KeyDB and a ClickHouse, which an environment doesn't list (only /databases does).
 * The token cl_blind has no read:sensitive, so secrets come back empty. The daemon gateway answers
 * too, for moves.
 *
 * @param broken paths that answer with that status instead
 * @param extra paths that answer with that body instead
 */
function fakeCoolifyApi(broken: Record<string, number> = {}, extra: Record<string, unknown> = {}): void {
    const base = 'https://coolify.example.com';
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });

    Http.fake((request) => {
        const url = request.url();
        if (url.startsWith('http://127.0.0.1:8090/')) return Http.response({ queued: true }, 202);
        if (!url.startsWith(`${base}/api/v1/`)) return Http.response('<html>Not here</html>', 404);
        const token = request.header('Authorization')[0] ?? '';
        if (!['Bearer cl_good', 'Bearer cl_blind'].includes(token)) return Http.response({ message: 'Unauthenticated.' }, 401);
        const blind = token === 'Bearer cl_blind';
        const secret = (value: string) => (blind ? null : value);
        const path = url.slice(`${base}/api/v1`.length);
        if (broken[path] !== undefined) return Http.response({ message: 'Broken.' }, broken[path]);

        const answers: Record<string, unknown> = {
            '/version': '4.7.6',
            '/servers': [
                { uuid: 'srv_host', name: 'localhost', ip: 'host.docker.internal', is_coolify_host: true },
                { uuid: 'srv_eu', name: 'eu-worker', ip: '198.51.100.7', is_coolify_host: false },
            ],
            '/projects': [{ uuid: 'prj_shop', name: 'Shop' }],
            '/projects/prj_shop': { uuid: 'prj_shop', name: 'Shop', environments: [{ id: 7, uuid: 'env_prod', name: 'production' }] },
            '/projects/prj_shop/env_prod': {
                applications: [
                    { uuid: 'app_web', name: 'shop-web' },
                    { uuid: 'app_node', name: 'node-hello' },
                    { uuid: 'app_api', name: 'api' },
                ],
                postgresqls: [{ uuid: 'pg_shop', name: 'shop-db' }],
                redis: [{ uuid: 'rd_cache', name: 'shop-cache' }],
                services: [{ uuid: 'svc_tools', name: 'shop-tools' }],
                mysqls: [],
                mariadbs: [],
                mongodbs: [],
            },
            '/databases': [
                { uuid: 'pg_shop', name: 'shop-db', database_type: 'standalone-postgresql', environment_id: 7 },
                { uuid: 'kd_sessions', name: 'sessions', database_type: 'standalone-keydb', environment_id: 7 },
                { uuid: 'ch_events', name: 'events', database_type: 'standalone-clickhouse', environment_id: 7 },
                { uuid: 'df_queue', name: 'queue', database_type: 'standalone-dragonfly', environment_id: 7 },
                // Another team's environment, which this project doesn't have.
                { uuid: 'df_other', name: 'other', database_type: 'standalone-dragonfly', environment_id: 99 },
            ],
            '/databases/kd_sessions': {
                uuid: 'kd_sessions',
                name: 'sessions',
                image: 'eqalpha/keydb:latest',
                is_public: false,
                database_type: 'standalone-keydb',
                keydb_password: secret('kd-secret'),
                internal_db_url: secret('redis://:kd-secret@kd_sessions:6379/0'),
                destination: HOST,
            },
            '/databases/kd_sessions/storages': NO_STORAGE,
            '/databases/ch_events': {
                uuid: 'ch_events',
                name: 'events',
                image: 'clickhouse/clickhouse-server:26.8',
                is_public: false,
                database_type: 'standalone-clickhouse',
                clickhouse_admin_user: 'default',
                clickhouse_admin_password: secret('ch-secret'),
                clickhouse_db: 'default',
                internal_db_url: secret('clickhouse://default:ch-secret@ch_events:9000/default'),
                destination: HOST,
            },
            '/databases/ch_events/storages': NO_STORAGE,
            // Coolify runs Dragonfly from Dragonfly's own registry, without a tag.
            '/databases/df_queue': {
                uuid: 'df_queue',
                name: 'queue',
                image: 'docker.dragonflydb.io/dragonflydb/dragonfly',
                is_public: false,
                database_type: 'standalone-dragonfly',
                dragonfly_password: secret('df-secret'),
                internal_db_url: secret('redis://:df-secret@df_queue:6379/0'),
                destination: HOST,
            },
            '/databases/df_queue/storages': NO_STORAGE,
            '/applications/app_web': {
                uuid: 'app_web',
                name: 'shop-web',
                build_pack: 'dockerimage',
                docker_registry_image_name: 'traefik/whoami',
                docker_registry_image_tag: 'v1.10',
                fqdn: 'https://shop.example.com',
                ports_exposes: '80',
                ports_mappings: null,
                destination: HOST,
            },
            '/applications/app_web/envs': [
                {
                    key: 'DATABASE_URL',
                    value: secret('postgres://shop:pg-secret@pg_shop:5432/shop'),
                    real_value: secret('postgres://shop:pg-secret@pg_shop:5432/shop'),
                    is_preview: false,
                },
                { key: 'DATABASE_URL', value: secret('postgres://preview'), real_value: secret('postgres://preview'), is_preview: true },
                { key: 'SHOP_CURRENCY', value: secret('{{project.CURRENCY}}'), real_value: secret('GBP'), is_preview: false },
            ],
            '/applications/app_web/storages': { persistent_storages: [{ name: 'shop-uploads', mount_path: '/data', host_path: null }], file_storages: [] },
            '/applications/app_node': {
                uuid: 'app_node',
                name: 'node-hello',
                build_pack: 'nixpacks',
                git_repository: 'acme/node-hello',
                git_branch: 'main',
                base_directory: '/',
                source_type: 'App\\Models\\GithubApp',
                source_id: 0,
                fqdn: 'http://node.example.com',
                ports_exposes: '3000',
                destination: { server: { uuid: 'srv_eu' } },
            },
            '/applications/app_node/envs': [],
            // No domain and no published port: only ports_exposes says where it listens.
            '/applications/app_api': {
                uuid: 'app_api',
                name: 'api',
                build_pack: 'dockerimage',
                docker_registry_image_name: 'ghcr.io/acme/api',
                docker_registry_image_tag: '1',
                fqdn: null,
                ports_exposes: '8080',
                ports_mappings: null,
                is_http_basic_auth_enabled: true,
                destination: HOST,
            },
            '/applications/app_api/envs': [{ key: 'MODE', value: secret('api'), real_value: secret('api'), is_preview: false }],
            '/applications/app_api/storages': NO_STORAGE,
            '/applications/app_node/storages': NO_STORAGE,
            '/databases/pg_shop': {
                uuid: 'pg_shop',
                name: 'shop-db',
                image: 'postgres:16-alpine',
                is_public: false,
                postgres_user: 'shop',
                postgres_password: secret('pg-secret'),
                postgres_db: 'shop',
                internal_db_url: secret('postgres://shop:pg-secret@pg_shop:5432/shop'),
                destination: HOST,
            },
            '/databases/pg_shop/storages': {
                persistent_storages: [{ name: 'postgres-data-pg_shop', mount_path: '/var/lib/postgresql/data', host_path: null }],
                file_storages: [],
            },
            '/databases/rd_cache': {
                uuid: 'rd_cache',
                name: 'shop-cache',
                image: 'valkey/valkey:9-alpine',
                is_public: false,
                internal_db_url: secret('redis://default:cache-pw@rd_cache:6379/0'),
                destination: HOST,
            },
            '/databases/rd_cache/storages': NO_STORAGE,
            '/services/svc_tools': {
                uuid: 'svc_tools',
                name: 'shop-tools',
                // As Coolify keeps a one-click service's file: its named volume isn't declared.
                docker_compose_raw: blind
                    ? ''
                    : "services:\n  board:\n    image: 'traefik/whoami:v1.10'\n    environment:\n      - 'GREETING=${GREETING}'\n    volumes:\n      - 'board-data:/data'\n",
                applications: [{ name: 'board', fqdn: 'https://board.example.com' }],
                server: { uuid: 'srv_host' },
            },
            '/services/svc_tools/envs': [
                { key: 'BOARD_NAME', value: null, real_value: null, is_preview: false },
                { key: 'GREETING', value: secret('hi'), real_value: secret('hi'), is_preview: false },
            ],
            ...extra,
        };
        if (answers[path] === undefined) return Http.response({ message: 'Not found.' }, 404);

        return Http.response(answers[path] as never);
    });
}

const importsUrl = (workspace: Workspace, suffix = ''): string => `${workspace.url()}/imports${suffix}`;

/** A machine that's online and can take deploys. */
async function coolifyMachine(workspace: Workspace, name = 'coolify-box'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: '203.0.113.9' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.63',
            facts: { docker_version: '28.5.0', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
        })
        .save();

    return machine;
}

async function readCoolify(workspace: Workspace, data: Bag = {}) {
    return actingAs(await ownerOf(workspace)).post(importsUrl(workspace), {
        platform: 'coolify',
        source: 'api',
        url: 'https://coolify.example.com',
        api_key: 'cl_good',
        ...data,
    });
}

const latestImport = async (): Promise<Import> => (await Import.query().latest('id').first())!;
const rowsOf = async (record: Import): Promise<Record<string, PreviewRow>> => Object.fromEntries((await Imports.preview(record))!.rows.map((row) => [row.key, row]));
const texts = (row: PreviewRow): string[] => row.notes.map((note) => note.text);

test('Coolify is read through its API, with what each app, database and service becomes, and the token isn’t kept', async () => {
    fakeCoolifyApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const machine = await coolifyMachine(workspace);

    (await readCoolify(workspace, { url: 'coolify.example.com/api/v1', api_key: ' cl_good ', machine: machine.id })).assertRedirect();

    const record = await Import.query().sole();
    expect(record.error).toBeNull();
    expect(record.status).toBe(Import.READY);
    expect(record.platform).toBe('coolify');
    expect(record.label).toBe('https://coolify.example.com');
    expect(record.version).toBe('4.7.6');
    expect(record.credentials).toBeNull();
    expect((record.snapshot as unknown as Snapshot).warnings).toEqual([]);

    Http.assertSent(
        (request) =>
            request.url() === 'https://coolify.example.com/api/v1/applications/app_web/envs' &&
            JSON.stringify(request.header('Authorization')) === JSON.stringify(['Bearer cl_good']),
    );
    Http.assertNotSent((request) => request.method() !== 'GET');

    const rows = await rowsOf(record);
    expect(Object.keys(rows).sort()).toEqual([
        'application:app_api',
        'application:app_node',
        'application:app_web',
        'clickhouse:ch_events',
        'compose:svc_tools',
        'dragonfly:df_queue',
        'keydb:kd_sessions',
        'postgres:pg_shop',
        'valkey:rd_cache',
    ]);
    matchArray(rows['application:app_web'], { state: 'ready', target: 'shop-web', domains: ['shop.example.com'] });
    // Only an app with basic auth on is told to set it up again.
    expect(texts(rows['application:app_web'])).not.toContain('Set up its redirects and basic auth again after it moves.');
    expect(texts(rows['application:app_api'])).toContain('Set up its redirects and basic auth again after it moves.');
    matchArray(rows['postgres:pg_shop'], { state: 'ready', target: 'shop-db' });
    // Coolify's Redis runs Valkey, so it moves as Valkey, on Coolify's tag.
    matchArray(rows['valkey:rd_cache'], { state: 'ready', target: 'shop-cache', type: 'Valkey' });
    matchArray(rows['keydb:kd_sessions'], { state: 'ready', target: 'sessions', type: 'KeyDB' });
    matchArray(rows['clickhouse:ch_events'], { state: 'ready', target: 'events', type: 'ClickHouse' });
    matchArray(rows['dragonfly:df_queue'], { state: 'ready', target: 'queue', type: 'Dragonfly' });
    expect(texts(rows['clickhouse:ch_events'])).toContain('It takes HTTP on port 8123 here. Apps that use its native port 9000 need pointing at it once it’s moved.');
    matchArray(rows['compose:svc_tools'], { state: 'ready', domains: ['board.example.com'], from: 'Compose file in Coolify' });
    // On another of Coolify's servers, it waits for that server to join.
    matchArray(rows['application:app_node'], { state: 'input', server: 'eu-worker', from: 'https://github.com/acme/node-hello @ main' });
    expect(texts(rows['application:app_node'])).toContain('Runs on the Coolify server eu-worker. Join it to ServerOS first.');
    // Nothing it says names the other platform.
    expect(JSON.stringify(await Imports.preview(record))).not.toContain('Dokploy');

    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.create').sole())).toBe(
        `${owner.name} started an import from Coolify at https://coolify.example.com`,
    );

    (await actingAs(owner).get(importsUrl(workspace, `/${record.id}`))).assertInertia((p) => p.where('summary.platform', 'coolify').where('summary.status', 'ready'));
});

test('moving a Coolify import deploys next to Coolify, with its env, and points apps at the moved database', async () => {
    fakeCoolifyApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const machine = await coolifyMachine(workspace);
    await readCoolify(workspace, { machine: machine.id });
    const record = await Import.query().sole();

    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/move`))).assertSessionHasNoErrors();

    const deploys: Record<string, Bag> = Object.fromEntries(
        (Http.recorded() as [HttpRequest, unknown][])
            .map(([request]) => request)
            .filter((request) => request.url().endsWith('/commands'))
            .map((request) => (JSON.parse(request.body()) as Bag).command?.job ?? null)
            .filter((job) => job?.type === 'deploy')
            .map((job) => [job.service, job]),
    );

    // The app on Coolify's other server waits for it to join; the rest move, databases first, without domains.
    expect(Object.keys(deploys)).toEqual(['shop-db', 'shop-cache', 'sessions', 'events', 'queue', 'shop-web', 'api', 'shop-tools']);
    expect(Object.values(deploys).every((job) => (job.domains ?? []).length === 0)).toBe(true);
    matchArray(deploys['shop-db'].env, { POSTGRES_USER: 'shop', POSTGRES_PASSWORD: 'pg-secret', POSTGRES_DB: 'shop' });
    // Each runs ServerOS's own template, with Coolify's password and Coolify's tag of the image.
    matchArray(deploys['shop-cache'].env, { VALKEY_PASSWORD: 'cache-pw' });
    expect(deploys['shop-cache'].files['compose.yaml']).toContain('image: valkey/valkey:9-alpine');
    matchArray(deploys.sessions.env, { KEYDB_PASSWORD: 'kd-secret' });
    expect(deploys.sessions.files['compose.yaml']).toContain('image: eqalpha/keydb:latest');
    matchArray(deploys.events.env, { CLICKHOUSE_DB: 'default', CLICKHOUSE_USER: 'default', CLICKHOUSE_PASSWORD: 'ch-secret' });
    expect(deploys.events.files['compose.yaml']).toContain('image: clickhouse/clickhouse-server:26.8');
    matchArray(deploys.queue.env, { DRAGONFLY_PASSWORD: 'df-secret' });
    expect(deploys.queue.files['compose.yaml']).toContain('image: ghcr.io/dragonflydb/dragonfly:latest');
    expect(deploys['shop-web'].build.image).toBe('traefik/whoami:v1.10');
    // With no domain, it still listens where Coolify said.
    expect(deploys.api.port).toBe(8080);
    expect(deploys['shop-web'].volumes).toEqual([{ name: 'data', path: '/data' }]);
    matchArray(deploys['shop-web'].env, {
        DATABASE_URL: `postgres://shop:pg-secret@172.17.0.1:${deploys['shop-db'].port}/shop`,
        SHOP_CURRENCY: 'GBP',
    });
    // A Compose variable Coolify never set is left out, so the file's own default applies.
    expect(deploys['shop-tools'].env).toEqual({ GREETING: 'hi' });
    // The volume Coolify adds only when it deploys is declared, or Compose won't run the file.
    expect((yaml.load(deploys['shop-tools'].files['compose.yaml']) as Bag).volumes).toEqual({ 'board-data': {} });

    const first = (await Activity.query().where('action', 'import.service').orderBy('id').first())!;
    expect(await ActivityLine.sentence(first)).toBe(`${owner.name} started moving shop-db from Coolify, as shop-db in Shop on coolify-box`);
});

test('a token Coolify turns down, one that can’t see secrets, or an address that isn’t Coolify fails with the field to fix', async () => {
    fakeCoolifyApi();
    const workspace = await WorkspaceFactory.new().create();
    const read = async (url: string, token: string): Promise<Import> => {
        await readCoolify(workspace, { url, api_key: token });

        return latestImport();
    };

    let record = await read('https://coolify.example.com', 'cl_wrong');
    expect(record.status).toBe(Import.FAILED);
    expect(record.error_field).toBe('api_key');
    expect(record.error).toContain('Coolify turned down that API token.');

    record = await read('https://coolify.example.com', 'cl_blind');
    expect(record.status).toBe(Import.FAILED);
    expect(record.error_field).toBe('api_key');
    expect(record.error).toContain('That API token can’t see secrets');
    expect(record.snapshot).toBeNull();

    record = await read('https://not-coolify.example.com', 'cl_good');
    expect(record.status).toBe(Import.FAILED);
    expect(record.error_field).toBe('url');
    expect(record.error).toContain('not like Coolify does');
});

test('Coolify is read only through its API, and its address has to be one', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).call(
            'POST',
            importsUrl(workspace),
            { platform: 'coolify', source: 'file', passphrase: 'correct horse battery' },
            {},
            { file: UploadedFile.fake().createWithContent('shop.dokploy', '{}') },
        )
    ).assertSessionHasErrors('source');

    (await readCoolify(workspace, { url: 'ftp://coolify.example.com' })).assertSessionHasErrors({
        url: 'Enter the address you open Coolify at, like https://coolify.example.com.',
    });

    (await readCoolify(workspace, { platform: 'caprover', url: 'https://captain.example.com', api_key: 'k' })).assertSessionHasErrors('platform');

    expect(await Import.query().count()).toBe(0);
});

test('a Coolify import is read again on its page with a new token, not through the Dokploy tool', async () => {
    fakeCoolifyApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await readCoolify(workspace);
    const record = await Import.query().sole();

    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'cl_good' })).assertSessionHasNoErrors();

    const fresh = (await record.fresh())!;
    expect(fresh.status).toBe(Import.READY);
    expect(fresh.credentials).toBeNull();
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.read').sole())).toBe(
        `${owner.name} read the import again from Coolify at https://coolify.example.com`,
    );

    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ImportTools'] });
    const refused = await mcpCall(workspace, await mcpKey(workspace), 'import_from_dokploy', { import: record.id, api_key: 'cl_good' });
    expect(JSON.stringify(refused)).toContain('That import is from Coolify, so it reads again on the import page.');
});

test('a machine running Coolify offers its import, and the dialog picks it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const coolify = await MachineFactory.new().for(workspace).create({ name: 'old-box' });
    await coolify
        .forceFill({
            inventory: {
                services: [
                    { key: 'docker:bceb', name: 'coolify', manager: 'docker', details: { image: 'docker.io/coollabsio/coolify:4.7.6' } },
                    { key: 'docker:b180', name: 'coolify-sentinel', manager: 'docker', details: { image: 'docker.io/coollabsio/sentinel:1.1.5' } },
                ],
            },
        })
        .save();
    // Coolify's helper image runs on the servers it deploys to, not where Coolify itself runs.
    const helper = await MachineFactory.new().for(workspace).create({ name: 'worker-box' });
    await helper
        .forceFill({ inventory: { services: [{ key: 'docker:77aa', name: 'coolify-helper', details: { image: 'ghcr.io/coollabsio/coolify-helper:1.0.12' } }] } })
        .save();

    (await actingAs(owner).get(`${workspace.url()}/machines/${coolify.id}`)).assertInertia((p) => p.where('importPlatform', 'coolify'));
    (await actingAs(owner).get(`${workspace.url()}/machines/${helper.id}`)).assertInertia((p) => p.where('importPlatform', null));

    (await reloadOnly(owner, `${workspace.url()}/projects`, 'workspace/Projects', 'importSetup')).assertInertia((reload) =>
        reload.where('importSetup.machines', [
            { id: coolify.id, name: 'old-box', platform: 'coolify' },
            { id: helper.id, name: 'worker-box', platform: null },
        ]),
    );

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    (await actingAs(member).get(`${workspace.url()}/machines/${coolify.id}`)).assertInertia((p) => p.where('importPlatform', null));
});

test('a Coolify without the calls for every database or for storage still reads, without what they’d add', async () => {
    fakeCoolifyApi({ '/databases': 404, '/applications/app_web/storages': 404 });
    const workspace = await WorkspaceFactory.new().create();

    await readCoolify(workspace);

    const record = await Import.query().sole();
    expect(record.status).toBe(Import.READY);
    const keys = Object.keys(await rowsOf(record));
    expect(keys).not.toContain('keydb:kd_sessions');
    expect(keys).toContain('postgres:pg_shop');
});

test.each([
    ['every database', '/databases', 500],
    ['storage', '/applications/app_web/storages', 502],
])('a Coolify failing at the calls for every database or for storage fails the read, rather than leave things out unsaid (%s)', async (_what, path, status) => {
    fakeCoolifyApi({ [path]: status });
    const workspace = await WorkspaceFactory.new().create();

    await readCoolify(workspace);

    // Left out, apps would move without their databases or volumes.
    const record = await Import.query().sole();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error).toBe(`Coolify answered ${path} with an error (${status}).`);
});

test('an app from a Dockerfile kept in Coolify can’t be imported, and one from a repository keeps its branch, folder, ports and files', async () => {
    fakeCoolifyApi(
        {},
        {
            '/applications/app_web': { uuid: 'app_web', name: 'shop-web', build_pack: 'dockerfile', git_repository: null, destination: HOST },
            '/applications/app_api': {
                uuid: 'app_api',
                name: 'api',
                build_pack: 'dockerfile',
                dockerfile_location: '/docker/Dockerfile',
                git_repository: 'acme/api',
                git_branch: 'next',
                base_directory: '/services/api/',
                source_type: 'App\\Models\\GithubApp',
                source_id: 4,
                fqdn: 'https://API.example.com:8080/v1,http://api.example.org',
                ports_exposes: '3000,3001',
                ports_mappings: '8080:80,5353:53/udp',
                destination: HOST,
            },
            '/applications/app_api/storages': {
                persistent_storages: [{ name: 'api-logs', mount_path: '/logs', host_path: '/srv/logs' }],
                file_storages: [
                    { mount_path: '/etc/api/config.json', content: '{}', is_directory: false },
                    { mount_path: '/etc/api/conf.d', is_directory: true },
                ],
            },
        },
    );
    const workspace = await WorkspaceFactory.new().create();

    await readCoolify(workspace);

    const record = await Import.query().sole();
    const row = (await rowsOf(record))['application:app_web'];
    expect(row.state).toBe('skip');
    expect(row.notes[0]).toEqual({
        tone: 'bad',
        text: 'It builds from a Dockerfile kept in Coolify, not a repository. Put the Dockerfile in a repository, then read it again.',
    });
    const api = (record.snapshot as unknown as Snapshot).projects[0].environments[0].services.find((service) => service.id === 'app_api');
    matchArray(api as unknown as Bag, {
        source: 'github',
        repo: 'acme/api',
        branch: 'next',
        path: 'services/api',
        gitProvider: true,
        build: 'dockerfile',
        dockerfile: 'docker/Dockerfile',
        port: 3000,
        ports: [
            { published: 8080, target: 80, protocol: 'tcp' },
            { published: 5353, target: 53, protocol: 'udp' },
        ],
        domains: [
            { host: 'api.example.com', path: '/v1', port: 8080, https: true, service: null },
            { host: 'api.example.org', path: '/', port: 3000, https: false, service: null },
        ],
        mounts: [
            { type: 'bind', name: 'api-logs', hostPath: '/srv/logs', filePath: null, content: null, mountPath: '/logs' },
            { type: 'file', name: null, hostPath: null, filePath: 'config.json', content: '{}', mountPath: '/etc/api/config.json' },
        ],
    });
});
