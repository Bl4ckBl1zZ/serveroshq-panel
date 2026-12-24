/** tests/Feature/DokployImportTest.php */
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { Factory as HttpFactory, Http, parseStr } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { ReadImport } from '@/server/jobs/ReadImport';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DokployApi } from '@/server/support/Imports/Dokploy/DokployApi';
import { DokployBundle } from '@/server/support/Imports/Dokploy/DokployBundle';
import { DokployPreview, type PreviewRow } from '@/server/support/Imports/Dokploy/DokployPreview';
import { DokploySnapshot, type Snapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { ImportFailed } from '@/server/support/Imports/ImportFailed';
import { Imports } from '@/server/support/Imports/Imports';
import { Scrypt } from '@/server/support/Imports/Scrypt';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, testSession, travel, travelBack, UploadedFile, matchArray } from '@tests/harness';
import { reloadOnly } from './Projects.helpers';

type Bag = Record<string, unknown>;

beforeEach(() => {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(host: string): Promise<string[]> {
                return host.endsWith('.internal') ? [] : ['203.0.113.20'];
            }
        })(),
    );
});

function dokployFixture(): string {
    return readFileSync(path.resolve(import.meta.dirname, '../fixtures/dokploy/shop.dokploy'), 'utf8');
}

/** Dokploy's API for the same Shop project the export fixture holds, trimmed to the fields ServerOS reads. */
function fakeDokployApi(base = 'https://dokploy.example.com', env: Record<string, string> = {}): void {
    const one: Record<string, Record<string, Bag>> = {
        application: {
            app_store: {
                applicationId: 'app_store',
                name: 'Storefront',
                appName: 'shop-storefront-k2j8x1',
                sourceType: 'github',
                owner: 'acme',
                repository: 'storefront',
                branch: 'main',
                buildType: 'nixpacks',
                env: 'DATABASE_URL=postgres://shop:s3cret-db-pass@shop-db-p9q2w0:5432/shop',
                replicas: 1,
                serverId: null,
                githubId: 'gh_1',
                environment: { environmentId: 'env_prod', name: 'production', env: 'ENV_LEVEL=prod' },
                domains: [{ host: 'shop.example.com', path: '/', port: 3000, https: true, domainType: 'application', serviceName: null }],
                mounts: [],
                redirects: [],
                security: [],
                ports: [],
                github: { githubId: 'gh_1' },
            },
            app_far: {
                applicationId: 'app_far',
                name: 'Worker',
                appName: 'shop-worker-t5y6u7',
                sourceType: 'docker',
                dockerImage: 'ghcr.io/acme/worker:1',
                env: '',
                replicas: 1,
                serverId: 'srv_eu',
                domains: [],
                mounts: [],
                redirects: [],
                security: [],
                ports: [],
            },
        },
        postgres: {
            pg_shop: {
                postgresId: 'pg_shop',
                name: 'Shop DB',
                appName: 'shop-db-p9q2w0',
                databaseName: 'shop',
                databaseUser: 'shop',
                databasePassword: 's3cret-db-pass',
                dockerImage: 'postgres:16',
                externalPort: null,
                serverId: null,
                mounts: [],
            },
        },
    };

    for (const [id, value] of Object.entries(env)) {
        for (const rows of Object.values(one)) {
            if (rows[id] !== undefined) rows[id].env = value;
        }
    }

    Http.fake((request) => {
        if ((request.header('x-api-key')[0] ?? null) !== 'dk_good') {
            return Http.response({ message: 'Unauthorized' }, 401);
        }
        const url = request.url();
        if (url.startsWith(`${base}/api/project.all`)) {
            return Http.response([
                {
                    projectId: 'prj_shop',
                    name: 'Shop',
                    env: '',
                    projectTags: [{ tag: { name: 'team:web', color: '#3b82f6' } }],
                    environments: [
                        {
                            environmentId: 'env_prod',
                            name: 'production',
                            env: '',
                            applications: [
                                { applicationId: 'app_store', name: 'Storefront' },
                                { applicationId: 'app_far', name: 'Worker' },
                            ],
                            compose: [],
                            postgres: [{ postgresId: 'pg_shop', name: 'Shop DB' }],
                            mysql: [],
                            mariadb: [],
                            mongo: [],
                            redis: [],
                            libsql: [],
                        },
                    ],
                },
            ]);
        }
        for (const [kind, rows] of Object.entries(one)) {
            if (url.startsWith(`${base}/api/${kind}.one`)) {
                const query = parseStr(new URL(url).search.replace(/^\?/, '')) as Record<string, string>;
                const found = rows[query[`${kind}Id`]];

                return Http.response(found ?? null, found !== undefined ? 200 : 404);
            }
        }
        if (url.startsWith(`${base}/api/server.all`)) {
            return Http.response([{ serverId: 'srv_eu', name: 'eu-worker', ipAddress: '198.51.100.7' }]);
        }
        if (url.startsWith(`${base}/api/settings.getDokployVersion`)) {
            return Http.response(JSON.stringify('v0.31.6'));
        }

        return Http.response({ message: 'Not found' }, 404);
    });
}

