/** tests/Feature/DokployMoveTest.php */
import { randomUUID } from 'node:crypto';
import yaml from 'js-yaml';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Factory as HttpFactory, Http, type Request as HttpRequest } from '@/server/httpClient';
import { MoveImport } from '@/server/jobs/MoveImport';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DokployMove } from '@/server/support/Imports/Dokploy/DokployMove';
import type { PreviewRow } from '@/server/support/Imports/Dokploy/DokployPreview';
import { DokploySnapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { Imports } from '@/server/support/Imports/Imports';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray, mcpCall, mcpKey, pestTest, travel } from '@tests/harness';
import { ownerOf } from './Projects.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const MOVE_COMMIT = 'abcdef0123456789abcdef0123456789abcdef01';

function fakeGateway(branchExists = true): void {
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/storefront/commits/*': branchExists ? Http.response({ sha: MOVE_COMMIT }) : Http.response({ message: 'Not Found' }, 404),
        'api.github.com/*': Http.response({ message: 'Not Found' }, 404),
    });
}

/** @return [workspace, machine] */
async function moveMachine(branchExists = true): Promise<[Workspace, Machine]> {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    fakeGateway(branchExists);

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'old-box', ip_address: '203.0.113.7' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.53',
            facts: {
                docker_version: '28.5.0',
                interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }],
            },
        })
        .save();

    return [workspace, machine];
}

const COMPOSE = `services:
  web:
    image: nginx:1.27-alpine
    labels:
      - traefik.enable=true
      - traefik.http.routers.edge.rule=Host(\`edge.shop.test\`)
      - com.example.keep=yes
    networks:
      - dokploy-network
  cache:
    image: redis:7
    deploy:
      replicas: 2
networks:
  dokploy-network:
    external: true`;

/** A read import of a Dokploy project with a database, apps from an image, GitHub, Gitea, and a Compose file. */
async function movableImport(workspace: Workspace, machine: Machine): Promise<Import> {
    await GitHubInstallation.query().forceCreate({
        workspace_id: workspace.id,
        installation_id: 42,
        account_login: 'acme',
        account_type: 'Organization',
    });
    const snapshot = DokploySnapshot.make([
        {
            project: {
                projectId: 'prj_shop',
                name: 'Shop',
                env: 'SHARED_SECRET=from-project',
            },
            tags: [{ name: 'team:web', color: '#3b82f6' }],
            environments: [
                {
                    environmentId: 'env_prod',
                    name: 'production',
                    env: 'LEVEL=prod',
                },
                { environmentId: 'env_stg', name: 'staging', env: '' },
                { environmentId: 'env_review', name: 'review', env: '' },
            ],
            services: [
                {
                    kind: 'application',
                    applicationId: 'app_store',
                    environmentId: 'env_prod',
                    name: 'storefront',
                    appName: 'shop-storefront-6caklr',
                    sourceType: 'github',
                    owner: 'acme',
                    repository: 'storefront',
                    branch: 'main',
                    buildType: 'nixpacks',
                    env: 'DATABASE_URL=postgres://shop:pg-secret@shop-db-k2j8x1:5432/shop\nDB_HOST=shop-db-k2j8x1\nSHARED=${{project.SHARED_SECRET}}\nLEVEL=${{environment.LEVEL}}',
                    domains: [{ host: 'app.shop.test', path: '/', port: 3000 }],
                    mounts: [
                        {
                            type: 'volume',
                            volumeName: 'shop-uploads',
                            mountPath: '/app/uploads',
                        },
                    ],
                },
                {
                    kind: 'application',
                    applicationId: 'app_www',
                    environmentId: 'env_stg',
                    name: 'web',
                    appName: 'shop-web-w4prli',
                    sourceType: 'docker',
                    dockerImage: 'nginx:1.27-alpine',
                    env: '',
                    domains: [{ host: 'staging.shop.test', port: 80 }],
                },
                {
                    kind: 'application',
                    applicationId: 'app_admin',
                    environmentId: 'env_review',
                    name: 'admin',
                    appName: 'shop-admin-a1',
                    sourceType: 'gitea',
                    giteaOwner: 'acme',
                    giteaRepository: 'admin',
                },
                {
                    kind: 'compose',
                    composeId: 'cmp_edge',
                    environmentId: 'env_prod',
                    name: 'edge',
                    appName: 'shop-edge-pmc7rq',
                    sourceType: 'raw',
                    composeType: 'docker-compose',
                    composeFile: COMPOSE,
                    env: 'EDGE=1',
                },
                {
                    kind: 'postgres',
                    postgresId: 'pg_shop',
                    environmentId: 'env_prod',
                    name: 'shop-db',
                    appName: 'shop-db-k2j8x1',
                    databaseName: 'shop',
                    databaseUser: 'shop',
                    databasePassword: 'pg-secret',
                    dockerImage: 'postgres:16',
                },
            ],
        },
    ]);

    return Import.query().forceCreate({
        workspace_id: workspace.id,
        user_id: workspace.owner_id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot,
    });
}

/** The deploy jobs sent to the gateway, in order. */
function movedDeploys(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => (JSON.parse(request.body()) as Bag).command?.job ?? null)
        .filter((job): job is Bag => job !== null && typeof job === 'object' && job.type === 'deploy');
}

const services = (): string[] => movedDeploys().map((job) => job.service as string);
const deployOf = (service: string): Bag | undefined => movedDeploys().find((job) => job.service === service);
const moveUrl = (workspace: Workspace, record: Import): string => `${workspace.url()}/imports/${record.id}/move`;
const pageUrl = (workspace: Workspace, record: Import): string => `${workspace.url()}/imports/${record.id}`;
const snapshotOf = async (record: Import): Promise<Bag> => structuredClone((await record.fresh())!.snapshot) as Bag;
const saveSnapshot = async (record: Import, snapshot: Bag): Promise<void> => {
    await record.forceFill({ snapshot }).save();
};
const itemsBy = async (record: Import, column: 'service' | 'key'): Promise<Record<string, ImportItem>> =>
    Object.fromEntries(((await record.items().whereNotNull('daemon_job_id').get()) as ImportItem[]).map((item) => [item[column] as string, item]));
const finish = async (id: string | null, attributes: Bag): Promise<DaemonJob> => {
    const job = await DaemonJob.query().findOrFail(id);
    await job.forceFill({ finished_at: now(), ...attributes }).save();

    return job;
};
const nodeNames = async (project: Project): Promise<string[]> => (await project.nodes().pluck('name')) as string[];
const previewRow = async (record: Import, key: string): Promise<PreviewRow | undefined> => (await Imports.preview((await record.fresh())!))?.rows.find((row) => row.key === key);
const servicesOf = (snapshot: Bag, environment: number): Bag[] => snapshot.projects[0].environments[environment].services as Bag[];
const onlyGateway = (extra: Bag = {}): void => {
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        ...extra,
    });
};