function importsUrl(workspace: Workspace, suffix = ''): string {
    return `${workspace.url()}/imports${suffix}`;
}

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** POST with an uploaded file, as Laravel's post() pulls UploadedFile values out of the data. */
function postWithFile(user: User, url: string, data: Bag, file: ReturnType<ReturnType<typeof UploadedFile.fake>['createWithContent']>) {
    return actingAs(user).call('POST', url, data, {}, { file });
}

const exportFile = (name: string, content: string) => UploadedFile.fake().createWithContent(name, content);

async function previewRows(snapshot: Snapshot | Bag, workspace: Workspace, machine: Machine | null = null): Promise<Record<string, PreviewRow>> {
    const built = await new DokployPreview(snapshot, workspace, machine).build();

    return Object.fromEntries(built.rows.map((row) => [row.key, row]));
}

const soleImport = () => Import.query().sole();
const latestImport = async () => (await Import.query().latest('id').first())!;
const fresh = async (record: Import) => (await record.fresh())!;

async function sentences(): Promise<string[]> {
    const lines: string[] = [];
    for (const activity of await Activity.query().orderBy('id').get()) lines.push(await ActivityLine.sentence(activity));

    return lines;
}

/** An export of the given JSON, sealed with a passphrase the way Dokploy seals one. */
function sealDokployBundle(json: string, passphrase: string): string {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = Scrypt.derive(passphrase, salt, 32768, 8, 1, 32);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${DokployBundle.FORMAT}:1`));
    const data = Buffer.concat([cipher.update(gzipSync(json)), cipher.final()]);
    const tag = cipher.getAuthTag();

    return JSON.stringify({
        format: DokployBundle.FORMAT,
        formatVersion: 1,
        kdf: { salt: salt.toString('base64') },
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        data: data.toString('base64'),
    });
}

const forceImport = (attributes: Bag) => Import.query().forceCreate({ platform: 'dokploy', source: 'api', label: 'https://dokploy.example.com', ...attributes });

test('scrypt matches RFC 7914', () => {
    expect(Scrypt.derive('', '', 16, 1, 1, 64).toString('hex')).toBe(
        '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906',
    );
});

test('a Dokploy export opens with its passphrase and is turned down without it', async () => {
    expect(DokployBundle.looksLikeOne(dokployFixture())).toBe(true);
    expect(DokployBundle.looksLikeOne('{"format":"something-else"}')).toBe(false);

    await expect(DokployBundle.open(dokployFixture(), 'not the passphrase')).rejects.toThrow(ImportFailed);
    await expect(DokployBundle.open(dokployFixture(), 'not the passphrase')).rejects.toThrow('The passphrase is wrong, or the file was changed after it was exported.');

    const broken = JSON.parse(dokployFixture()) as Bag;
    broken.tag = Buffer.from('short').toString('base64');
    await expect(DokployBundle.open(JSON.stringify(broken), 'correct horse battery')).rejects.toThrow(ImportFailed);
    await expect(DokployBundle.open(JSON.stringify(broken), 'correct horse battery')).rejects.toThrow('That Dokploy export is damaged. Export the project again.');
    broken.formatVersion = 2;
    await expect(DokployBundle.open(JSON.stringify(broken), 'correct horse battery')).rejects.toThrow(ImportFailed);
    await expect(DokployBundle.open(JSON.stringify(broken), 'correct horse battery')).rejects.toThrow('That export comes from a newer Dokploy than ServerOS can read yet.');
});

test('an export file is read in the background into a preview of every service, without showing its secrets', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });

    const response = await postWithFile(
        owner,
        importsUrl(workspace),
        { source: 'file', passphrase: 'correct horse battery', machine: machine.id },
        exportFile('shop-2026-12-01.dokploy', dokployFixture()),
    );

    const record = await soleImport();
    response.assertRedirect(importsUrl(workspace, `/${record.id}`));
    expect(record.status).toBe(Import.READY);
    expect(record.source).toBe('file');
    expect(record.label).toBe('shop-2026-12-01.dokploy');
    expect(record.machine_id).toBe(machine.id);
    expect(record.credentials).toBeNull();
    expect(DokploySnapshot.count(record.snapshot!)).toBe(7);

    // Kept encrypted: no secret is readable in the table.
    const raw = JSON.stringify(await db().selectFrom('imports').selectAll().where('id', '=', record.id).executeTakeFirst());
    expect(raw).not.toContain('s3cret-db-pass');
    expect(raw).not.toContain('sk_live_project_secret');
    expect(raw).not.toContain('Storefront');

    const page = (await actingAs(owner).get(importsUrl(workspace, `/${record.id}`))).assertOk();
    page.assertInertia((p) =>
        p
            .component('workspace/ImportShow')
            .where('summary.status', 'ready')
            .where('preview.projects', 1)
            .where('preview.databases', 2)
            .where('preview.domains', 4)
            .where('preview.counts', { ready: 4, input: 2, skip: 1 })
            .where('preview.warnings.0', 'Backups, scheduled tasks, volume backups, deployments and the data in volumes and databases are not transferred.'),
    );
    const content = page.getContent();
    for (const secret of ['s3cret-db-pass', 'redis-secret', 'basic-auth-secret', 'compose-secret']) expect(content).not.toContain(secret);

    const rows = Object.fromEntries(((page.inertiaProps('preview') as { rows: PreviewRow[] }).rows ?? []).map((row) => [row.key, row]));
    expect(rows['application:app_store']).toMatchObject({
        name: 'Storefront',
        type: 'App',
        project: 'Shop',
        environment: 'production',
        from: 'acme/storefront @ main',
        target: 'storefront',
        state: 'input',
        domains: ['shop.example.com'],
    });
    expect(rows['application:app_store'].notes.map((note) => note.text)).toEqual([
        'Connect GitHub for acme so ServerOS can build it.',
        'Builds with Railpack instead of Nixpacks.',
        'Its bind mount of /srv/shop/uploads at /app/public/uploads doesn’t come along, so it starts without those files.',
        'Its file at /app/public/robots.txt doesn’t come along. Add it again after it moves.',
        'Preview deployments become this project’s previews.',
    ]);
    expect(rows['application:app_admin']).toMatchObject({ state: 'skip', from: 'acme/admin @ main' });
    expect(rows['application:app_admin'].notes[0]).toEqual({ tone: 'bad', text: 'Apps from Gitea can’t be imported yet.' });
    expect(rows['application:app_www']).toMatchObject({ state: 'ready', from: 'nginx:1.27-alpine', target: 'www' });
    expect(rows['application:app_www'].notes.map((note) => note.text)).toEqual([
        'Runs as one container instead of 2 replicas.',
        'Its open port 8080 isn’t opened on ServerOS. Apps in the project still reach it.',
        'Set up its redirects and basic auth again after it moves.',
    ]);
    expect(rows['compose:cmp_stats']).toMatchObject({ type: 'Compose', state: 'ready', from: 'Compose file in Dokploy', domains: ['stats.example.com'] });
    expect(rows['postgres:pg_shop']).toMatchObject({ type: 'PostgreSQL', from: 'postgres:16', target: 'shop-db', state: 'ready' });
    expect(rows['postgres:pg_shop'].notes.map((note) => note.text)).toEqual(['Its open port 5432 isn’t opened on ServerOS. Apps in the project still reach it.']);
    expect(rows['redis:rd_cache']).toMatchObject({ type: 'Redis', target: 'cache', state: 'ready' });
    // Two Storefronts: the second one gets a number.
    expect(rows['application:app_store_stg']).toMatchObject({ environment: 'staging', target: 'storefront-2', state: 'input' });

    expect(await sentences()).toEqual([`${owner.name} started an import from the Dokploy export shop-2026-12-01.dokploy`]);
});

test('an export with the wrong passphrase fails with a reason to fix', async () => {
    const workspace = await WorkspaceFactory.new().create();

    await postWithFile(await ownerOf(workspace), importsUrl(workspace), { source: 'file', passphrase: 'definitely not it' }, exportFile('shop.dokploy', dokployFixture()));

    const record = await soleImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error).toBe('The passphrase is wrong, or the file was changed after it was exported.');
    expect(record.error_field).toBe('passphrase');
    expect(record.credentials).toBeNull();
});

test('a file that isn’t an export, or a short passphrase, is turned down before anything is kept', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await postWithFile(owner, importsUrl(workspace), { source: 'file', passphrase: 'correct horse battery' }, exportFile('notes.json', '{"hello":"world"}'))).assertSessionHasErrors('file');
    (await postWithFile(owner, importsUrl(workspace), { source: 'file', passphrase: 'short' }, exportFile('shop.dokploy', dokployFixture()))).assertSessionHasErrors('passphrase');
    (await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'not an address at all', api_key: 'k' })).assertSessionHasErrors('url');

    expect(await Import.query().count()).toBe(0);
});

test('Dokploy is read through its API, service by service, and the key isn’t kept once it’s read', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });

    (
        await actingAs(await ownerOf(workspace)).post(importsUrl(workspace), {
            source: 'api',
            url: 'dokploy.example.com/api/',
            api_key: ' dk_good ',
            machine: machine.id,
        })
    ).assertRedirect();

    const record = await soleImport();
    expect(record.status).toBe(Import.READY);
    expect(record.label).toBe('https://dokploy.example.com');
    expect(record.version).toBe('v0.31.6');
    expect(record.credentials).toBeNull();
    expect((record.snapshot as unknown as Snapshot).projects[0].tags).toEqual([{ name: 'team:web', color: '#3b82f6' }]);
    // project.all leaves environments' env out; a service's row carries it.
    expect((record.snapshot as unknown as Snapshot).projects[0].environments[0].env).toBe('ENV_LEVEL=prod');

    Http.assertSent(
        (request) =>
            request.url() === 'https://dokploy.example.com/api/application.one?applicationId=app_store' &&
            request.method() === 'GET' &&
            JSON.stringify(request.header('x-api-key')) === JSON.stringify(['dk_good']),
    );
    Http.assertNotSent((request) => request.method() !== 'GET');

    let rows = await previewRows(record.snapshot!, workspace, machine);
    expect(rows['application:app_store']).toMatchObject({ state: 'input', from: 'acme/storefront @ main' });
    expect(rows['application:app_store'].notes[0]).toEqual({ tone: 'input', text: 'Connect GitHub for acme so ServerOS can build it.' });
    expect(rows['application:app_far']).toMatchObject({ state: 'input', server: 'eu-worker' });
    expect(rows['application:app_far'].notes[0].text).toBe('Runs on the Dokploy server eu-worker. Join it to ServerOS first.');
    expect(rows['postgres:pg_shop']).toMatchObject({ state: 'ready', target: 'shop-db' });

    // Once GitHub is connected for that owner and the server joins ServerOS, both can move.
    await GitHubInstallation.query().forceCreate({ workspace_id: workspace.id, installation_id: 1, account_login: 'Acme', account_type: 'Organization' });
    await MachineFactory.new().for(workspace).create({ name: 'eu-1', ip_address: '198.51.100.7' });
    rows = await previewRows(record.snapshot!, workspace, machine);
    expect(rows['application:app_store'].state).toBe('ready');
    expect(rows['application:app_far']).toMatchObject({ state: 'ready', server: 'eu-1' });
});

test('a key Dokploy turns down, or an address ServerOS won’t call, fails the import with the field to fix', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_wrong' });
    let record = await latestImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error_field).toBe('api_key');
    expect(record.error).toContain('Dokploy turned down that API key.');

    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.internal', api_key: 'dk_good' });
    record = await latestImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error_field).toBe('url');
    expect(record.error).toContain('ServerOS can’t reach dokploy.internal');
});

test('reading happens in the background, and the page waits for it', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' });

    const record = await soleImport();
    Queue.assertPushed(ReadImport, (job: ReadImport) => job.importId === record.id);
    (await actingAs(owner).get(importsUrl(workspace, `/${record.id}`))).assertInertia((p) => p.where('summary.status', 'reading').where('preview', null));
});

test('a domain another app on the machine serves needs freeing first, and names it would take get a number', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({ inventory: { services: [{ key: 'docker:5e6f', name: 'serveros-www-web-1', details: { compose_project: 'serveros-www', image: 'nginx' } }] } })
        .save();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'www',
        state: 'succeeded',
        finished_at: now(),
        command: { job: { type: 'deploy', service: 'www', image: 'nginx', domains: ['www.example.com'], port: 80 } },
    });

    const tree = await DokployBundle.open(dokployFixture(), 'correct horse battery');
    const rows = await previewRows(DokploySnapshot.make([tree]), workspace, machine);

    expect(rows['application:app_www']).toMatchObject({ state: 'input', target: 'www-2' });
    const texts = rows['application:app_www'].notes.map((note) => note.text);
    expect(texts).toContain('www.example.com is already served by www on this machine.');
    expect(texts).toContain('Named www-2, since that name is taken.');
});

test('a git address keeps its credentials out of the preview, and a cut-off import says so', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const services: Bag[] = [
        {
            kind: 'application',
            applicationId: 'app_git',
            environmentId: 'env',
            name: 'Api',
            appName: 'api-x1',
            sourceType: 'git',
            customGitUrl: 'https://deploy:ghp_SeCrEtToKeN@git.example.com/acme/api.git',
            customGitBranch: 'main',
        },
    ];
    for (let i = 0; i < DokploySnapshot.MAX_SERVICES + 2; i++) {
        services.push({ kind: 'redis', redisId: `rd_${i}`, environmentId: 'env', name: `Cache ${i}`, appName: `cache-${i}` });
    }
    const snapshot = DokploySnapshot.make([{ project: { projectId: 'p', name: 'Big' }, environments: [{ environmentId: 'env', name: 'production' }], services }]);
    const ssh = DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Ssh' },
            environments: [{ environmentId: 'env', name: 'production' }],
            services: [
                {
                    kind: 'application',
                    applicationId: 'app_ssh',
                    environmentId: 'env',
                    name: 'Api',
                    appName: 'api-x2',
                    sourceType: 'git',
                    customGitUrl: 'git@git.example.com:acme/api.git',
                    buildType: 'dockerfile',
                },
            ],
        },
    ]);
    matchArray((await new DokployPreview(ssh, workspace, null).build()).rows[0], {
        state: 'input',
        notes: [{ tone: 'input', text: 'Add a ServerOS deploy key to git@git.example.com:acme/api.git.' }],
    });

    const preview = await new DokployPreview(snapshot, workspace, null).build();
    expect(DokploySnapshot.count(snapshot)).toBe(DokploySnapshot.MAX_SERVICES);
    expect(preview.warnings).toEqual([
        'ServerOS reads 300 services at most, so 3 more aren’t shown here.',
        'A moved app runs next to Dokploy’s copy with the same env, so both copies use anything outside the machine at once: a managed database, a queue, S3, scheduled jobs, mail.',
    ]);
    expect(preview.rows[0].from).toBe('https://git.example.com/acme/api.git @ main');
    expect(preview.rows[0].state).toBe('ready');
    expect(preview.rows[0].notes[0]).toEqual({ tone: 'warn', text: 'If https://git.example.com/acme/api.git is private, add a ServerOS deploy key to it.' });
    expect(JSON.stringify(preview)).not.toContain('ghp_SeCrEtToKeN');

    const query = DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Q' },
            environments: [{ environmentId: 'env', name: 'production' }],
            services: [
                {
                    kind: 'application',
                    applicationId: 'app_q',
                    environmentId: 'env',
                    name: 'Api',
                    appName: 'api-x3',
                    sourceType: 'git',
                    buildType: 'dockerfile',
                    customGitUrl: 'https://git.example.com/acme/api.git?private_token=glpat-QueryToken#frag',
                },
            ],
        },
    ]);
    const row = (await new DokployPreview(query, workspace, null).build()).rows[0];
    expect(row.from).toBe('https://git.example.com/acme/api.git');
    expect(JSON.stringify(row)).not.toContain('glpat-QueryToken');
});

test('two services in one import with the same domain, and a GitHub app limited to chosen repositories, are called out', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await GitHubInstallation.query().forceCreate({ workspace_id: workspace.id, installation_id: 7, account_login: 'acme', account_type: 'Organization', repository_ids: [11] });
    const snapshot = DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Shop' },
            environments: [{ environmentId: 'env', name: 'production' }],
            services: [
                {
                    kind: 'application',
                    applicationId: 'web',
                    environmentId: 'env',
                    name: 'Web',
                    appName: 'web-1',
                    sourceType: 'github',
                    owner: 'acme',
                    repository: 'web',
                    buildType: 'dockerfile',
                    domains: [{ host: 'shop.example.com', path: '/', port: 3000 }],
                },
                {
                    kind: 'application',
                    applicationId: 'api',
                    environmentId: 'env',
                    name: 'Api',
                    appName: 'api-1',
                    sourceType: 'docker',
                    dockerImage: 'acme/api:1',
                    domains: [{ host: 'shop.example.com', path: '/api', port: 8080 }],
                },
            ],
        },
    ]);

    const rows = await previewRows(snapshot, workspace, null);
    matchArray(rows['application:web'], {
        state: 'ready',
        notes: [{ tone: 'warn', text: 'ServerOS’s GitHub app sees only chosen repositories of acme. Check acme/web is one of them.' }],
    });
    matchArray(rows['application:api'], {
        state: 'input',
        notes: [{ tone: 'input', text: 'shop.example.com is also used by web in this import. A domain goes to one app on a machine.' }],
    });
});

test('a turned-down import keeps its key and passphrase out of the session, and a read still running isn’t marked failed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_secret_key', machine: 999999 })).assertSessionHasErrors('machine');
    let old = testSession().getOldInput<Bag>();
    expect(old).toHaveProperty('url');
    expect(old).not.toHaveProperty('api_key');
    (await actingAs(owner).post(importsUrl(workspace), { source: 'file', passphrase: 'a passphrase that is long' })).assertSessionHasErrors('file');
    old = testSession().getOldInput<Bag>();
    expect(old).not.toHaveProperty('passphrase');

    const record = await forceImport({ workspace_id: workspace.id, status: Import.READING });
    await new ReadImport(record.id).failed();
    expect((await fresh(record)).status).toBe(Import.READING);
    travel(301).seconds();
    await new ReadImport(record.id).failed();
    const after = await fresh(record);
    expect(after.status).toBe(Import.FAILED);
    expect(after.error).toBe('Reading it took too long. Try again.');
    expect(after.credentials).toBeNull();
});

test('only workspace admins can import, and only in their own workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const record = await forceImport({ workspace_id: workspace.id, status: Import.FAILED });

    (await actingAs(member).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'k' })).assertForbidden();
    (await actingAs(member).get(importsUrl(workspace, `/${record.id}`))).assertForbidden();
    (await actingAs(member).delete(importsUrl(workspace, `/${record.id}`))).assertForbidden();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).get(importsUrl(other, `/${record.id}`))).assertNotFound();
    (await actingAs(await ownerOf(other)).delete(importsUrl(other, `/${record.id}`))).assertNotFound();

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    (await actingAs(admin).get(importsUrl(workspace, `/${record.id}`))).assertOk();
});

test('an import can change where it moves to, and be discarded', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const elsewhere = await MachineFactory.new().create();
    const record = await forceImport({ workspace_id: workspace.id, status: Import.READY, credentials: { url: 'https://dokploy.example.com', key: 'k' } });

    (await actingAs(owner).patch(importsUrl(workspace, `/${record.id}`), { machine: elsewhere.id })).assertSessionHasErrors('machine');
    (await actingAs(owner).patch(importsUrl(workspace, `/${record.id}`), { machine: machine.id })).assertSessionHasNoErrors();
    expect((await fresh(record)).machine_id).toBe(machine.id);

    (await actingAs(owner).patch(importsUrl(workspace, `/${record.id}`), { machine: null })).assertSessionHasNoErrors();
    (await actingAs(owner).delete(importsUrl(workspace, `/${record.id}`))).assertRedirect(`${workspace.url()}/projects`);
    expect(await Import.query().count()).toBe(0);
    expect(await sentences()).toEqual([
        `${owner.name} chose the machine for the import from https://dokploy.example.com (web-1)`,
        `${owner.name} cleared the machine for the import from https://dokploy.example.com`,
        `${owner.name} discarded the import from https://dokploy.example.com`,
    ]);
});

test('a machine running Dokploy offers the import, and the dialog picks it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const dokploy = await MachineFactory.new().for(workspace).create({ name: 'old-box' });
    await dokploy
        .forceFill({ inventory: { services: [{ key: 'docker:9f1c', name: 'dokploy.1.x8f7c6v5b4', manager: 'docker', details: { image: 'dokploy/dokploy:v0.31.6' } }] } })
        .save();
    const plain = await MachineFactory.new().for(workspace).create({ name: 'new-box' });
    await plain.forceFill({ inventory: { services: [{ key: 'docker:1a2b', name: 'web', details: { image: 'nginx:1.27' } }] } }).save();

    (await actingAs(owner).get(`${workspace.url()}/machines/${dokploy.id}`)).assertInertia((p) => p.where('importPlatform', 'dokploy'));
    (await actingAs(owner).get(`${workspace.url()}/machines/${plain.id}`)).assertInertia((p) => p.where('importPlatform', null));

    (await actingAs(owner).get(`${workspace.url()}/projects`)).assertInertia((page) => page.missing('importSetup'));
    (await reloadOnly(owner, `${workspace.url()}/projects`, 'workspace/Projects', 'importSetup')).assertInertia((reload) =>
        reload
            .where('importSetup.machines', [
                { id: plain.id, name: 'new-box', platform: null },
                { id: dokploy.id, name: 'old-box', platform: 'dokploy' },
            ])
            .where('importSetup.imports', []),
    );

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    (await actingAs(member).get(`${workspace.url()}/machines/${dokploy.id}`)).assertInertia((p) => p.where('importPlatform', null));
});