test('moving makes the projects and deploys each ready service next to Dokploy, database first, without domains', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    const project = await Project.query().sole();
    expect(project.name).toBe('Shop');
    expect(((await project.tags().get()) as Tag[]).map((tag) => tag.name)).toEqual(['team:web']);
    // Every environment comes along, even one with nothing ready to move yet.
    expect(await project.environments().orderBy('position').pluck('name')).toEqual(['Production', 'staging', 'review']);

    const deploys = Object.fromEntries(movedDeploys().map((job) => [job.service as string, job]));
    expect(Object.keys(deploys)).toEqual(['shop-db', 'storefront', 'edge', 'web']);
    expect(Object.values(deploys).every((job) => (job.domains ?? []).length === 0)).toBe(true);

    // The database keeps Dokploy's credentials, so the data that moves later still matches.
    matchArray(deploys['shop-db'].env, {
        POSTGRES_USER: 'shop',
        POSTGRES_PASSWORD: 'pg-secret',
        POSTGRES_DB: 'shop',
    });

    // The app is built from its GitHub branch, with Railpack, and pointed at the moved database.
    const store = deploys.storefront;
    expect(store.repo).toBe('https://github.com/acme/storefront.git');
    expect(store.commit).toBe(MOVE_COMMIT);
    expect(store.build.method).toBe('railpack');
    expect(store.volumes).toEqual([{ name: 'app-uploads', path: '/app/uploads' }]);
    matchArray(store.env, {
        DATABASE_URL: `postgres://shop:pg-secret@172.17.0.1:${deploys['shop-db'].port}/shop`,
        DB_HOST: '172.17.0.1',
        SHARED: 'from-project',
        LEVEL: 'prod',
    });

    // The Compose file loses what Dokploy added to it.
    const compose = yaml.load(deploys.edge.files['compose.yaml']) as Bag;
    expect(compose.services.web.labels).toEqual(['com.example.keep=yes']);
    expect(compose.services.web).not.toHaveProperty('networks');
    expect(compose.services.cache).not.toHaveProperty('deploy');
    expect(compose).not.toHaveProperty('networks');
    expect(deploys.edge.env).toEqual({ EDGE: '1' });

    expect(deploys.web.build.image).toBe('nginx:1.27-alpine');

    // Each service is on its project, in its environment, and tracked.
    const nodes = (await project.nodes().with('environment').get()) as ProjectNode[];
    const shown: Record<string, unknown[]> = {};
    for (const node of [...nodes].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        shown[node.name] = [node.kind, node.template, (await node.related<ProjectEnvironment>('environment')).name];
    }
    expect(shown).toEqual({
        edge: ['app', null, 'Production'],
        'shop-db': ['database', 'postgres', 'Production'],
        storefront: ['app', null, 'Production'],
        web: ['app', null, 'staging'],
    });
    const moves = await Imports.moves(record);
    expect([...new Set(Object.values(moves).map((move) => move.state))]).toEqual([ImportItem.DEPLOYING]);
    expect(Object.keys(moves)).not.toContain('application:app_admin');
    expect(moves['postgres:pg_shop'].project).toBe(project.uid);

    // The preview doesn't count the import's own new apps as taken.
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:1',
                        name: 'serveros-storefront-1',
                        details: { compose_project: 'serveros-storefront' },
                    },
                ],
            },
        })
        .save();
    const row = (await previewRow(record, 'application:app_store'))!;
    expect(row.target).toBe('storefront');
    expect(row.notes.map((note) => note.text)).not.toContain('Named storefront-2, since that name is taken.');

    expect((await Activity.query().where('action', 'import.move').sole()).subject).toBe('https://dokploy.example.com');
    expect(await ActivityLine.sentence((await Activity.query().where('action', 'import.service').orderBy('id').first())!)).toBe(
        `${owner.name} started moving shop-db from Dokploy, as shop-db in Shop on old-box`,
    );
});

test('a finished deploy marks its service moved, and a failed one is taken off the project and tried again on the next run', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));

    const items = await itemsBy(record, 'service');
    await Imports.jobFinished(await finish(items['shop-db'].daemon_job_id, { state: 'succeeded' }));
    await Imports.jobFinished(
        await finish(items.web.daemon_job_id, {
            state: 'failed',
            error: {
                phase: 'health',
                message: 'health check failed: returned HTTP 502',
            },
        }),
    );

    const moves = await Imports.moves(record);
    expect(moves['postgres:pg_shop'].state).toBe(ImportItem.DONE);
    matchArray(moves['application:app_www'], {
        state: ImportItem.FAILED,
        error: 'health check failed: returned HTTP 502',
    });
    expect(await nodeNames(await Project.query().sole())).not.toContain('web');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.failed').sole())).toContain('couldn’t move web from Dokploy');

    // Moving again deploys only what failed.
    onlyGateway({ 'api.github.com/*': Http.response({ sha: MOVE_COMMIT }) });
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect(services()).toEqual(['web']);
    expect((await Imports.moves((await record.fresh())!))['application:app_www'].state).toBe(ImportItem.DEPLOYING);
    expect(await Project.query().count()).toBe(1);
    expect(await (await Project.query().sole()).nodes().where('name', 'web').count()).toBe(1);
});

test('a service that can’t be deployed fails on its own, and the rest still move', async () => {
    const [workspace, machine] = await moveMachine(false);
    const record = await movableImport(workspace, machine);

    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));

    const moves = await Imports.moves(record);
    expect(moves['application:app_store'].state).toBe(ImportItem.FAILED);
    expect(moves['application:app_store'].error).toContain('Couldn’t find main in acme/storefront');
    expect(services()).toEqual(['shop-db', 'edge', 'web']);
});

test('once services move, the import keeps its machine, and long environment names fit', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const snapshot = await snapshotOf(record);
    snapshot.projects[0].environments[1].name = 'staging-'.repeat(8);
    await saveSnapshot(record, snapshot);
    const other = await MachineFactory.new().for(workspace).create({ name: 'new-box' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect(await (await Project.query().sole()).environments().pluck('name')).toContain('staging-'.repeat(8).slice(0, 40));

    (
        await actingAs(owner).patch(pageUrl(workspace, record), {
            machine: other.id,
        })
    ).assertSessionHasErrors('machine');
    expect((await record.fresh())!.machine_id).toBe(machine.id);
});

test('moving needs an admin, a read import and a machine', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const owner = await ownerOf(workspace);

    (await actingAs(member).post(moveUrl(workspace, record))).assertForbidden();
    await record.forceFill({ machine_id: null }).save();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasErrors('machine');
    await record.forceFill({ machine_id: machine.id, status: Import.READING }).save();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasErrors('import');

    expect(movedDeploys()).toEqual([]);
    expect(await Project.query().count()).toBe(0);
});

test('a database tried again keeps the port the apps moved with it were pointed at', async () => {
    const [workspace, machine] = await moveMachine();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'other-db',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'other-db', port: 5432 } },
    });
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));

    expect(deployOf('shop-db')!.port).toBe(5433);
    expect(deployOf('storefront')!.env.DATABASE_URL).toContain('@172.17.0.1:5433/');

    const id = (await record.items().where('service', 'shop-db').value('daemon_job_id')) as string;
    await Imports.jobFinished(
        await finish(id, {
            state: 'failed',
            error: { message: 'pull failed' },
        }),
    );

    onlyGateway();
    await actingAs(owner).post(moveUrl(workspace, record));
    expect(deployOf('shop-db')!.port).toBe(5433);
});