test('a key, an export or a passphrase isn’t kept after a read that failed either', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_bad' })).assertRedirect();
    const record = await soleImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.credentials).toBeNull();
});

test('reads that stopped without saying so fail and drop what they were read with, and imports go after a week', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const make = (status: string, credentials: Bag = {}) =>
        Import.query().forceCreate({
            workspace_id: workspace.id,
            platform: 'dokploy',
            source: 'file',
            label: 'shop.dokploy',
            status,
            credentials: Object.keys(credentials).length > 0 ? credentials : null,
        });

    travel(-8).days();
    const old = await make(Import.READY);
    travelBack();
    travel(-11).minutes();
    const stopped = await make(Import.READING, { bundle: 'export', passphrase: 'a long passphrase' });
    travelBack();
    const reading = await make(Import.READING, { bundle: 'export', passphrase: 'a long passphrase' });
    const recent = await make(Import.READY);
    // One whose services moved stays, however old.
    travel(-30).days();
    const moved = await make(Import.READY);
    await ImportItem.query().forceCreate({ import_id: moved.id, key: 'redis:r1', service: 'cache', state: ImportItem.DONE });
    travelBack();

    await artisan('imports:tidy').assertSuccessful();

    expect(await Import.query().find(old.id)).toBeNull();
    const stoppedNow = await fresh(stopped);
    expect(stoppedNow.status).toBe(Import.FAILED);
    expect(stoppedNow.credentials).toBeNull();
    expect(stoppedNow.error).toBe('Reading it took too long. Try again.');
    const readingNow = await fresh(reading);
    expect(readingNow.status).toBe(Import.READING);
    expect(readingNow.credentials).not.toBeNull();
    expect(await recent.fresh()).not.toBeNull();
    expect(await moved.fresh()).not.toBeNull();
});