test('a database stays off the ports Dokploy publishes and what the machine says listens', async () => {
    const [workspace, machine] = await moveMachine();
    await machine
        .forceFill({
            inventory: {
                listeners: [
                    {
                        proto: 'tcp',
                        address: '0.0.0.0',
                        port: 5433,
                        exe: '/usr/bin/something',
                    },
                ],
                services: [],
            },
        })
        .save();
    const record = await movableImport(workspace, machine);
    const snapshot = await snapshotOf(record);
    for (const service of servicesOf(snapshot, 0)) {
        // Dokploy's own copy of it is open on 5432.
        if (service.kind === 'postgres') service.externalPort = 5432;
    }
    await saveSnapshot(record, snapshot);

    (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    expect(deployOf('shop-db')!.port).toBe(5434);
    expect(deployOf('storefront')!.env.DATABASE_URL).toContain('@172.17.0.1:5434/');
});

test('a database whose port was taken is tried again on another, and the apps moved with it say so', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));
    expect(deployOf('shop-db')!.port).toBe(5432);

    const items = await itemsBy(record, 'service');
    await Imports.jobFinished(await finish(items.storefront.daemon_job_id, { state: 'succeeded' }));
    await Imports.jobFinished(
        await finish(items['shop-db'].daemon_job_id, {
            state: 'failed',
            error: {
                phase: 'start',
                message: 'compose up failed',
                output_tail: ['Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:5432 failed: port is already allocated'],
            },
        }),
    );

    onlyGateway();
    await actingAs(owner).post(moveUrl(workspace, record));

    expect(deployOf('shop-db')!.port).toBe(5433);
    const moves = await Imports.moves(record);
    matchArray(moves['application:app_store'], {
        state: ImportItem.DONE,
        error: 'shop-db is on port 5433 now, after this app moved with 5432 in its env. Change it there and deploy the app again.',
    });
    // An app that wasn't moved with it says nothing.
    expect(moves['application:app_www'].error).toBeNull();
});

test('a move stops between services when its time is up, and one move runs at a time', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);

    const result = await DokployMove.make().run(record, owner, Date.now() / 1000 - 1);
    expect(result).toEqual({ started: 0, more: true });
    expect(await Project.query().count()).toBe(1);
    expect(movedDeploys()).toEqual([]);

    const lock = Cache.lock(`import-move:${record.id}`, 60);
    await lock.get();
    await new MoveImport(record.id, workspace.owner_id, true).handle();
    expect(movedDeploys()).toEqual([]);
    await lock.release();

    await new MoveImport(record.id, workspace.owner_id, true).handle();
    expect(services()).toEqual(['shop-db', 'storefront', 'edge', 'web']);
});

test('a Move while the import is already moving, or queued to, is refused and says so', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    const move = () => actingAs(owner).post(moveUrl(workspace, record));

    // An agent's run holds the import's lock.
    const running = Cache.lock(`import-move:${record.id}`, 90);
    await running.get();
    (await move()).assertSessionHasErrors({
        import: 'It’s already moving. Move it again once that’s done.',
    });
    expect(movedDeploys()).toEqual([]);
    expect(await Activity.query().where('action', 'import.move').count()).toBe(0);
    await running.release();

    // A move that's queued holds it until it runs.
    Queue.fake();
    (await move()).assertSessionHasNoErrors();
    (await move()).assertSessionHasErrors({
        import: 'It’s already moving. Move it again once that’s done.',
    });
    Queue.assertPushed(MoveImport, 1);
    const queued = Queue.pushed(MoveImport)[0];

    // It runs, and lets go when it's done.
    await queued.handle();
    expect(services()).toEqual(['shop-db', 'storefront', 'edge', 'web']);
    (await move()).assertSessionHasNoErrors();
    Queue.assertPushed(MoveImport, 2);
});

test('an import says it’s moving from when its move is queued until its last run ends, so the page keeps looking', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    const page = async () => (await actingAs(owner).get(pageUrl(workspace, record))).assertOk();
    expect((await Imports.present(record)).moving).toBe(false);

    // Queued, with no worker on it yet: no service is deploying, but it's moving.
    Queue.fake();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    (await page()).assertInertia((p) => p.where('summary.moving', true).where('moves', {}));
    expect(((await mcpCall(workspace, await mcpKey(workspace), 'get_import', { import: record.id })).data as Bag).import.moving).toBe(true);

    // Its run is over: its services' deploys say how it's going from here.
    const pushed = Queue.pushed(MoveImport);
    expect(pushed).toHaveLength(1);
    await pushed[0].handle();
    (await page()).assertInertia((p) => p.where('summary.moving', false).where('moves.postgres:pg_shop.state', ImportItem.DEPLOYING));
});

test('a service tried again never takes the name another service of the import moved to', async () => {
    const [workspace, machine] = await moveMachine();
    // Two databases that both become "db".
    const snapshot = DokploySnapshot.make([
        {
            project: { projectId: 'p', name: 'Shop' },
            environments: [
                { environmentId: 'e1', name: 'production' },
                { environmentId: 'e2', name: 'staging' },
            ],
            services: [
                {
                    kind: 'postgres',
                    postgresId: 'pg1',
                    environmentId: 'e1',
                    name: 'db',
                    appName: 'db-a1',
                    databaseName: 'a',
                    databaseUser: 'a',
                    databasePassword: 'pw-a',
                },
                {
                    kind: 'postgres',
                    postgresId: 'pg2',
                    environmentId: 'e2',
                    name: 'db',
                    appName: 'db-b2',
                    databaseName: 'b',
                    databaseUser: 'b',
                    databasePassword: 'pw-b',
                },
            ],
        },
    ]);
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        user_id: workspace.owner_id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot,
    });
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));
    const items = await itemsBy(record, 'key');
    expect(items['postgres:pg1'].service).toBe('db');
    expect(items['postgres:pg2'].service).toBe('db-2');

    // The first fails, the second moves; the failed one is still on the machine while it's taken off.
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:old',
                        name: 'db',
                        details: { compose_project: 'serveros-db' },
                    },
                ],
            },
        })
        .save();
    await Imports.jobFinished(await finish(items['postgres:pg1'].daemon_job_id, { state: 'failed' }));
    await Imports.jobFinished(
        await finish(items['postgres:pg2'].daemon_job_id, {
            state: 'succeeded',
        }),
    );
    expect(await DaemonJob.query().where('kind', 'service_remove').where('service', 'docker:old').where('state', 'queued').exists()).toBe(true);

    onlyGateway();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect(services()).toEqual(['db-3']);
    const second = (await items['postgres:pg2'].fresh())!;
    expect(second.service).toBe('db-2');
    expect(second.state).toBe(ImportItem.DONE);
});

test('moving takes what deploying does, as well as settings', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const role = (await workspace.customRoles().create({
        name: 'Settings only',
        permissions: [WorkspacePermission.ManageSettings],
    })) as WorkspaceCustomRole;
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'member', custom_role_id: role.id });
    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageSettings)).toBe(true);

    (await actingAs(sam).post(moveUrl(workspace, record))).assertForbidden();
    expect(movedDeploys()).toEqual([]);
});

test('a machine moved to another workspace isn’t deployed onto', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    await machine.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasErrors({
        machine: 'old-box isn’t in this workspace any more. Choose another machine to move it to.',
    });
    // Nor by a move already queued.
    const run = DokployMove.make().run((await record.fresh())!, owner);
    await expect(run).rejects.toThrow(RuntimeException);
    await expect(run).rejects.toThrow('isn’t in this workspace any more');
    expect(movedDeploys()).toEqual([]);
    expect(await Project.query().count()).toBe(0);
});

test('an offline machine gets no projects made', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    config({ 'daemon.commands_enabled': false });

    await expect(DokployMove.make().run(record, await ownerOf(workspace))).rejects.toThrow(RuntimeException);
    expect(await Project.query().count()).toBe(0);
});

test('a move that stops before anything goes out says why on the import, until the next move starts', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    Queue.fake();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    // The machine goes offline before a worker picks the move up.
    await machine.forceFill({ last_seen_at: now().subMinutes(5) }).save();
    const pushed = Queue.pushed(MoveImport);
    expect(pushed).toHaveLength(1);
    await pushed[0].handle();

    const offline = 'old-box is offline, so it can’t take work right now. Check the machine is on and the ServerOS daemon is running.';
    expect(await Project.query().count()).toBe(0);
    matchArray(await Imports.present((await record.fresh())!), {
        status: Import.READY,
        error: offline,
        errorField: Import.MOVE_FAILED,
    });
    (await actingAs(owner).get(pageUrl(workspace, record))).assertOk().assertInertia((page) => page.where('summary.error', offline).where('summary.errorField', 'move'));
    matchArray(((await mcpCall(workspace, await mcpKey(workspace), 'get_import', { import: record.id })).data as Bag).import, { error: offline, errorField: 'move' });

    // Moving again clears it.
    await machine.forceFill({ last_seen_at: now() }).save();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    let after = (await record.fresh())!;
    expect(after.error).toBeNull();
    expect(after.error_field).toBeNull();

    // Why reading it again failed isn't a move's to clear.
    await Cache.lock(`import-move:${record.id}`).forceRelease();
    await record
        .forceFill({
            error: 'Dokploy said that key isn’t valid.',
            error_field: 'api_key',
        })
        .save();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    after = (await record.fresh())!;
    expect(after.error).toBe('Dokploy said that key isn’t valid.');
    expect(after.error_field).toBe('api_key');
});

test('a service stuck moving is settled from its deploy', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    const items = await itemsBy(record, 'service');

    // shop-db's deploy finished without word reaching the item; web's was stopped long ago; edge never went out.
    await DaemonJob.query().whereKey(items['shop-db'].daemon_job_id).update({ state: 'succeeded', finished_at: now() });
    await DaemonJob.query().whereKey(items.web.daemon_job_id).update({
        state: 'cancelled',
        finished_at: now().subHour(),
        updated_at: now().subHour(),
    });
    const edge = items.edge.daemon_job_id;
    await items.edge.forceFill({ daemon_job_id: null }).save();
    await DaemonJob.query().whereKey(edge).delete();
    // storefront's is still running: left alone.
    await ImportItem.query()
        .whereIn(
            'id',
            Object.values(items).map((item) => item.id),
        )
        .update({ updated_at: now().subMinutes(20) });

    await artisan('imports:tidy').assertSuccessful();

    const moves = await Imports.moves(record);
    expect(moves['postgres:pg_shop'].state).toBe(ImportItem.DONE);
    expect(moves['application:app_www'].state).toBe(ImportItem.FAILED);
    matchArray(moves['compose:cmp_edge'], {
        state: ImportItem.FAILED,
        error: 'Its deploy didn’t start. Move it again.',
    });
    expect(moves['application:app_store'].state).toBe(ImportItem.DEPLOYING);
    expect(await nodeNames(await Project.query().sole())).not.toContain('edge');
});

test('a move’s deploy cancelled and retried from its job page is settled from the retry, which is never taken off', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));
    const items = await itemsBy(record, 'service');
    // web's and storefront's deploys were cancelled long ago, and each retried from its job page.
    const retried = async (service: string): Promise<DaemonJob> => {
        const cancelled = await DaemonJob.query().findOrFail(items[service].daemon_job_id);
        await cancelled
            .forceFill({
                state: 'cancelled',
                finished_at: now().subHour(),
                created_at: now().subHours(2),
                updated_at: now().subHour(),
            })
            .save();
        const id = (await actingAs(owner).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${cancelled.id}/retry`)).assertStatus(202).json('jobId');

        return DaemonJob.query().findOrFail(id);
    };
    const web = await retried('web');
    const store = await retried('storefront');
    expect(web.trigger).toBeNull();
    // web's retry worked; its word found no item, since the item follows the cancelled deploy. storefront's is still going.
    await web.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await Imports.jobFinished(web);
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:web1',
                        name: 'serveros-web-1',
                        details: { compose_project: 'serveros-web' },
                    },
                    {
                        key: 'docker:store1',
                        name: 'serveros-storefront-1',
                        details: { compose_project: 'serveros-storefront' },
                    },
                ],
            },
        })
        .save();
    await ImportItem.query()
        .whereIn(
            'id',
            Object.values(items).map((item) => item.id),
        )
        .update({ updated_at: now().subMinutes(20) });

    await artisan('imports:tidy').assertSuccessful();

    const webItem = (await items.web.fresh())!;
    expect(webItem.state).toBe(ImportItem.DONE);
    expect(webItem.daemon_job_id).toBe(web.id);
    let storeItem = (await items.storefront.fresh())!;
    expect(storeItem.state).toBe(ImportItem.DEPLOYING);
    expect(storeItem.daemon_job_id).toBe(store.id);
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
    expect(await nodeNames(await Project.query().sole())).toEqual(expect.arrayContaining(['web', 'storefront']));

    // storefront's retry fails too: it's taken off like any deploy of the move that failed, and Move tries it again under its name.
    await store
        .forceFill({
            state: 'failed',
            finished_at: now(),
            error: { message: 'build failed' },
        })
        .save();
    await Imports.jobFinished(store);
    storeItem = (await items.storefront.fresh())!;
    expect(storeItem.state).toBe(ImportItem.FAILED);
    expect(storeItem.error).toBe('build failed');
    expect(await DaemonJob.query().where('kind', 'service_remove').pluck('service')).toEqual(['docker:store1']);
    await DaemonJob.query().where('kind', 'service_remove').update({ state: 'succeeded', finished_at: now() });
    expect((await Imports.pinned((await record.fresh())!))['application:app_store'] ?? null).toBe('storefront');
});

test('a move’s retry cancelled moments ago isn’t taken off until its time is up, since it may still be running', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));
    const item = await record.items().where('service', 'storefront').sole();
    // storefront's deploy was cancelled long ago and retried from its job page, and the retry was just cancelled too.
    const cancelled = await DaemonJob.query().findOrFail(item.daemon_job_id);
    await cancelled
        .forceFill({
            state: 'cancelled',
            finished_at: now().subHour(),
            created_at: now().subHours(2),
            updated_at: now().subHour(),
        })
        .save();
    const id = (await actingAs(owner).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${cancelled.id}/retry`)).assertStatus(202).json('jobId');
    const retry = await DaemonJob.query().findOrFail(id);
    await retry
        .forceFill({
            state: 'cancelled',
            finished_at: now(),
            error: {
                phase: 'panel',
                stopped: true,
                message: DaemonJob.STOPPED_WAITING,
            },
        })
        .save();
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:store1',
                        name: 'serveros-storefront-1',
                        details: { compose_project: 'serveros-storefront' },
                    },
                ],
            },
        })
        .save();
    await ImportItem.query()
        .whereKey(item.id)
        .update({ updated_at: now().subMinutes(20) });

    await artisan('imports:tidy').assertSuccessful();

    let after = (await item.fresh())!;
    expect(after.state).toBe(ImportItem.DEPLOYING);
    expect(after.daemon_job_id).toBe(retry.id);
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
    expect(await nodeNames(await Project.query().sole())).toContain('storefront');

    // Once its time is up, it's settled as failed and taken off like any deploy of the move that failed.
    travel(DaemonJobQueue.DEPLOY_TIMEOUT_SECS + 120).seconds();
    await artisan('imports:tidy').assertSuccessful();

    after = (await item.fresh())!;
    expect(after.state).toBe(ImportItem.FAILED);
    expect(after.daemon_job_id).toBe(retry.id);
    expect(await DaemonJob.query().where('kind', 'service_remove').pluck('service')).toEqual(['docker:store1']);
    expect(await nodeNames(await Project.query().sole())).not.toContain('storefront');
});