test('a read that’s too large is turned down: an export that opens up too far, an answer, or what it would keep', async () => {
    // An export that opens up to more than ServerOS reads: anyone can make one, since they pick the passphrase.
    const bundle = sealDokployBundle(JSON.stringify({ project: { name: 'a'.repeat(DokployBundle.MAX_BYTES) }, environments: [], services: [] }), 'a passphrase that is long');
    const opening = DokployBundle.open(bundle, 'a passphrase that is long');
    await expect(opening).rejects.toThrow(ImportFailed);
    await expect(opening).rejects.toThrow('That export opens up to more than ServerOS reads. Export one project at a time.');

    // An answer from Dokploy larger than any it gives.
    fakeDokployApi(undefined, { app_store: 'A=1\n'.repeat(Math.trunc(DokployApi.MAX_RESPONSE_BYTES / 4) + 10) });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    (await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' })).assertRedirect();
    let record = await soleImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error).toBe('Dokploy’s answer for application.one was larger than ServerOS reads. Export the project from Dokploy and import the file instead.');

    // Answers each small enough, which together come to more than an import keeps.
    await Import.query().delete();
    Http.swap(new HttpFactory());
    const big = 'B'.repeat(Math.trunc(DokploySnapshot.MAX_BYTES / 3) + 1000);
    fakeDokployApi(undefined, { app_store: big, app_far: big, pg_shop: big });
    (await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' })).assertRedirect();
    record = await soleImport();
    expect(record.status).toBe(Import.FAILED);
    expect(record.error).toBe('That’s more than ServerOS keeps in one import. Export one project from Dokploy and import the file instead.');
});

test('a workspace reads one import at a time', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await forceImport({ workspace_id: workspace.id, status: Import.READING });

    (await actingAs(await ownerOf(workspace)).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' })).assertSessionHasErrors({
        source: 'An import is still being read. Wait for it to finish, then start another.',
    });
    expect(await Import.query().count()).toBe(1);
});