test('a deploy whose worker stopped before noting it is settled from it, and trying it again keeps its name', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(moveUrl(workspace, record));
    const items = await itemsBy(record, 'service');
    // The worker stopped between sending each deploy and noting it on its item.
    const unnoted = async (service: string): Promise<DaemonJob> => {
        const job = await DaemonJob.query().findOrFail(items[service].daemon_job_id);
        await ImportItem.query()
            .whereKey(items[service].id)
            .update({ daemon_job_id: null, updated_at: now().subMinutes(20) });
        await job.forceFill({ created_at: now().subMinutes(19) }).save();

        return job;
    };
    const web = await unnoted('web');
    const store = await unnoted('storefront');
    const db = await unnoted('shop-db');
    // web's failed, and is on the machine; storefront's is still going; shop-db's moved.
    await web
        .forceFill({
            state: 'failed',
            finished_at: now(),
            error: { message: 'health check failed' },
        })
        .save();
    await db.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:web1',
                        name: 'serveros-web-1',
                        details: { compose_project: 'serveros-web' },
                    },
                ],
            },
        })
        .save();

    await artisan('imports:tidy').assertSuccessful();

    const moves = await Imports.moves(record);
    expect(moves['postgres:pg_shop'].state).toBe(ImportItem.DONE);
    expect(moves['application:app_store'].state).toBe(ImportItem.DEPLOYING);
    expect((await items.storefront.fresh())!.daemon_job_id).toBe(store.id);
    matchArray(moves['application:app_www'], {
        state: ImportItem.FAILED,
        error: 'health check failed',
    });
    const remove = await DaemonJob.query().where('kind', 'service_remove').where('service', 'docker:web1').sole();

    // Not while what it left is being taken off: that would take the new copy's data with it.
    expect((await previewRow(record, 'application:app_www'))!.target).toBe('web-2');

    // Once it's off, web goes back under its own name, not beside itself as web-2.
    await remove.forceFill({ state: 'succeeded', finished_at: now() }).save();
    onlyGateway({ 'api.github.com/*': Http.response({ sha: MOVE_COMMIT }) });
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect(services()).toEqual(['web']);
    matchArray((await Imports.moves(record))['application:app_www'], {
        state: ImportItem.DEPLOYING,
        service: 'web',
    });
});

test('an import whose every service failed isn’t kept, and a moved one forgets what it read after a month', async () => {
    const [workspace, machine] = await moveMachine();
    const failed = await movableImport(workspace, machine);
    await ImportItem.query().forceCreate({
        import_id: failed.id,
        key: 'application:app_www',
        service: 'web',
        state: ImportItem.FAILED,
    });
    const moved = failed.replicate();
    await moved.save();
    await ImportItem.query().forceCreate({
        import_id: moved.id,
        key: 'application:app_www',
        service: 'web-2',
        state: ImportItem.DONE,
    });
    await Import.query()
        .whereKey([failed.id, moved.id])
        .update({ created_at: now().subDays(40) });

    await artisan('imports:tidy').assertSuccessful();

    expect(await Import.query().find(failed.id)).toBeNull();
    const after = await moved.fresh();
    expect(after).not.toBeNull();
    expect(after!.snapshot).toBeNull();
});

test('an import a week old whose services are all still moving is kept', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    await Import.query()
        .whereKey(record.id)
        .update({ created_at: now().subDays(8) });
    const states = async () => [...new Set(Object.values(await Imports.moves(record)).map((move) => move.state))];
    expect(await states()).toEqual([ImportItem.DEPLOYING]);

    await artisan('imports:tidy').assertSuccessful();

    expect(await record.fresh()).not.toBeNull();
    expect(await states()).toEqual([ImportItem.DEPLOYING]);
});

test('once what it read is cleared, moving asks for it to be read again rather than starting', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    await ImportItem.query().forceCreate({
        import_id: record.id,
        key: 'application:app_www',
        service: 'web',
        state: ImportItem.DONE,
    });
    await Import.query()
        .whereKey(record.id)
        .update({ created_at: now().subDays(40), read_at: now().subDays(40) });
    await artisan('imports:tidy').assertSuccessful();
    Queue.fake();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasErrors({
        import: 'What it read was cleared after 30 days, since it holds every app’s secrets. Read it again, then move the rest.',
    });
    Queue.assertNothingPushed();

    (await actingAs(owner).get(pageUrl(workspace, record))).assertOk().assertInertia((page) => page.where('summary.cleared', true).where('preview', null));
});

test('a moved database’s host and port are pointed at it, but not a URL’s scheme or user', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const snapshot = await snapshotOf(record);
    for (const service of servicesOf(snapshot, 0)) {
        if (service.name === 'shop-db') service.appName = 'postgres';
        if (service.name === 'storefront') service.env = 'DATABASE_URL=postgres://postgres:pg-secret@postgres:5432/shop\nPGHOST=postgres\nPGPORT=5432\nOTHER_PORT=5432';
    }
    await saveSnapshot(record, snapshot);
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'other-pg',
        state: 'succeeded',
        finished_at: now(),
        command: { job: { type: 'deploy', service: 'other-pg', port: 5432 } },
    });

    (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    expect(deployOf('shop-db')!.port).toBe(5433);
    matchArray(deployOf('storefront')!.env, {
        DATABASE_URL: 'postgres://postgres:pg-secret@172.17.0.1:5433/shop',
        PGHOST: '172.17.0.1',
        PGPORT: '5433',
        // Not beside its host, so not the database's.
        OTHER_PORT: '5432',
    });
});

test('a service stuck moving isn’t settled from someone’s own deploy of a service with its name', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    const web = await record.items().where('service', 'web').sole();
    expect((await DaemonJob.query().findOrFail(web.daemon_job_id)).trigger).toBe(`import:${record.id}`);

    // web's deploy never went out; then someone deployed a web of their own on the machine, which failed.
    await DaemonJob.query().whereKey(web.daemon_job_id).delete();
    await ImportItem.query()
        .whereKey(web.id)
        .update({ daemon_job_id: null, updated_at: now().subMinutes(20) });
    const colleague = await UserFactory.new().create();
    const theirs = await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: colleague.id,
        kind: 'deploy',
        service: 'web',
        command: { job: { type: 'deploy', service: 'web' } },
        state: 'failed',
        finished_at: now(),
        error: { message: 'health check failed' },
        created_at: now().subMinutes(10),
    });
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:web1',
                        name: 'serveros-web-1',
                        details: { compose_project: 'serveros-web' },
                    },
                ],
            },
        })
        .save();

    await artisan('imports:tidy').assertSuccessful();

    const after = (await web.fresh())!;
    expect(after.daemon_job_id).toBeNull();
    expect(after.state).toBe(ImportItem.FAILED);
    expect(after.error).toBe('Its deploy didn’t start. Move it again.');
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
    expect((await theirs.fresh())!.state).toBe('failed');
});