test('changing where an import moves to needs an admin of its own workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const record = await forceImport({ workspace_id: workspace.id, status: Import.READY });

    (await actingAs(member).patch(importsUrl(workspace, `/${record.id}`), { machine: machine.id })).assertForbidden();
    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).patch(importsUrl(other, `/${record.id}`), { machine: null })).assertNotFound();
    expect((await fresh(record)).machine_id).toBeNull();
});

test('an import is read again with a new key, showing what changed in Dokploy, and the key isn’t kept', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' });
    const record = await soleImport();
    expect(JSON.stringify(record.snapshot)).not.toContain('CHANGED_IN_DOKPLOY');

    // Changed in Dokploy since.
    Http.swap(new HttpFactory());
    fakeDokployApi(undefined, { app_store: 'CHANGED_IN_DOKPLOY=1' });
    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: ' dk_good ' })).assertSessionHasNoErrors();

    const after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.credentials).toBeNull();
    expect(after.error).toBeNull();
    expect(JSON.stringify(after.snapshot)).toContain('CHANGED_IN_DOKPLOY');
    expect(await Import.query().count()).toBe(1);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.read').sole())).toContain('read the import again from Dokploy at https://dokploy.example.com');
    Http.assertSent(
        (request) => request.url().startsWith('https://dokploy.example.com/api/') && JSON.stringify(request.header('x-api-key')) === JSON.stringify(['dk_good']),
    );
});