test('a Compose file that publishes ports or names its containers says so, and one with nothing to take out is sent as it was', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const file = 'services:\n  web:\n    image: nginx:1.27-alpine\n    container_name: shop-web\n    ports:\n      - "8080:80"\n    environment:\n      SINCE: 2024-01-01\n';
    await withCompose(record, file);

    const row = (await previewRow(record, 'compose:cmp_edge'))!;
    expect(row.notes.map((note) => note.text)).toContain(
        'Its Compose file publishes ports on the machine or names its containers, which Dokploy’s copy is still using, so it may not start until Dokploy’s copy stops.',
    );

    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    expect(deployOf('edge')!.files['compose.yaml']).toBe(file);
});

/** The import's Compose service, with another Compose file. */
async function withCompose(record: Import, file: string): Promise<Import> {
    const snapshot = await snapshotOf(record);
    for (const service of servicesOf(snapshot, 0)) {
        if (service.kind === 'compose') service.composeFile = file;
    }
    await saveSnapshot(record, snapshot);

    return record;
}

pestTest(
    'a Compose app on data Dokploy’s copy also uses waits, and isn’t deployed',
    {
        'a host path': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - /srv/pg:/var/lib/postgresql/data\n', '/srv/pg'],
        'a host path, long form': [
            'services:\n  db:\n    image: postgres:16\n    volumes:\n      - type: bind\n        source: /srv/pg\n        target: /var/lib/postgresql/data\n',
            '/srv/pg',
        ],
        'a path from a variable': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - ${DATA_DIR}:/var/lib/postgresql/data\n', '${DATA_DIR}'],
        'an external volume': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - pg:/var/lib/postgresql/data\nvolumes:\n  pg:\n    external: true\n', 'pg'],
        'a named volume': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - pg:/var/lib/postgresql/data\nvolumes:\n  pg:\n    name: shop-pg\n', 'pg'],
        'a volume bound to a host path': [
            'services:\n  db:\n    image: postgres:16\n    volumes:\n      - pg:/var/lib/postgresql/data\nvolumes:\n  pg:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: /srv/pg\n',
            'pg',
        ],
        'a volume on NFS': [
            "services:\n  db:\n    image: postgres:16\n    volumes:\n      - type: volume\n        source: pg\n        target: /var/lib/postgresql/data\nvolumes:\n  pg:\n    driver_opts:\n      type: nfs\n      o: addr=10.0.0.5,rw\n      device: ':/exports/pg'\n",
            'pg',
        ],
        'a volume from another driver': [
            'services:\n  db:\n    image: postgres:16\n    volumes:\n      - pg:/var/lib/postgresql/data\nvolumes:\n  pg:\n    driver: rexray/ebs\n',
            'pg',
        ],
        'another container’s volumes': ['services:\n  db:\n    image: postgres:16\n    volumes_from:\n      - container:shop-pg-1:ro\n', 'volumes_from: container:shop-pg-1'],
        'another service’s volumes': ['services:\n  db:\n    image: postgres:16\n  backup:\n    image: alpine\n    volumes_from:\n      - db\n', 'volumes_from: db'],
    },
    async (file: string, what: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withCompose(await movableImport(workspace, machine), file);

        const row = (await previewRow(record, 'compose:cmp_edge'))!;
        expect(row.state).toBe('input');
        expect(row.notes[0]).toEqual({
            tone: 'input',
            text: `Its Compose file uses ${what}, which Dokploy’s copy also uses, and two copies on the same files can corrupt them. Give it volumes of its own in Dokploy, then read it again.`,
        });

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
        expect(services()).toEqual(['shop-db', 'storefront', 'web']);
        expect(await Imports.moves(record)).not.toHaveProperty(['compose:cmp_edge']);
    },
);

pestTest(
    'a Compose app that keeps files in its Compose folder waits, since every deploy empties that folder',
    {
        'a folder next to the file': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - ./data:/var/lib/postgresql/data\n', './data'],
        'a folder by its name, long form': [
            'services:\n  db:\n    image: postgres:16\n    volumes:\n      - type: bind\n        source: data\n        target: /var/lib/postgresql/data\n',
            'data',
        ],
        'a path that climbs back in': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - ./a/../b:/srv/b\n      - ../compose/c:/srv/c\n', './a/../b, ../compose/c'],
        'the folder itself': ['services:\n  web:\n    image: nginx:1.27-alpine\n    volumes:\n      - .:/usr/share/nginx/html\n', '.'],
    },
    async (file: string, paths: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withCompose(await movableImport(workspace, machine), file);

        const row = (await previewRow(record, 'compose:cmp_edge'))!;
        expect(row.state).toBe('input');
        expect(row.notes[0]).toEqual({
            tone: 'input',
            text: `Its Compose file keeps files in ${paths}, in the folder ServerOS empties on every deploy. Give it a named volume in Dokploy, then read it again.`,
        });

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
        expect(services()).toEqual(['shop-db', 'storefront', 'web']);
        expect(await Imports.moves(record)).not.toHaveProperty(['compose:cmp_edge']);
    },
);

pestTest(
    'a Compose app that mounts a folder above its own waits, since other apps keep theirs there',
    {
        'two levels up': ['services:\n  db:\n    image: postgres:16\n    volumes:\n      - ../../shared:/srv/shared\n', '../../shared'],
        'another app’s files': [
            'services:\n  db:\n    image: postgres:16\n    volumes:\n      - type: bind\n        source: ../files/../../storefront/files/x\n        target: /srv/x\n',
            '../files/../../storefront/files/x',
        ],
    },
    async (file: string, paths: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withCompose(await movableImport(workspace, machine), file);

        const row = (await previewRow(record, 'compose:cmp_edge'))!;
        expect(row.state).toBe('input');
        expect(row.notes[0]).toEqual({
            tone: 'input',
            text: `Its Compose file mounts ${paths}, outside its own folder on the machine, where other apps keep their files. Give it a named volume in Dokploy, then read it again.`,
        });

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
        expect(await Imports.moves(record)).not.toHaveProperty(['compose:cmp_edge']);
    },
);

pestTest(
    'a Compose app that can control the machine isn’t deployed, and says to check it first',
    {
        privileged: ['services:\n  agent:\n    image: alpine\n    privileged: true\n'],
        'privileged, written as yes': ["services:\n  agent:\n    image: alpine\n    privileged: 'yes'\n"],
        'the Docker socket': ['services:\n  agent:\n    image: docker:27-cli\n    environment:\n      DOCKER_HOST: unix:///var/run/docker.sock\n'],
        'another runtime’s socket': ['services:\n  agent:\n    image: alpine\n    environment:\n      CONTAINER_HOST: unix:///run/podman/podman.sock\n'],
    },
    async (file: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withCompose(await movableImport(workspace, machine), file);

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

        const moves = await Imports.moves(record);
        expect(moves['compose:cmp_edge'].state).toBe(ImportItem.FAILED);
        expect(moves['compose:cmp_edge'].error).toBe('Its Compose file can control the machine (the Docker socket or privileged), so deploy it yourself after checking it.');
        expect(services()).toEqual(['shop-db', 'storefront', 'web']);
    },
);

test('a Compose app with volumes and folders of its own moves, and says they start empty', async () => {
    const [workspace, machine] = await moveMachine();
    // The daemon runs it from /var/lib/serveros/apps/edge/compose: ../files and ../../edge/… are edge's own, and last.
    const file =
        'services:\n  db:\n    image: postgres:16\n    volumes:\n      - pg:/var/lib/postgresql/data\n      - ../files/conf:/etc/conf\n      - type: bind\n        source: ../../edge/uploads\n        target: /srv/uploads\n      - /tmp/scratch\nvolumes:\n  pg:\n    driver: local\n';
    const record = await withCompose(await movableImport(workspace, machine), file);

    const row = (await previewRow(record, 'compose:cmp_edge'))!;
    expect(row.state).toBe('ready');
    expect(row.notes).toContainEqual({
        tone: 'warn',
        text: 'Its volumes start empty here. Their files stay with Dokploy’s copy.',
    });
    expect(row.notes).toContainEqual({
        tone: 'warn',
        text: 'Its folder ../files/conf starts empty here. Dokploy’s copy keeps its files.',
    });
    expect(row.notes).toContainEqual({
        tone: 'warn',
        text: 'Its folder ../../edge/uploads starts empty here. Dokploy’s copy keeps its files.',
    });

    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    expect(deployOf('edge')!.files['compose.yaml']).toBe(file);
});

test('an app’s bind mounts and files are said not to come along, and its volumes to start empty', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const snapshot = await snapshotOf(record);
    for (const service of servicesOf(snapshot, 1)) {
        if (service.name === 'web') {
            service.mounts = [
                {
                    type: 'bind',
                    name: null,
                    hostPath: '/srv/web/uploads',
                    filePath: null,
                    content: null,
                    mountPath: '/usr/share/nginx/html/uploads',
                },
                {
                    type: 'file',
                    name: null,
                    hostPath: null,
                    filePath: 'nginx.conf',
                    content: 'server {}',
                    mountPath: '/etc/nginx/conf.d/default.conf',
                },
                {
                    type: 'volume',
                    name: 'web-cache',
                    hostPath: null,
                    filePath: null,
                    content: null,
                    mountPath: '/var/cache/nginx',
                },
            ];
        }
    }
    await saveSnapshot(record, snapshot);

    const row = (await previewRow(record, 'application:app_www'))!;
    expect(row.state).toBe('ready');
    expect(row.notes).toEqual([
        {
            tone: 'warn',
            text: 'Its bind mount of /srv/web/uploads at /usr/share/nginx/html/uploads doesn’t come along, so it starts without those files.',
        },
        {
            tone: 'warn',
            text: 'Its file at /etc/nginx/conf.d/default.conf doesn’t come along. Add it again after it moves.',
        },
        {
            tone: 'warn',
            text: 'Its volume at /var/cache/nginx starts empty here. Its files stay with Dokploy’s copy.',
        },
    ]);

    await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record));
    expect(deployOf('web')!.volumes).toEqual([{ name: 'var-cache-nginx', path: '/var/cache/nginx' }]);
});

test('an app’s volumes at folders with the same name get names of their own, the same each time it moves', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    const long = `/srv/${'very-long-folder/'.repeat(5)}cache`;
    const withMounts = async (paths: string[]): Promise<void> => {
        const snapshot = await snapshotOf(record);
        for (const service of servicesOf(snapshot, 1)) {
            if (service.name === 'web') {
                service.mounts = paths.map((path, i) => ({
                    type: 'volume',
                    name: `web-${i}`,
                    hostPath: null,
                    filePath: null,
                    content: null,
                    mountPath: path,
                }));
            }
        }
        await saveSnapshot(record, snapshot);
    };
    const volumesOfWeb = (): Record<string, string> =>
        Object.fromEntries((deployOf('web')!.volumes as { name: string; path: string }[]).map((volume) => [volume.path, volume.name]));
    await withMounts(['/app/cache', '/var/cache', '/App/Cache', '/app-cache', long]);

    await actingAs(owner).post(moveUrl(workspace, record));
    matchArray((await Imports.moves(record))['application:app_www'], {
        state: ImportItem.DEPLOYING,
        error: null,
    });
    const first = volumesOfWeb();
    expect(Object.fromEntries(Object.entries(first).slice(0, 2))).toEqual({
        '/app/cache': 'app-cache',
        '/var/cache': 'var-cache',
    });
    expect(new Set(Object.values(first)).size).toBe(5);
    expect(Object.values(first).every((name) => /^[a-z0-9][a-z0-9_.-]{0,62}$/.test(name))).toBe(true);
    expect(first['/App/Cache']).toMatch(/^app-cache-/);
    expect(first['/app-cache']).toMatch(/^app-cache-/);

    // It fails, and Dokploy gains another volume and lists them in another order: each keeps its name when it moves again.
    const job = await DaemonJob.query().findOrFail((await record.items().where('service', 'web').sole()).daemon_job_id);
    await job.forceFill({ state: 'failed', finished_at: now() }).save();
    await Imports.jobFinished(job);
    await withMounts(['/srv/cache', long, '/app-cache', '/App/Cache', '/var/cache', '/app/cache']);
    onlyGateway();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    const again = volumesOfWeb();
    expect(Object.fromEntries(Object.keys(first).map((path) => [path, again[path]]))).toEqual(first);
    expect(again['/srv/cache']).toBe('srv-cache');
});

test('the preview says a moved app shares what’s outside the machine with Dokploy’s copy', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const line =
        'A moved app runs next to Dokploy’s copy with the same env, so both copies use anything outside the machine at once: a managed database, a queue, S3, scheduled jobs, mail.';

    (await actingAs(await ownerOf(workspace)).get(pageUrl(workspace, record)))
        .assertOk()
        .assertInertia((page) => page.where('preview.warnings', (warnings: unknown) => (warnings as string[]).includes(line)));

    // Databases alone are new ones here, so there's nothing outside for two copies to share.
    const snapshot = await snapshotOf(record);
    snapshot.projects[0].environments = (snapshot.projects[0].environments as Bag[]).map((environment) => ({
        ...environment,
        services: (environment.services as Bag[]).filter((service) => service.kind === 'postgres'),
    }));
    await saveSnapshot(record, snapshot);
    expect((await Imports.preview((await record.fresh())!))!.warnings).not.toContain(line);
});

test('moving from the page may deploy Compose apps on every run, and a run that may not leaves them and says why', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    Queue.fake();

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    Queue.assertPushed(MoveImport, (job: MoveImport) => job.compose === true);

    await DokployMove.make().run(record, owner);
    expect(services()).toEqual(['shop-db', 'storefront', 'web']);
    matchArray((await Imports.moves(record))['compose:cmp_edge'], {
        state: ImportItem.FAILED,
        service: 'edge',
        error: 'Moving a Compose app takes a connection allowed to run commands. Move it from the import page.',
    });
    expect(await nodeNames(await Project.query().sole())).not.toContain('edge');

    // A run that may tries it again.
    await DokployMove.make().run((await record.fresh())!, owner, null, true);
    expect(services()).toEqual(['shop-db', 'storefront', 'web', 'edge']);
    expect((await Imports.moves(record))['compose:cmp_edge'].state).toBe(ImportItem.DEPLOYING);
});

/** The import with its database in a second project, read after the app's that uses it. */
async function withDatabaseInLaterProject(record: Import): Promise<Import> {
    const snapshot = await snapshotOf(record);
    const all = servicesOf(snapshot, 0);
    const database = all.find((service) => service.kind === 'postgres');
    snapshot.projects[0].environments[0].services = all.filter((service) => service.kind !== 'postgres');
    snapshot.projects.push({
        id: 'prj_data',
        name: 'Data',
        env: '',
        tags: [],
        environments: [
            {
                id: 'env_data',
                name: 'production',
                env: '',
                services: [database],
            },
        ],
    });
    await saveSnapshot(record, snapshot);

    return record;
}