test('a read again that fails keeps what it read before, and says why', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_good' });
    const record = await soleImport();
    const before = record.snapshot;

    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_wrong' })).assertSessionHasNoErrors();
    const after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.snapshot).toEqual(before);
    expect(after.credentials).toBeNull();
    expect(after.error_field).toBe('api_key');
    expect(after.error).toContain('Dokploy turned down that API key.');
    (await actingAs(owner).get(importsUrl(workspace, `/${record.id}`))).assertInertia((p) =>
        p
            .where('summary.status', 'ready')
            .where('summary.error', (e: unknown) => String(e ?? '').includes('Dokploy turned down that API key.'))
            .whereNot('preview', null),
    );

    // A good key reads it, and the note goes.
    await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' });
    const read = await fresh(record);
    expect(read.status).toBe(Import.READY);
    expect(read.error).toBeNull();
    expect(read.error_field).toBeNull();
});

test('an import read from an export is read again from a new export', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await postWithFile(owner, importsUrl(workspace), { source: 'file', passphrase: 'correct horse battery' }, exportFile('shop.dokploy', dokployFixture()));
    const record = await soleImport();
    await record.forceFill({ snapshot: DokploySnapshot.make([]) }).save();

    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' })).assertSessionHasErrors(['file', 'passphrase']);
    (await postWithFile(owner, importsUrl(workspace, `/${record.id}/read`), { passphrase: 'correct horse battery' }, exportFile('notes.txt', 'not an export'))).assertSessionHasErrors('file');
    (await postWithFile(owner, importsUrl(workspace, `/${record.id}/read`), { passphrase: 'correct horse battery' }, exportFile('shop.dokploy', dokployFixture()))).assertSessionHasNoErrors();

    const after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.credentials).toBeNull();
    expect(DokploySnapshot.count(after.snapshot!)).toBeGreaterThan(0);
});

test('reading again needs an admin of its own workspace, and one read at a time', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const record = await forceImport({ workspace_id: workspace.id, status: Import.READY, snapshot: DokploySnapshot.make([]) });
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const other = await WorkspaceFactory.new().create();

    (await actingAs(member).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' })).assertForbidden();
    (await actingAs(await ownerOf(other)).post(importsUrl(other, `/${record.id}/read`), { api_key: 'dk_good' })).assertNotFound();
    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), {})).assertSessionHasErrors('api_key');

    await forceImport({ workspace_id: workspace.id, label: 'https://other.example.com', status: Import.READING });
    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' })).assertSessionHasErrors({
        import: 'An import is still being read. Wait for it to finish, then start another.',
    });
    Queue.assertNothingPushed();
    const after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.credentials).toBeNull();
});