test('an app is pointed at a database in a project read after its own, and the database goes out first', async () => {
    const [workspace, machine] = await moveMachine();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'other-db',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'other-db', port: 5432 } },
    });
    const record = await withDatabaseInLaterProject(await movableImport(workspace, machine));

    (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    expect(services()).toEqual(['shop-db', 'storefront', 'edge', 'web']);
    expect(deployOf('shop-db')!.port).toBe(5433);
    matchArray(deployOf('storefront')!.env, {
        DATABASE_URL: 'postgres://shop:pg-secret@172.17.0.1:5433/shop',
        DB_HOST: '172.17.0.1',
    });
    expect(await nodeNames(await Project.query().where('name', 'Data').sole())).toEqual(['shop-db']);
});

test('an app moved before its database says its env still names Dokploy’s once the database moves', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    // The database waits on a Dokploy server that isn't joined yet.
    const snapshot = await snapshotOf(record);
    snapshot.servers = [{ id: 'srv_db', name: 'db-box', ip: '198.51.100.9' }];
    for (const service of servicesOf(snapshot, 0)) {
        if (service.kind === 'postgres') service.server = 'srv_db';
    }
    await saveSnapshot(record, snapshot);

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect(services()).toEqual(['storefront', 'edge', 'web']);
    expect(deployOf('storefront')!.env.DB_HOST).toBe('shop-db-k2j8x1');
    const id = (await record.items().where('service', 'storefront').value('daemon_job_id')) as string;
    await Imports.jobFinished(await finish(id, { state: 'succeeded' }));

    // Its server is joined now, so it moves on the next run.
    await MachineFactory.new().for(workspace).create({ name: 'db-box', ip_address: '198.51.100.9' });
    onlyGateway();
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();

    const moves = await Imports.moves(record);
    expect(services()).toEqual(['shop-db']);
    matchArray(moves['application:app_store'], {
        state: ImportItem.DONE,
        error: 'shop-db moved after this app, so its env still names Dokploy’s shop-db-k2j8x1. Point it at 172.17.0.1:5432 and deploy the app again.',
    });
    // An app that doesn't use it says nothing.
    expect(moves['application:app_www'].error).toBeNull();
});

test('a database whose deploy doesn’t go out leaves the apps after it on Dokploy’s name, and they say so once it moves', async () => {
    const [workspace, machine] = await moveMachine();
    const record = await movableImport(workspace, machine);
    const owner = await ownerOf(workspace);
    // The gateway turns down the database's deploy, so it never goes out.
    Http.swap(new HttpFactory());
    Http.fake({
        '127.0.0.1:8090/*': (request: HttpRequest) =>
            request.body().includes('"service":"shop-db"') ? Http.response({ error: 'busy' }, 500) : Http.response({ queued: true }, 202),
        'api.github.com/*': Http.response({ sha: MOVE_COMMIT }),
    });

    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    expect((await Imports.moves(record))['postgres:pg_shop'].state).toBe(ImportItem.FAILED);
    expect(deployOf('storefront')!.env.DB_HOST).toBe('shop-db-k2j8x1');

    Http.swap(new HttpFactory());
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/*': Http.response({ sha: MOVE_COMMIT }),
    });
    (await actingAs(owner).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
    const port = deployOf('shop-db')?.port ?? null;
    expect(services()).toEqual(['shop-db']);
    expect((await Imports.moves(record))['application:app_store'].error).toBe(
        `shop-db moved after this app, so its env still names Dokploy’s shop-db-k2j8x1. Point it at 172.17.0.1:${port} and deploy the app again.`,
    );
});

/** The import with its database as `kind`, on Dokploy's image `image`. */
async function withDatabaseImage(record: Import, kind: string, image: string): Promise<Import> {
    const snapshot = await snapshotOf(record);
    const list = servicesOf(snapshot, 0);
    for (const [i, service] of list.entries()) {
        if (service.kind === 'postgres') list[i] = { ...service, kind, image };
    }
    await saveSnapshot(record, snapshot);

    return record;
}

pestTest(
    'a database is made on Dokploy’s version of its engine’s official image',
    {
        PostgreSQL: ['postgres', 'postgres:16', 'postgres:16', 'data:/var/lib/postgresql/data'],
        'PostgreSQL on Alpine': ['postgres', 'postgres:15-alpine', 'postgres:15-alpine', 'data:/var/lib/postgresql/data'],
        'PostgreSQL by its full name': ['postgres', 'docker.io/library/postgres:14.11', 'postgres:14.11', 'data:/var/lib/postgresql/data'],
        'PostgreSQL 18': ['postgres', 'postgres:18', 'postgres:18', 'data:/var/lib/postgresql'],
        MySQL: ['mysql', 'mysql:8.0', 'mysql:8.0', 'data:/var/lib/mysql'],
        MariaDB: ['mariadb', 'mariadb:10.11', 'mariadb:10.11', 'data:/var/lib/mysql'],
        MongoDB: ['mongo', 'mongo:7', 'mongo:7', 'data:/data/db'],
        Redis: ['redis', 'redis:7', 'redis:7', 'data:/data'],
    },
    async (kind: string, image: string, runs: string, volume: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withDatabaseImage(await movableImport(workspace, machine), kind, image);

        expect((await previewRow(record, `${kind}:pg_shop`))!.state).toBe('ready');

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
        const compose = deployOf('shop-db')!.files['compose.yaml'] as string;
        expect(compose).toContain(`image: ${runs}\n`);
        expect(compose).toContain(`- ${volume}\n`);
    },
);

pestTest(
    'a database on an image that isn’t its engine’s official one waits, names the image, and isn’t made',
    {
        pgvector: ['postgres', 'pgvector/pgvector:pg16', 'PostgreSQL'],
        PostGIS: ['postgres', 'postgis/postgis:16-3.4', 'PostgreSQL'],
        Timescale: ['postgres', 'timescale/timescaledb:latest-pg16', 'PostgreSQL'],
        'a private registry': ['postgres', 'registry.example.com/postgres:16', 'PostgreSQL'],
        'pinned to a digest': ['postgres', `postgres:16@sha256:${'a'.repeat(64)}`, 'PostgreSQL'],
        'another engine': ['mysql', 'mariadb:11', 'MySQL'],
        Bitnami: ['redis', 'bitnami/redis:7.2', 'Redis'],
    },
    async (kind: string, image: string, engine: string) => {
        const [workspace, machine] = await moveMachine();
        const record = await withDatabaseImage(await movableImport(workspace, machine), kind, image);

        const row = (await previewRow(record, `${kind}:pg_shop`))!;
        expect(row.state).toBe('input');
        expect(row.notes[0]).toEqual({
            tone: 'input',
            text: `It runs ${image}, not the official ${engine} image ServerOS uses, so its data might not load here. Move it yourself, or use the official image in Dokploy and read it again.`,
        });

        (await actingAs(await ownerOf(workspace)).post(moveUrl(workspace, record))).assertSessionHasNoErrors();
        expect(services()).not.toContain('shop-db');
        expect(await Imports.moves(record)).not.toHaveProperty([`${kind}:pg_shop`]);
    },
);