test('a read again that stops without saying so goes back to what it read before', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const snapshot = DokploySnapshot.make([]);
    const make = () =>
        forceImport({ workspace_id: workspace.id, status: Import.READING, snapshot, credentials: { url: 'https://dokploy.example.com', key: 'dk_good' } });
    travel(-11).minutes();
    const stopped = await make();
    travelBack();
    travel(-6).minutes();
    const timedOut = await make();
    travelBack();

    await new ReadImport(timedOut.id).failed();
    await artisan('imports:tidy').assertSuccessful();

    for (const record of [stopped, timedOut]) {
        const after = await fresh(record);
        expect(after.status).toBe(Import.READY);
        expect(after.snapshot).toEqual(snapshot);
        expect(after.credentials).toBeNull();
        expect(after.error).toBe('Reading it took too long. Try again.');
    }
});

test('a read again of an import made long ago counts as reading from when it started', async () => {
    Queue.fake();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    travel(-1).days();
    const record = await forceImport({ workspace_id: workspace.id, status: Import.READY, snapshot: DokploySnapshot.make([]), read_at: now() });
    travelBack();

    (await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' })).assertSessionHasNoErrors();
    await artisan('imports:tidy').assertSuccessful();
    await new ReadImport(record.id).failed();

    const after = await fresh(record);
    expect(after.status).toBe(Import.READING);
    expect(after.credentials).not.toBeNull();
    expect(await Imports.reading(workspace)).toBe(true);
    // Nor can its machine change under it.
    (await actingAs(owner).patch(importsUrl(workspace, `/${record.id}`), { machine: null })).assertSessionHasErrors({ machine: 'Wait until it’s read, then change it.' });
});

test('a read that finished isn’t marked stopped by a late word that it took too long', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const record = await forceImport({ workspace_id: workspace.id, status: Import.READING });
    const seen = await Import.query().findOrFail(record.id);
    // The read finishes after the late word loaded the row.
    await (await Import.query().findOrFail(record.id)).forceFill({ status: Import.READY, snapshot: DokploySnapshot.make([]) }).save();

    await ReadImport.stop(seen, 'Reading it took too long. Try again.');

    const after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.error).toBeNull();
});

test('an export of another project doesn’t take an import’s place, and a wrong passphrase keeps what it read', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        platform: 'dokploy',
        source: 'file',
        label: 'blog.dokploy',
        status: Import.READY,
        snapshot: DokploySnapshot.make([{ project: { projectId: 'prj_blog', name: 'Blog' }, environments: [], services: [] }]),
    });
    const before = record.snapshot;

    (await postWithFile(owner, importsUrl(workspace, `/${record.id}/read`), { passphrase: 'correct horse battery' }, exportFile('shop.dokploy', dokployFixture()))).assertSessionHasNoErrors();
    let after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.snapshot).toEqual(before);
    expect(after.error_field).toBe('file');
    expect(after.error).toBe('That export is of another project. Export the same project from Dokploy, then read it again.');

    await postWithFile(owner, importsUrl(workspace, `/${record.id}/read`), { passphrase: 'not the right passphrase' }, exportFile('blog.dokploy', dokployFixture()));
    after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.snapshot).toEqual(before);
    expect(after.error_field).toBe('passphrase');
});

test('an import that couldn’t be read, read again without luck, stays failed', async () => {
    fakeDokployApi();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(importsUrl(workspace), { source: 'api', url: 'https://dokploy.example.com', api_key: 'dk_wrong' });
    const record = await soleImport();
    expect(record.status).toBe(Import.FAILED);

    await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_still_wrong' });
    let after = await fresh(record);
    expect(after.status).toBe(Import.FAILED);
    expect(after.snapshot).toBeNull();
    expect(after.error_field).toBe('api_key');

    await actingAs(owner).post(importsUrl(workspace, `/${record.id}/read`), { api_key: 'dk_good' });
    after = await fresh(record);
    expect(after.status).toBe(Import.READY);
    expect(after.error).toBeNull();
});

test('an address too long to keep isn’t read, and a week counts from the last read', async () => {
    const workspace = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(workspace)).post(importsUrl(workspace), { source: 'api', url: `https://dokploy.example.com/${'a'.repeat(300)}`, api_key: 'dk_good' })).assertSessionHasErrors({
        url: 'That address is too long. Use the one Dokploy opens at, like https://dokploy.example.com.',
    });
    expect(await Import.query().count()).toBe(0);

    travel(-8).days();
    const readAgain = await forceImport({ workspace_id: workspace.id, status: Import.READY });
    const old = await forceImport({ workspace_id: workspace.id, status: Import.READY, read_at: now() });
    travelBack();
    await readAgain.forceFill({ read_at: now().subDay() }).save();

    await artisan('imports:tidy').assertSuccessful();
    expect(await Import.query().find(readAgain.id)).not.toBeNull();
    expect(await Import.query().find(old.id)).toBeNull();
});
