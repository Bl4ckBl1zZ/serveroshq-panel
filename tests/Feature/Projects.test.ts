/** tests/Feature/ProjectsTest.php */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { publicStorageUrl } from '@/server/models/seams';
import { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { Workspace } from '@/server/models/Workspace';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { Connections } from '@/server/support/Projects/Connections';
import { Placement } from '@/server/support/Projects/Placement';
import { Previews } from '@/server/support/Projects/Previews';
import { ProjectData } from '@/server/support/Projects/ProjectData';
import { ProjectFacts } from '@/server/support/Projects/ProjectFacts';
import { ProjectLinks } from '@/server/support/Projects/ProjectLinks';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { artisan } from '@/server/console/kernel';
import { actingAs, mcpCall, mcpKey, pestTest } from '@tests/harness';
import { FakeOpenBao } from '@tests/Support/FakeOpenBao';
import {
    type Job,
    keyedNodes,
    lastCommand,
    makeStaging,
    networkUp,
    ownerOf,
    projectCommands,
    projectDeploy,
    projectSetup,
    projectWithPreviews,
    projectWithProduction,
    pullRequest,
    reloadOnly,
    runsOwnCompose,
} from './Projects.helpers';

const sole = async <T>(rows: Promise<T[]>): Promise<T> => {
    const all = await rows;
    expect(all).toHaveLength(1);
    return all[0];
};

test('the add menu installs each kind from a template a project knows how to connect', async () => {
    for (const [kind, slug] of Object.entries(Connections.DEFAULTS)) {
        expect(ServiceTemplateCatalog.make().find(slug)).not.toBeNull();
        expect(Connections.TEMPLATES[slug].kind).toBe(kind);
    }
});

test('a postgres deploy is recognised by its template and gives an app its settings', async () => {
    await projectSetup();
    const deploy = await sole(DaemonJob.query().where('service', 'shop-db').get());
    const connections = Connections.make();

    expect(connections.templateOf(deploy)).toBe('postgres');
    const env = connections.env('postgres', (deploy.command as { job: Job }).job, '10.64.1.3');
    expect(env.DATABASE_URL).toBe('postgres://app:s3cret@10.64.1.3:5432/app');
    expect(env.DB_HOST).toBe('10.64.1.3');
    expect(env.DB_CONNECTION).toBe('pgsql');
});

/** Connects an OpenBao to the workspace, so a setting that starts with bao:// points at a secret there. */
async function projectOpenBao(workspace: Workspace): Promise<void> {
    const credentials = { url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, mount: 'secret', namespace: '' };
    await Integration.query().create({
        workspace_id: workspace.id,
        provider: 'openbao',
        label: 'bao.example.com',
        fingerprint: Integration.fingerprintOf('openbao', credentials),
        credentials,
        meta: { address: credentials.url, mount: 'secret', kv: 2, auth: 'token' },
        status: Integration.CONNECTED,
    });
}

/** OpenBao's address resolves to a public one, as the deploy checks before it asks OpenBao for tokens. */
function projectResolvesPublicly(): void {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
}

/** Changes the settings a service was last deployed with. */
async function projectDeployedEnv(service: string, change: (env: Job) => Job): Promise<void> {
    const deploy = await sole(DaemonJob.query().where('service', service).get());
    const job = (deploy.command as { job: Job }).job;
    await deploy.forceFill({ command: { job: { ...job, env: change(job.env ?? {}) } } }).save();
}

async function projectAddContainer(web: Machine, service: Record<string, unknown>): Promise<void> {
    const services = ((web.inventory as { services?: Record<string, unknown>[] }).services ?? []) as Record<string, unknown>[];
    await web.forceFill({ inventory: { ...(web.inventory as Job), services: [...services, service] } }).save();
}

test('an app is given a database’s secret reference as it is, and no URL built from it, once an OpenBao is connected', async () => {
    await projectSetup();
    const deploy = await sole(DaemonJob.query().where('service', 'shop-db').get());
    const job: Job = structuredClone((deploy.command as { job: Job }).job);
    job.env.POSTGRES_PASSWORD = 'bao://secret/shop-db#password';
    const connections = Connections.make();

    // Without OpenBao, bao:// is the password itself, as the database was deployed with it.
    expect(connections.env('postgres', job, '10.64.1.3').DATABASE_URL).toBe('postgres://app:bao%3A%2F%2Fsecret%2Fshop-db%23password@10.64.1.3:5432/app');

    const env = connections.env('postgres', job, '10.64.1.3', true);
    expect(env).not.toHaveProperty('DATABASE_URL');
    expect(env.DB_PASSWORD).toBe('bao://secret/shop-db#password');
    expect(env.DB_USERNAME).toBe('app');

    job.env = { VALKEY_PASSWORD: 'bao://secret/cache#password' };
    const cache = connections.env('valkey', job, '10.64.1.3', true);
    expect(cache).not.toHaveProperty('REDIS_URL');
    expect(cache).toMatchObject({ REDIS_PASSWORD: 'bao://secret/cache#password', REDIS_HOST: '10.64.1.3' });
});

test('a copy whose original signs in with a secret in OpenBao is refused, since the panel never has its value', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    await web.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    for (const name of ['shop', 'shop-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    (await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, { name: 'Staging', source: (await project.production()).id, copy_data: true })).assertSessionHasNoErrors();
    const copy = await sole(ProjectNode.query().where('name', 'shop-db-staging').get());
    await (await sole(DaemonJob.query().where('service', 'shop-db-staging').get())).forceFill({ state: 'succeeded' }).save();
    await projectAddContainer(web, { key: 'docker:copy1', name: 'serveros-shop-db-staging-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db-staging' } });
    await projectDeployedEnv('shop-db', (env) => ({ ...env, POSTGRES_PASSWORD: 'bao://secret/shop-db#password' }));
    await projectOpenBao(workspace);

    await ProjectData.make().start((await copy.fresh())!, owner);

    const failed = (await copy.fresh())!;
    expect(failed.data_state).toBe('failed');
    expect(failed.data_error).toBe('POSTGRES_PASSWORD on shop-db points at a secret in OpenBao, which ServerOS never reads, so it can’t sign in to copy the data. Copy it yourself, or give shop-db plain values.');
    expect(await DaemonJob.query().where('kind', 'service_exec').exists()).toBe(false);
});

test('linking a database whose password is in OpenBao gives the app the reference, and takes away a URL it had from before', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop-db': { password: 'value-the-panel-never-sees' } };
    projectResolvesPublicly();
    await web.forceFill({ daemon_version: '0.2.0', deploy_secrets: true }).save();
    await projectDeployedEnv('shop', () => ({ APP_ENV: 'production', DATABASE_URL: 'postgres://app:old@10.0.0.9:5432/app' }));
    await projectDeployedEnv('shop-db', (env) => ({ ...env, POSTGRES_PASSWORD: 'bao://secret/shop-db#password' }));
    await projectOpenBao(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    for (const name of ['shop', 'shop-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    const nodes = await keyedNodes(project);

    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();

    const redeploy = lastCommand((c) => c.job.type === 'deploy')!.job;
    const link = await ProjectLink.query().sole();
    expect(link.state).toBe('applied');
    expect(link.error).toBeNull();
    expect(redeploy.env).not.toHaveProperty('DATABASE_URL');
    expect(redeploy.env).not.toHaveProperty('DB_PASSWORD');
    expect(redeploy.env.DB_HOST).toBe('172.17.0.1');
    expect(redeploy.secrets.wraps[0].env).toEqual({ DB_PASSWORD: 'password' });
    // The job keeps the reference; only the machine fetches the value.
    const kept = ((await DaemonJob.query().where('service', 'shop').latest().first())!.command as { job: Job }).job.env;
    expect(kept).not.toHaveProperty('DATABASE_URL');
    expect(kept).toMatchObject({ DB_PASSWORD: 'bao://secret/shop-db#password' });

    // The project page says why the app has no URL, rather than showing the link as applied and nothing else.
    (await actingAs(owner).get(`${base}/projects/${project.uid}`)).assertInertia((page) =>
        page
            .where('links.0.state', 'applied')
            .where(
                'links.0.note',
                'DATABASE_URL for shop can’t be built, because the database’s login is kept in OpenBao, which ServerOS never reads. Give shop the whole value as a reference to a secret (bao://…), or give the database a plain login.',
            ),
    );

    // Taking the link off takes away what it set, the reference to the database's password included: the app no longer fetches it.
    const before = projectCommands().length;
    (await actingAs(owner).delete(`${base}/projects/${project.uid}/links/${(await ProjectLink.query().sole()).id}`)).assertRedirect();

    const unlink = projectCommands()
        .slice(before)
        .filter((c) => c.job.type === 'deploy')
        .at(-1)!.job;
    expect(unlink.env).toEqual({ APP_ENV: 'production' });
    expect(unlink).not.toHaveProperty('secrets');
});

pestTest(
    'taking a link off removes the reference it set, even when the database’s password has moved or its deploy is gone',
    { 'the database’s password moved to another reference': ['moved'], 'the database’s deploy is gone': ['gone'] } as Record<string, [string]>,
    async (then) => {
        const [workspace, web, , base] = await projectSetup(true);
        const owner = await ownerOf(workspace);
        const bao = FakeOpenBao.install();
        bao.secrets = { 'secret/data/shop-db': { password: 'value-the-panel-never-sees' }, 'secret/data/shop-db-v2': { password: 'value-the-panel-never-sees' } };
        projectResolvesPublicly();
        await web.forceFill({ daemon_version: '0.2.0', deploy_secrets: true }).save();
        await projectDeployedEnv('shop', () => ({ APP_ENV: 'production' }));
        await projectDeployedEnv('shop-db', (env) => ({ ...env, POSTGRES_PASSWORD: 'bao://secret/shop-db#password' }));
        await projectOpenBao(workspace);
        const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
        for (const name of ['shop', 'shop-db']) {
            (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
        }
        const nodes = await keyedNodes(project);
        (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();
        expect(((await Placement.latestDeploy((await web.fresh())!, 'shop'))!.command as { job: Job }).job.env).toMatchObject({ DB_PASSWORD: 'bao://secret/shop-db#password' });

        if (then === 'moved') {
            await projectDeployedEnv('shop-db', (env) => ({ ...env, POSTGRES_PASSWORD: 'bao://secret/shop-db-v2#password' }));
        } else {
            await DaemonJob.query().where('service', 'shop-db').delete();
        }
        const before = projectCommands().length;
        (await actingAs(owner).delete(`${base}/projects/${project.uid}/links/${(await ProjectLink.query().sole()).id}`)).assertRedirect();

        const unlink = projectCommands()
            .slice(before)
            .filter((c) => c.job.type === 'deploy')
            .at(-1)!.job;
        expect(unlink.env).toEqual({ APP_ENV: 'production' });
        expect(unlink).not.toHaveProperty('secrets');
    },
);

test('linking a database whose password is in OpenBao keeps a URL the app holds as a reference of its own', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop-db': { password: 'value-the-panel-never-sees' }, 'secret/data/shop': { database_url: 'value-the-panel-never-sees' } };
    projectResolvesPublicly();
    await web.forceFill({ daemon_version: '0.2.0', deploy_secrets: true }).save();
    await projectDeployedEnv('shop', () => ({ APP_ENV: 'production', DATABASE_URL: 'bao://secret/shop#database_url' }));
    await projectDeployedEnv('shop-db', (env) => ({ ...env, POSTGRES_PASSWORD: 'bao://secret/shop-db#password' }));
    await projectOpenBao(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    for (const name of ['shop', 'shop-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    const nodes = await keyedNodes(project);

    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();

    const redeploy = lastCommand((c) => c.job.type === 'deploy')!.job;
    const link = await ProjectLink.query().sole();
    expect(link.state).toBe('applied');
    expect(link.error).toBeNull();
    expect(redeploy.env).not.toHaveProperty('DATABASE_URL');
    expect(redeploy.env).not.toHaveProperty('DB_PASSWORD');
    expect(Object.assign({}, ...(redeploy.secrets.wraps as Job[]).map((wrap) => wrap.env))).toEqual({ DB_PASSWORD: 'password', DATABASE_URL: 'database_url' });
    expect(((await DaemonJob.query().where('service', 'shop').latest().first())!.command as { job: Job }).job.env).toMatchObject({
        DATABASE_URL: 'bao://secret/shop#database_url',
        DB_PASSWORD: 'bao://secret/shop-db#password',
    });

    // Nothing to say: the app has its own URL.
    (await actingAs(owner).get(`${base}/projects/${project.uid}`)).assertInertia((page) => page.where('links.0.state', 'applied').where('links.0.note', null));
});

/** A MongoDB deployed with its password in OpenBao, next to shop, in a project with both. */
async function projectMongoInOpenBao(): Promise<[Workspace, Project, string]> {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const template = ServiceTemplateCatalog.make().find('mongodb')!;
    const spec: Job = JSON.parse(JSON.stringify((await TemplateDeployment.make(template, web, { service: 'docs-db', port: 27017, env: { MONGO_PASSWORD: 's3cret' } })).job()));
    spec.env.MONGO_PASSWORD = 'bao://secret/docs-db#password';
    await projectDeploy(web, 'docs-db', spec);
    await projectAddContainer((await web.fresh())!, { key: 'docker:mongo', name: 'serveros-docs-db-mongodb-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-docs-db' } });
    await projectOpenBao(workspace);
    const project = (await workspace.projects().create({ name: 'Docs' })) as Project;
    for (const name of ['shop', 'docs-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }

    return [workspace, project, base];
}

test('linking a MongoDB whose login is in OpenBao is refused, since its only setting is a URI the panel can’t build', async () => {
    const [workspace, project, base] = await projectMongoInOpenBao();
    const nodes = await keyedNodes(project);
    const before = projectCommands().length;

    (await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['docs-db'].id })).assertRedirect();

    const link = await ProjectLink.query().sole();
    expect(link.state).toBe('failed');
    expect(link.error).toBe(
        'The database’s login (MONGO_PASSWORD) is kept in OpenBao, which ServerOS never reads, so it can’t build MONGODB_URI for the app. Store the whole MONGODB_URI in OpenBao and give the app a reference to it, or give the database a plain login.',
    );
    expect(projectCommands().slice(before).filter((c) => c.job.type === 'deploy')).toEqual([]);
});

test('linking a MongoDB whose login is in OpenBao applies once the app holds the whole URI as a reference of its own', async () => {
    const [workspace, project, base] = await projectMongoInOpenBao();
    const owner = await ownerOf(workspace);
    const nodes = await keyedNodes(project);
    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['docs-db'].id })).assertRedirect();
    expect((await ProjectLink.query().sole()).state).toBe('failed');

    // As the refusal advises: the whole URI in OpenBao, and the app given a reference to it.
    await projectDeployedEnv('shop', (env) => ({ ...env, MONGODB_URI: 'bao://secret/shop#mongodb_uri' }));
    const before = projectCommands().length;
    await ProjectLinks.make().connect(await ProjectLink.query().sole(), owner);

    const link = await ProjectLink.query().sole();
    expect(link.state).toBe('applied');
    expect(link.error).toBeNull();
    expect(projectCommands().slice(before).filter((c) => c.job.type === 'deploy')).toEqual([]);
    expect(((await sole(DaemonJob.query().where('service', 'shop').get())).command as { job: Job }).job.env.MONGODB_URI).toBe('bao://secret/shop#mongodb_uri');
});

test('taking a link off leaves a MongoDB URI the app came to hold as a reference of its own, after the link first set a plain one', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const template = ServiceTemplateCatalog.make().find('mongodb')!;
    const spec: Job = JSON.parse(JSON.stringify((await TemplateDeployment.make(template, web, { service: 'docs-db', port: 27017, env: { MONGO_PASSWORD: 's3cret' } })).job()));
    await projectDeploy(web, 'docs-db', spec);
    await projectAddContainer((await web.fresh())!, { key: 'docker:mongo', name: 'serveros-docs-db-mongodb-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-docs-db' } });
    await projectOpenBao(workspace);
    const project = (await workspace.projects().create({ name: 'Docs' })) as Project;
    for (const name of ['shop', 'docs-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    const nodes = await keyedNodes(project);
    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['docs-db'].id })).assertRedirect();
    const latest = async (): Promise<Job> => ((await Placement.latestDeploy((await web.fresh())!, 'shop'))!.command as { job: Job }).job.env;
    let link = await ProjectLink.query().sole();
    expect(link.state).toBe('applied');
    expect(link.env).toEqual(['MONGODB_URI']);
    expect((await latest()).MONGODB_URI).toMatch(/^mongodb:\/\//);

    // The database's password moves to OpenBao, and the app swaps the URI for a reference to the whole of it.
    await projectDeployedEnv('docs-db', (env) => ({ ...env, MONGO_PASSWORD: 'bao://secret/docs-db#password' }));
    const app = (await Placement.latestDeploy((await web.fresh())!, 'shop'))!;
    const job = (app.command as { job: Job }).job;
    await app.forceFill({ command: { job: { ...job, env: { ...job.env, MONGODB_URI: 'bao://secret/shop#mongodb_uri' } } } }).save();
    await ProjectLinks.make().connect(await ProjectLink.query().sole(), owner);
    link = await ProjectLink.query().sole();
    expect(link.state).toBe('applied');
    expect(link.env).toEqual([]);

    const before = projectCommands().length;
    await ProjectLinks.make().disconnect(await ProjectLink.query().sole(), owner);

    expect(projectCommands().slice(before).filter((c) => c.job.type === 'deploy')).toEqual([]);
    expect((await latest()).MONGODB_URI).toBe('bao://secret/shop#mongodb_uri');
});

test('across two machines the app is connected over the project network once both are up', async () => {
    const [workspace, web, db, base] = await projectSetup();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(`${base}/projects`, { name: 'Shop' })).assertRedirect();
    const project = await Project.query().sole();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: db.id, name: 'shop-db' })).assertRedirect();

    const nodes = await keyedNodes(project);
    expect(nodes.shop.kind).toBe('app');
    expect(nodes['shop-db'].kind).toBe('database');
    expect(nodes['shop-db'].template).toBe('postgres');

    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();
    const link = await ProjectLink.query().sole();
    expect(link.state).toBe('pending');

    const prefix = project.prefix();
    const dbJob = lastCommand((c) => c.job.type === 'network' && c.machine === db.uid)!.job;
    expect(dbJob.network).toBe(project.uid);
    expect(dbJob.address).toBe(`${prefix}.3/24`);
    expect(dbJob.listen_port).toBe(51820);
    expect(dbJob.expose).toEqual([{ port: 5432, target: '127.0.0.1:5432' }]);

    await networkUp(web, 'web-public-key');
    await networkUp(db, 'db-public-key');

    const dbPeers = lastCommand((c) => c.machine === db.uid && c.job.type === 'network')!.job.peers;
    expect(dbPeers).toEqual([{ public_key: 'web-public-key', address: `${prefix}.2/32`, endpoint: '203.0.113.10:51820' }]);

    const redeploy = lastCommand((c) => c.job.type === 'deploy')!.job;
    expect(redeploy.service).toBe('shop');
    expect(redeploy.env.DATABASE_URL).toBe(`postgres://app:s3cret@${prefix}.3:5432/app`);
    expect(redeploy.env.APP_ENV).toBe('production');
    expect((await link.fresh())!.state).toBe('applied');
});

test('on one machine the app is connected straight away through the docker bridge', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;

    for (const name of ['shop', 'shop-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    const nodes = await keyedNodes(project);
    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();

    const redeploy = lastCommand((c) => c.job.type === 'deploy')!.job;
    expect(redeploy.env.DATABASE_URL).toBe('postgres://app:s3cret@172.17.0.1:5432/app');
    expect((await ProjectLink.query().sole()).state).toBe('applied');

    (await actingAs(owner).delete(`${base}/projects/${project.uid}/links/${(await ProjectLink.query().sole()).id}`)).assertRedirect();
    await projectDeploy(web, 'shop', redeploy);
    expect(await ProjectLink.query().count()).toBe(0);
});

test('adding a database from the toolbar deploys it and connects the app once it is up', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();

    (await actingAs(owner).post(`${base}/projects/${project.uid}/resources`, { kind: 'cache', machine: web.id })).assertRedirect().assertSessionHasNoErrors();

    const node = await sole(project.nodes().where('kind', 'cache').get());
    expect(node.template).toBe('valkey');
    expect((await ProjectLink.query().sole()).resource_node_id).toBe(node.id);

    const deploy = await sole(DaemonJob.query().where('service', node.name).get());
    await deploy.forceFill({ state: 'succeeded' }).save();
    await ProjectLinks.make().deployFinished((await deploy.fresh())!);

    const redeploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(redeploy.env.REDIS_HOST).toBe('172.17.0.1');
    expect(redeploy.env.REDIS_PORT).toBe(String((deploy.command as { job: Job }).job.port));
});

test('people outside the workspace can’t see or change its projects', async () => {
    const [workspace, , , base] = await projectSetup();
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const other = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(other)).get(`${base}/projects/${project.uid}`)).assertForbidden();
});

test('a staging copy gets its own database, the app without its domain, and the same connection', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const production = await project.production();

    (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: production.id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
            copy_data: true,
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    const staging = await sole(project.environments().where('name', 'Staging').get());
    expect(staging.source_id).toBe(production.id);
    const copies = Object.fromEntries((await staging.nodes().get()).map((node) => [node.kind, node]));
    expect(Object.keys(copies)).toHaveLength(2);
    expect(copies.app.machine_id).toBe(stage.id);
    expect(copies.app.name).toBe('shop-staging');
    expect(copies.database.name).toBe('shop-db-staging');
    expect(copies.database.data_state).toBe('waiting');

    const deploys = Object.fromEntries(projectCommands().filter((c) => c.job.type === 'deploy' && c.machine === stage.uid).map((c) => [c.job.service, c]));
    expect(deploys['shop-db-staging'].job.env.POSTGRES_PASSWORD).not.toBe('s3cret');
    expect(deploys['shop-staging'].job.commit).toBe('a'.repeat(40));
    expect(deploys['shop-staging'].job.domains).toEqual([]);
    expect(deploys['shop-staging'].job.env).toEqual({ APP_ENV: 'production' });

    const link = await sole(ProjectLink.query().where('app_node_id', copies.app.id).get());
    expect(link.resource_node_id).toBe(copies.database.id);
    expect(link.state).toBe('pending');

    const dbNetwork = lastCommand((c) => c.machine === db.uid && c.job.type === 'network')!.job;
    expect(dbNetwork.expose).toEqual([{ port: 5432, target: '127.0.0.1:5432' }]);
});

test('a staging copy of a database on another version than its template’s runs that version', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    // Made on PostgreSQL 16, as a database moved from Dokploy is.
    const spec = (await TemplateDeployment.make(ServiceTemplateCatalog.make().find('postgres')!, db, { service: 'shop-db', port: 5432, tag: '16-alpine' })).job();
    for (const job of await DaemonJob.query().where('machine_id', db.id).where('service', 'shop-db').get()) {
        const command = job.command as { job: Record<string, unknown> };
        await job.forceFill({ command: { job: { ...command.job, files: { ...(spec.files as Record<string, string>) } } } }).save();
    }

    (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
            copy_data: true,
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    const copy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-db-staging')!.job;
    expect(copy.files['compose.yaml']).toContain('image: postgres:16-alpine');
    expect(copy.files['compose.yaml']).not.toContain('postgres:17');
});

test('the copy is filled from production over the network, with the password kept out of the command', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
            copy_data: true,
        })
    ).assertRedirect();
    const copy = await sole(ProjectNode.query().where('name', 'shop-db-staging').get());

    const deploy = await sole(DaemonJob.query().where('service', 'shop-db-staging').get());
    await deploy.forceFill({ state: 'succeeded' }).save();
    await stage
        .forceFill({ inventory: { services: [{ key: 'docker:abc123', name: 'serveros-shop-db-staging-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db-staging' } }] } })
        .save();
    await ProjectData.make().deployFinished((await deploy.fresh())!);
    expect((await copy.fresh())!.data_state).toBe('waiting');

    await networkUp(stage, 'stage-public-key');
    await ProjectData.make().tick(now());

    const exec = lastCommand((c) => c.job.type === 'service_exec')!.job;
    const prefix = project.prefix();
    expect(exec.service).toBe('docker:abc123');
    expect(exec.env).toMatchObject({ SOURCE_HOST: `${prefix}.3`, SOURCE_PORT: '5432', SOURCE_PASSWORD: 's3cret', SOURCE_DB: 'app' });
    expect(exec.command).not.toContain('s3cret');
    expect(exec.command).toContain('pg_dump');
    expect((await copy.fresh())!.data_state).toBe('copying');

    const job = await sole(DaemonJob.query().where('kind', 'service_exec').get());
    await job.forceFill({ state: 'succeeded', result: { exit_code: 0 } }).save();
    await ProjectData.make().jobFinished((await job.fresh())!);
    expect((await copy.fresh())!.data_state).toBe('copied');
    expect((await copy.fresh())!.data_at).not.toBeNull();
});

test('production is never written into, and a copy that exits badly is marked failed', async () => {
    const [workspace, project] = await projectWithProduction();
    const original = await sole(project.nodes().where('name', 'shop-db').get());
    await ProjectData.make().start(original, await ownerOf(workspace));
    expect((await original.fresh())!.data_state).toBeNull();
    expect(await DaemonJob.query().where('kind', 'service_exec').exists()).toBe(false);

    (await actingAs(await ownerOf(workspace)).post(`${workspace.url()}/projects/${project.uid}/environments/${(await project.production()).id}/refresh`)).assertSessionHasErrors('environment');
});

test('promoting deploys production at the code staging runs, keeping production’s settings and domain', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const production = await project.production();
    (
        await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: production.id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
        })
    ).assertRedirect();
    const staging = await sole(project.environments().where('name', 'Staging').get());
    await projectDeploy(stage, 'shop-staging', {
        type: 'deploy',
        service: 'shop-staging',
        repo: 'https://github.com/acme/shop',
        commit: 'b'.repeat(40),
        env: { APP_ENV: 'staging', NEW_FLAG: '1' },
        domains: [],
        port: 3000,
    });

    const url = `${base}/projects/${project.uid}?from=${staging.id}&to=${production.id}`;
    (await actingAs(owner).get(url)).assertOk().assertInertia((page) => page.component('workspace/ProjectShow'));
    (await reloadOnly(owner, url, 'workspace/ProjectShow', 'promotion')).assertInertia((reload) =>
        reload
            .where('promotion.0.app', 'shop')
            .where('promotion.0.from', 'aaaaaaa')
            .where('promotion.0.to', 'bbbbbbb')
            .where('promotion.0.missing', ['NEW_FLAG'])
            .where('promotion.0.ready', true),
    );

    (await actingAs(owner).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: production.id })).assertRedirect().assertSessionHasNoErrors();
    const deploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(deploy.commit).toBe('b'.repeat(40));
    expect(deploy.domains).toEqual(['shop.example.com']);
    expect(deploy.env.APP_ENV).toBe('production');
    expect(deploy.env).not.toHaveProperty('NEW_FLAG');
    expect(deploy.env.DATABASE_URL).toContain('s3cret');
});

test('an app’s settings change from the canvas, but not the ones a connection writes', async () => {
    const [workspace, project, , , , base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const app = await sole(project.nodes().where('name', 'shop').get());

    const url = `${base}/projects/${project.uid}?app=${app.id}`;
    (await actingAs(owner).get(url)).assertOk();
    (await reloadOnly(owner, url, 'workspace/ProjectShow', 'settings')).assertInertia((reload) =>
        reload.where('settings.names.0', { name: 'APP_ENV', from: null, build: false }).where('settings.names.1', { name: 'DATABASE_URL', from: 'shop-db', build: false }),
    );

    (await actingAs(owner).patch(`${base}/projects/${project.uid}/nodes/${app.id}/settings`, { set: { DATABASE_URL: 'x' } })).assertSessionHasErrors('settings');

    (await actingAs(owner).patch(`${base}/projects/${project.uid}/nodes/${app.id}/settings`, { set: { MAIL_HOST: 'smtp.example.com' }, remove: ['APP_ENV'] }))
        .assertRedirect()
        .assertSessionHasNoErrors();
    const deploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(deploy.env.MAIL_HOST).toBe('smtp.example.com');
    expect(deploy.env).not.toHaveProperty('APP_ENV');
    expect(deploy.domains).toEqual(['shop.example.com']);
});

test('an environment set to refresh nightly is copied again once a day', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    (
        await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
        })
    ).assertRedirect();
    const staging = await sole(project.environments().where('name', 'Staging').get());
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/environments/${staging.id}`, { refresh: 'daily' })).assertSessionHasNoErrors();
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/environments/${(await project.production()).id}`, { refresh: 'daily' })).assertSessionHasErrors('refresh');

    const at = now();
    expect((await staging.fresh())!.refreshDue(at)).toBe(true);
    await ProjectData.make().tick(at);
    expect((await staging.fresh())!.refreshed_at).not.toBeNull();
    expect(await ProjectNode.query().where('name', 'shop-db-staging').value('data_state')).toBe('waiting');
    expect((await staging.fresh())!.refreshDue(at.addHours(12))).toBe(false);
    expect((await staging.fresh())!.refreshDue(at.addHours(24))).toBe(true);

    (await actingAs(owner).delete(`${base}/projects/${project.uid}/environments/${staging.id}`)).assertRedirect();
    expect(await ProjectNode.query().where('name', 'like', '%-staging').exists()).toBe(false);
    (await actingAs(owner).delete(`${base}/projects/${project.uid}/environments/${(await project.production()).id}`)).assertSessionHasErrors('environment');
});

test('an app only connects to services in its own environment', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    const prodDb = await sole(project.nodes().where('name', 'shop-db').get());
    const stagingApp = await sole(staging.nodes().where('kind', 'app').get());

    (await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/links`, { app: stagingApp.id, resource: prodDb.id })).assertSessionHasErrors('resource');
    expect(await ProjectLink.query().where('app_node_id', stagingApp.id).pluck('resource_node_id')).toEqual([await staging.nodes().where('kind', 'database').value('id')]);
});

test('a new database from the menu in Staging connects Staging’s apps only', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const staging = await makeStaging(workspace, project, web, db, stage, base);

    (await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/resources`, { kind: 'cache', machine: stage.id, environment: staging.id }))
        .assertRedirect()
        .assertSessionHasNoErrors();
    const cache = await sole(project.nodes().where('kind', 'cache').get());
    expect(cache.environment_id).toBe(staging.id);
    expect(await ProjectLink.query().where('resource_node_id', cache.id).pluck('app_node_id')).toEqual([await staging.nodes().where('kind', 'app').value('id')]);
});

test('an environment isn’t made on a machine without Docker', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    await stage.forceFill({ facts: { interfaces: [] }, inventory: { services: [] } }).save();

    (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
        })
    ).assertSessionHasErrors('form');
    expect(await project.environments().count()).toBe(1);
    expect(await DaemonJob.query().where('machine_id', stage.id).where('kind', 'deploy').exists()).toBe(false);
});

test('environment names are unique in a project, and Production can be renamed', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    await makeStaging(workspace, project, web, db, stage, base);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, { name: 'Staging', source: (await project.production()).id })).assertSessionHasErrors('name');
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/environments/${(await project.production()).id}`, { name: 'Live' })).assertSessionHasNoErrors();
    expect((await project.production()).name).toBe('Live');
});

test('on the same machine a copy is filled through Docker’s bridge without waiting for the network', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    await web.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    for (const name of ['shop', 'shop-db']) {
        (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name })).assertRedirect();
    }
    (await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, { name: 'Staging', source: (await project.production()).id, copy_data: true })).assertSessionHasNoErrors();

    const copy = await sole(ProjectNode.query().where('name', 'shop-db-staging').get());
    expect(copy.machine_id).toBe(web.id);
    await (await sole(DaemonJob.query().where('service', 'shop-db-staging').get())).forceFill({ state: 'succeeded' }).save();
    const services = ((web.inventory as { services: Record<string, unknown>[] }).services ?? []) as Record<string, unknown>[];
    await web
        .forceFill({
            inventory: {
                services: [
                    ...services,
                    { key: 'docker:copy1', name: 'serveros-shop-db-staging-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db-staging' } },
                ],
            },
        })
        .save();
    await ProjectData.make().start((await copy.fresh())!, owner);

    const exec = lastCommand((c) => c.job.type === 'service_exec')!.job;
    expect(exec.env.SOURCE_HOST).toBe('172.17.0.1');
    expect(exec.service).toBe('docker:copy1');
    expect(exec.timeout_secs).toBe(3600);
});

test('a copy on an old daemon, or one that exits badly, says why', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    await makeStaging(workspace, project, web, db, stage, base, true);
    const copy = await sole(ProjectNode.query().where('name', 'shop-db-staging').get());
    await (await sole(DaemonJob.query().where('service', 'shop-db-staging').get())).forceFill({ state: 'succeeded' }).save();
    await stage
        .forceFill({ inventory: { services: [{ key: 'docker:abc', name: 'serveros-shop-db-staging-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db-staging' } }] } })
        .save();
    await networkUp(stage, 'stage-key');

    await stage.forceFill({ daemon_version: '0.1.1-pre.30' }).save();
    await ProjectData.make().start((await copy.fresh())!, owner);
    expect((await copy.fresh())!.data_state).toBe('failed');
    expect((await copy.fresh())!.data_error).toContain('too old');

    await stage.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    await ProjectData.make().start((await copy.fresh())!, owner);
    const job = await sole(DaemonJob.query().where('kind', 'service_exec').get());
    await job.forceFill({ state: 'succeeded', result: { exit_code: 1 } }).save();
    await ProjectData.make().jobFinished((await job.fresh())!);
    expect((await copy.fresh())!.data_state).toBe('failed');
    expect((await copy.fresh())!.data_error).toContain('exit code 1');

    await (await copy.fresh())!.forceFill({ data_state: 'copying' }).save();
    const before = await DaemonJob.query().where('kind', 'service_exec').count();
    await ProjectData.make().refresh((await (await copy.fresh())!.related<ProjectEnvironment>('environment'))!, owner);
    expect(await DaemonJob.query().where('kind', 'service_exec').count()).toBe(before);
});

pestTest(
    'each database’s copy gets the original’s login by name, never in its command',
    {
        mysql: ['mysql', { MYSQL_ROOT_PASSWORD: 'rootpw', MYSQL_DATABASE: 'shopdb' }, { SOURCE_PASSWORD: 'rootpw', SOURCE_DB: 'shopdb', SOURCE_HOST: '10.64.1.3' }],
        mariadb: ['mariadb', { MARIADB_ROOT_PASSWORD: 'rootpw', MARIADB_DATABASE: 'shopdb' }, { SOURCE_PASSWORD: 'rootpw', SOURCE_DB: 'shopdb' }],
        mongodb: ['mongodb', { MONGO_USER: 'shopadmin', MONGO_PASSWORD: 'p@ss/word' }, { SOURCE_URI: 'mongodb://shopadmin:p%40ss%2Fword@10.64.1.3:3306/?authSource=admin' }],
    } as Record<string, [string, Record<string, string>, Record<string, string>]>,
    (template: string, env: Record<string, string>, expected: Record<string, string>) => {
        const sourceEnv = ProjectData.sourceEnv(template, env, '10.64.1.3', '3306');
        expect(sourceEnv).toMatchObject(expected);
        const command = ProjectData.command(template);
        for (const value of Object.values(env)) {
            expect(command).not.toContain(value);
        }
        expect(command.startsWith('set -e')).toBe(true);
    },
);

test('promoting refuses when nothing would change', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    await projectDeploy(stage, 'shop-staging', { type: 'deploy', service: 'shop-staging', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), env: [], domains: [], port: 3000 });

    (await actingAs(owner).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: (await project.production()).id })).assertSessionHasErrors('from');
    (await actingAs(owner).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: staging.id })).assertSessionHasErrors('to');
});

test('settings refuse bad names and a name both set and removed, an unchanged save deploys nothing, and a build-time one reaches the build', async () => {
    const [workspace, project, , , , base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const app = await sole(project.nodes().where('name', 'shop').get());
    const url = `${base}/projects/${project.uid}/nodes/${app.id}/settings`;

    for (const payload of [{ set: { '1BAD': 'x' } }, { set: { A: '1' }, remove: ['A'] }]) {
        (await actingAs(owner).patch(url, payload)).assertSessionHasErrors('settings');
    }

    const before = await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').count();
    (await actingAs(owner).patch(url, { set: { APP_ENV: 'production' } })).assertSessionHasNoErrors();
    expect(await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').count()).toBe(before);

    // A frontend build bakes VITE_ settings in, so the new build gets it too.
    (await actingAs(owner).patch(url, { set: { VITE_NAME: 'Shop' } })).assertSessionHasNoErrors();
    const deploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(deploy.env.VITE_NAME).toBe('Shop');
    expect(deploy.files?.['.env.production.local'] ?? '').toContain('VITE_NAME="Shop"');
});

test('deleting an environment with its services removes only its containers, data and all', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    await stage
        .forceFill({
            inventory: {
                services: [
                    { key: 'docker:s1', name: 'serveros-shop-db-staging-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db-staging' } },
                    { key: 'docker:s2', name: 'serveros-shop-staging-' + 'a'.repeat(12), kind: 'app', status: 'running', details: [] },
                    { key: 'docker:other', name: 'something-else', kind: 'container', status: 'running', details: [] },
                ],
            },
        })
        .save();

    await DaemonJob.query().where('machine_id', stage.id).update({ state: 'succeeded' });

    (await actingAs(await ownerOf(workspace)).delete(`${base}/projects/${project.uid}/environments/${staging.id}`, { remove_services: true })).assertRedirect();

    const removed = projectCommands().filter((c) => c.job.type === 'service_remove');
    expect(removed.map((c) => c.job.service).sort()).toEqual(['docker:s1', 'docker:s2']);
    expect(removed.every((c) => c.machine === stage.uid && c.job.delete_data === true)).toBe(true);
    expect(await project.environments().pluck('name')).toEqual(['Production']);
    expect((await staging.fresh())!.removing_at).not.toBeNull();

    await stage.forceFill({ inventory: { services: [{ key: 'docker:other', name: 'something-else', kind: 'container', status: 'running', details: [] }] } }).save();
    await artisan('projects:tick').assertSuccessful();
    expect(await staging.fresh()).toBeNull();
    expect(await project.nodes().count()).toBe(2);
});

test('people who can’t manage machines, or outside the workspace, can’t change environments', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const outsider = await ownerOf(await WorkspaceFactory.new().create());

    for (const who of [viewer, outsider]) {
        (await actingAs(who).post(`${base}/projects/${project.uid}/environments/${staging.id}/refresh`)).assertForbidden();
        (await actingAs(who).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: (await project.production()).id })).assertForbidden();
        (await actingAs(who).delete(`${base}/projects/${project.uid}/environments/${staging.id}`)).assertForbidden();
    }
    expect(await staging.fresh()).not.toBeNull();
});

test('a project from before environments gets its Production when opened', async () => {
    const [workspace, , , base] = await projectSetup();
    const project = (await workspace.projects().create({ name: 'Old' })) as Project;
    expect(await project.environments().count()).toBe(0);

    (await actingAs(await ownerOf(workspace)).get(`${base}/projects/${project.uid}`)).assertInertia((page) => page.where('environments.0.name', 'Production'));
});

test('a pull request gets its own environment on the preview machine, at its code, with its own address', async () => {
    const [, project, , , stage] = await projectWithPreviews();

    (await pullRequest('opened', 12, 'c'.repeat(40))).assertStatus(202);

    const preview = await sole(project.environments().where('pull_request', 12).get());
    expect(preview.name).toBe('PR #12');
    expect(preview.head).toBe('c'.repeat(40));
    const nodes = await preview.nodes().get();
    expect([...new Set(nodes.map((node) => node.machine_id))]).toEqual([stage.id]);

    const app = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-pr-12')!.job;
    expect(app.commit).toBe('c'.repeat(40));
    expect(app.domains).toEqual(['shop-pr-12.preview.example.com']);
    expect(app.env).not.toHaveProperty('DATABASE_URL');
    expect(projectCommands().some((c) => c.job.type === 'deploy' && c.job.service === 'shop-db-pr-12')).toBe(true);
});

test('new commits deploy the preview again, and closing removes it with its services', async () => {
    const [, project, , , stage] = await projectWithPreviews();
    await pullRequest('opened', 12, 'c'.repeat(40));
    const preview = await sole(project.environments().where('pull_request', 12).get());
    await projectDeploy(stage, 'shop-pr-12', lastCommand((c) => (c.job.service ?? null) === 'shop-pr-12')!.job);

    (await pullRequest('synchronize', 12, 'd'.repeat(40))).assertStatus(202);
    const redeploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-pr-12')!.job;
    expect(redeploy.commit).toBe('d'.repeat(40));
    expect(redeploy.domains).toEqual(['shop-pr-12.preview.example.com']);
    expect((await preview.fresh())!.head).toBe('d'.repeat(40));

    await stage.forceFill({ inventory: { services: [{ key: 'docker:pr1', name: 'serveros-shop-pr-12-' + 'd'.repeat(12), kind: 'app', status: 'running', details: [] }] } }).save();
    (await pullRequest('closed', 12, 'd'.repeat(40))).assertStatus(202);
    expect((await preview.fresh())!.removing_at).not.toBeNull();
    expect((await preview.fresh())!.pull_request).toBeNull();
    expect(lastCommand((c) => c.job.type === 'service_remove')!.job.service).toBe('docker:pr1');
});

test('pull requests from forks get no preview, and there are never more open than the limit', async () => {
    const [workspace, project] = await projectWithPreviews({ limit: 1 });

    (await pullRequest('opened', 5, 'e'.repeat(40), 'stranger/shop')).assertOk();
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(0);

    await pullRequest('opened', 6, 'e'.repeat(40));
    await pullRequest('opened', 7, 'f'.repeat(40));
    expect(await project.environments().whereNotNull('pull_request').pluck('pull_request')).toEqual([6]);
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'project.preview_skipped').exists()).toBe(true);

    await pullRequest('reopened', 6, 'e'.repeat(40));
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(1);
});

test('previews need GitHub connected and a machine with Docker, and stop when turned off or when whoever turned them on can’t manage machines', async () => {
    const [workspace, project, , , stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/previews`, { enabled: true, repo: 'acme/shop', machine: stage.id })).assertSessionHasErrors('repo');
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/previews`, { enabled: true, repo: 'not a repo', machine: stage.id })).assertSessionHasErrors('repo');
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/previews`, { enabled: true, repo: 'acme/shop', machine: stage.id, domain: 'not a domain' })).assertSessionHasErrors('domain');

    const { config } = await import('@tests/harness');
    config({ 'services.github_app.webhook_secret': 'hook-secret' });
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/previews`, { enabled: false })).assertSessionHasNoErrors();
    await pullRequest('opened', 9, 'a'.repeat(40));
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(0);

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    (await actingAs(admin).patch(`${base}/projects/${project.uid}/previews`, { enabled: true, repo: 'acme/shop', machine: stage.id })).assertSessionHasNoErrors();
    await workspace.members().updateExistingPivot(admin.id, { role: 'viewer' });
    await pullRequest('opened', 9, 'a'.repeat(40));
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(0);
});

test('a pull request never runs its own Compose file: a project whose app is built from its repository’s Compose file gets no preview', async () => {
    const [workspace, project, web] = await projectWithPreviews();
    await runsOwnCompose(web, 'shop');
    const before = projectCommands().length;

    (await pullRequest('opened', 91, 'b'.repeat(40))).assertStatus(202).assertJson({ projects: 1 });

    expect(await project.environments().whereNotNull('pull_request').count()).toBe(0);
    expect(projectCommands().length).toBe(before);
    const skipped = await sole(Activity.query().where('workspace_id', workspace.id).where('action', 'project.preview_skipped').get());
    expect((skipped.meta as Record<string, string>).reason).toContain('shop runs its repository’s own Compose file');
});

test('a preview of an app built from its repository’s Compose file isn’t deployed again with new commits', async () => {
    const [workspace, project, , , stage] = await projectWithPreviews();
    await pullRequest('opened', 12, 'c'.repeat(40));
    const preview = await sole(project.environments().where('pull_request', 12).get());
    await projectDeploy(stage, 'shop-pr-12', lastCommand((c) => (c.job.service ?? null) === 'shop-pr-12')!.job);
    await runsOwnCompose(stage, 'shop-pr-12');
    const before = projectCommands().length;

    (await pullRequest('synchronize', 12, 'd'.repeat(40))).assertStatus(202);

    expect(projectCommands().length).toBe(before);
    expect((await preview.fresh())!.head).toBe('c'.repeat(40));
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'project.preview_skipped').exists()).toBe(true);
});

test('containers are matched by their exact deploy, never by a name that merely starts the same', async () => {
    const machine = await MachineFactory.new().create();
    await machine
        .forceFill({
            inventory: {
                services: [
                    { key: 'docker:a', name: 'serveros-shop-' + 'a'.repeat(12), details: [] },
                    { key: 'docker:b', name: 'serveros-shop-db-postgres-1', details: { compose_project: 'serveros-shop-db' } },
                    { key: 'docker:c', name: 'serveros-shop-staging-' + 'b'.repeat(12), details: [] },
                    { key: 'docker:d', name: 'serveros-shop-staging-2-' + 'c'.repeat(12), details: [] },
                    { key: 'docker:e', name: 'serveros-shop-db-staging-postgres-1', details: { compose_project: 'serveros-shop-db-staging' } },
                ],
            },
        })
        .save();

    const keys = (name: string) => Placement.containers(machine, name).map((service) => service.key);
    expect(keys('shop')).toEqual(['docker:a']);
    expect(keys('shop-db')).toEqual(['docker:b']);
    expect(keys('shop-staging')).toEqual(['docker:c']);
    expect(keys('shop-staging-2')).toEqual(['docker:d']);
    expect(keys('shop-db-staging')).toEqual(['docker:e']);
});

test('a copy leaves out settings that reach the original’s services, and says so', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const last = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    await projectDeploy(web, 'shop', {
        ...last,
        env: { ...last.env, REPORTS_DB: 'postgres://app:s3cret@10.0.0.9/app', REDIS_HOST: '10.0.0.9', STRIPE_KEY: 'sk_live_x' },
        domains: ['shop.example.com'],
    });

    const response = (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
        })
    )
        .assertSessionHasNoErrors()
        .assertSessionHas('project_notes');

    const copy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-staging')!.job;
    expect(Object.keys(copy.env)).toEqual(['APP_ENV', 'STRIPE_KEY']);
    const notes = response.session!.get<string[]>('project_notes', []);
    expect(notes[0]).toContain('REPORTS_DB');
    expect(notes[0]).toContain('REDIS_HOST');
    expect(notes[0]).toContain('DATABASE_URL');
});

test('two connections applied one after the other both end up in the app', async () => {
    const [workspace, web, , base] = await projectSetup(true);
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop-db' })).assertRedirect();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/resources`, { kind: 'cache', machine: web.id })).assertRedirect();
    const nodes = await keyedNodes(project, 'kind');

    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.app.id, resource: nodes.database.id })).assertRedirect();
    const cache = await sole(DaemonJob.query().where('service', nodes.cache.name).get());
    await cache.forceFill({ state: 'succeeded' }).save();
    await ProjectLinks.make().deployFinished((await cache.fresh())!);

    const last = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(Object.keys(last.env)).toEqual(expect.arrayContaining(['DATABASE_URL', 'REDIS_HOST', 'APP_ENV']));
});

test('a copy that never reports back, or whose job finished unseen, is settled by the tick', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    await makeStaging(workspace, project, web, db, stage, base, true);
    const copy = await sole(ProjectNode.query().where('name', 'shop-db-staging').get());
    const job = await projectDeploy(stage, 'x', {});
    await job.forceFill({ kind: 'service_exec', state: 'succeeded', result: { exit_code: 0 } }).save();

    await copy.forceFill({ data_state: 'copying', data_job_id: job.id }).save();
    await ProjectData.make().tick(now());
    expect((await copy.fresh())!.data_state).toBe('copied');

    await job.forceFill({ state: 'running', created_at: now().subHours(2) }).save();
    await (await copy.fresh())!.forceFill({ data_state: 'copying' }).save();
    await ProjectData.make().tick(now());
    expect((await copy.fresh())!.data_state).toBe('failed');

    await (await copy.fresh())!.forceFill({ data_state: 'copying', data_job_id: randomUUID() }).save();
    await ProjectData.make().tick(now());
    expect((await copy.fresh())!.data_state).toBe('failed');
});

test('an environment whose machine is offline is removed once it’s back, and given up on after a day', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    await DaemonJob.query().where('machine_id', stage.id).update({ state: 'succeeded' });
    await stage
        .forceFill({
            last_seen_at: now().subDay(),
            inventory: { services: [{ key: 'docker:s1', name: 'serveros-shop-db-staging-postgres-1', details: { compose_project: 'serveros-shop-db-staging' } }] },
        })
        .save();

    await actingAs(await ownerOf(workspace)).delete(`${base}/projects/${project.uid}/environments/${staging.id}`, { remove_services: true });
    expect(projectCommands().some((c) => c.job.type === 'service_remove')).toBe(false);
    expect(await staging.fresh()).not.toBeNull();

    await stage.forceFill({ last_seen_at: now() }).save();
    await artisan('projects:tick');
    expect(lastCommand((c) => c.job.type === 'service_remove')!.job.service).toBe('docker:s1');

    await (await staging.fresh())!.forceFill({ removing_at: now().subDays(2) }).save();
    await artisan('projects:tick');
    expect(await staging.fresh()).toBeNull();
    const leftovers = await sole(Activity.query().where('action', 'project.environment_leftovers').get());
    expect((leftovers.meta as { names: string[] }).names).toContain('shop-db-staging on stage-1');
});

test('turning previews off removes the open ones, and a pull request closed later still removes its preview', async () => {
    const [workspace, project, , , , base] = await projectWithPreviews();
    await pullRequest('opened', 1, 'a'.repeat(40));
    await pullRequest('opened', 2, 'b'.repeat(40));
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(2);

    (await actingAs(await ownerOf(workspace)).patch(`${base}/projects/${project.uid}/previews`, { enabled: false })).assertSessionHasNoErrors();
    expect(await project.environments().whereNotNull('pull_request').count()).toBe(0);
    expect(await ProjectEnvironment.query().whereNotNull('removing_at').count()).toBe(2);
});

test('previews get none of Production’s secrets, a new APP_KEY, and an address that keeps the pull request’s number', async () => {
    const [, , web] = await projectWithPreviews();
    const last = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    await projectDeploy(web, 'shop', {
        ...last,
        env: { APP_ENV: 'production', APP_KEY: 'base64:prod', STRIPE_SECRET: 'sk_live', MAIL_PASSWORD: 'pw', MAIL_HOST: 'smtp' },
        domains: ['shop.example.com'],
    });

    await pullRequest('opened', 77, 'c'.repeat(40));
    const preview = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-pr-77')!.job;
    expect(Object.keys(preview.env)).toEqual(['APP_ENV', 'MAIL_HOST', 'APP_KEY']);
    expect(preview.env.APP_KEY.startsWith('base64:')).toBe(true);
    expect(preview.env.APP_KEY).not.toBe('base64:prod');

    const long = 'a'.repeat(70);
    expect(Previews.address(long, 1234, 'p.example.com')).toBe('a'.repeat(55) + '-pr-1234.p.example.com');
    expect(Previews.address(long, 1234, 'p.example.com').split('.')[0].length).toBe(63);
});

test('previews also drop credentials carried in URLs, webhook addresses and known token formats', async () => {
    const [, , web] = await projectWithPreviews();
    const last = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    await projectDeploy(web, 'shop', {
        ...last,
        env: {
            AMQP_URL: 'amqp://user:pass@mq:5672',
            CLOUDINARY_URL: 'cloudinary://123:abc@acme',
            SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T1/B2/xyz',
            ALERTS_HOOK: 'https://discord.com/api/webhooks/1/abc',
            GH: 'ghp_' + 'a'.repeat(36),
            OPENAI: 'sk-' + 'b'.repeat(40),
            PUBLIC_URL: 'https://example.com',
            MAIL_HOST: 'smtp',
        },
    });

    await pullRequest('opened', 78, 'd'.repeat(40));
    const preview = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop-pr-78')!.job;
    expect(preview.env).toStrictEqual({ PUBLIC_URL: 'https://example.com', MAIL_HOST: 'smtp' });
    expect(Object.keys(preview.env)).toEqual(['PUBLIC_URL', 'MAIL_HOST']);
});

test('a promote is all or nothing: one app that can’t deploy stops them all, and unrelated environments are refused', async () => {
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const staging = await makeStaging(workspace, project, web, db, stage, base);
    await projectDeploy(stage, 'shop-staging', { type: 'deploy', service: 'shop-staging', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40), env: [], domains: [], port: 3000 });
    await web.forceFill({ last_seen_at: now().subDay() }).save();
    const before = await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').count();

    (await actingAs(owner).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: (await project.production()).id })).assertSessionHasErrors('from');
    expect(await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').count()).toBe(before);

    const other = (await project.environments().create({ name: 'QA', position: 3, source_id: (await project.production()).id })) as ProjectEnvironment;
    (await actingAs(owner).post(`${base}/projects/${project.uid}/promote`, { from: staging.id, to: other.id })).assertSessionHasErrors('to');
});

test('the add dialog’s list of deploys is only worked out when asked for', async () => {
    const [workspace, project, , , , base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const url = `${base}/projects/${project.uid}`;
    (await actingAs(owner).get(url)).assertInertia((page) => page.missing('candidates'));
    (await reloadOnly(owner, url, 'workspace/ProjectShow', 'candidates')).assertInertia((reload) => reload.has('candidates'));
});

test('a database added from the menu on another machine is offered on the network at once, before its deploy finishes', async () => {
    const [workspace, web, db, base] = await projectSetup();
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();

    (await actingAs(owner).post(`${base}/projects/${project.uid}/resources`, { kind: 'database', machine: db.id })).assertRedirect().assertSessionHasNoErrors();
    const deploy = await sole(DaemonJob.query().where('machine_id', db.id).where('kind', 'deploy').where('state', 'queued').get());
    const port = Math.trunc(Number((deploy.command as { job: Job }).job.port));

    const network = lastCommand((c) => c.machine === db.uid && c.job.type === 'network')!.job;
    expect(network.expose).toEqual([{ port, target: `127.0.0.1:${port}` }]);
});

test('an AI app can set up a project: create it, put deploys on it, connect the app and add a cache', async () => {
    const [workspace] = await projectSetup(true);
    await workspace.forceFill({ mcp_call_limit_override: -1 }).save();
    const key = await mcpKey(workspace);

    const created = await mcpCall(workspace, key, 'create_project', { name: 'Shop' });
    expect(created.error, created.text).toBe(false);
    expect((created.data as Job).environments[0].name).toBe('Production');
    const project = await sole(workspace.projects().get());

    expect((await mcpCall(workspace, key, 'add_to_project', { project: 'shop', machine: 'web-1', service: 'nope' })).text).toContain('What can be added: shop-db, shop');
    for (const name of ['Shop', 'serveros-shop-db-postgres-1']) {
        const added = await mcpCall(workspace, key, 'add_to_project', { project: (project as Project).uid, machine: 'web-1', service: name });
        expect(added.error, added.text).toBe(false);
    }

    const connected = await mcpCall(workspace, key, 'connect_project_app', { project: 'Shop', app: 'shop', resource: 'shop-db' });
    expect(connected.error, connected.text).toBe(false);
    expect((connected.data as Job).connection.state).toBe('applied');
    expect((connected.data as Job).connection.settings).toContain('DATABASE_URL');
    expect(JSON.stringify(connected.data)).not.toContain('s3cret');
    const redeploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(redeploy.env.DATABASE_URL).toBe('postgres://app:s3cret@172.17.0.1:5432/app');

    const cache = await mcpCall(workspace, key, 'add_project_resource', { project: 'Shop', kind: 'cache', machine: 'web-1' });
    expect(cache.error, cache.text).toBe(false);
    expect((cache.data as Job).added.template).toBe('valkey');

    const view = (await mcpCall(workspace, key, 'get_project', { project: 'Shop' })).data as Job;
    expect(view.parts.map((p: Job) => p.name)).toHaveLength(3);
    expect(view.connections).toHaveLength(2);
    expect(((await mcpCall(workspace, key, 'list_projects')).data as Job).projects[0]).toMatchObject({ name: 'Shop', apps: 1, resources: 2 });
    expect((await sole(Activity.query().where('action', 'project.link').get())).meta).toMatchObject({ via: 'mcp' });
});

test('an app’s environment variables change from its own page, but not the ones a connection writes', async () => {
    const [workspace, project, web, , , base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const url = `${base}/machines/${web.id}/apps/shop/variables`;

    (await actingAs(owner).getJson(url))
        .assertOk()
        .assertJsonPath('deployed', true)
        .assertJsonPath('names.0', { name: 'APP_ENV', from: null, build: false })
        .assertJsonPath('names.1', { name: 'DATABASE_URL', from: 'shop-db', build: false });

    (await actingAs(owner).putJson(url, { set: { DATABASE_URL: 'x' } })).assertUnprocessable();

    (await actingAs(owner).putJson(url, { set: { MAINTENANCE: 'true' } })).assertOk().assertJsonPath('changed', ['MAINTENANCE']);
    const deploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    expect(deploy.env.MAINTENANCE).toBe('true');
    expect(deploy.env.APP_ENV).toBe('production');
    expect(deploy.domains).toEqual(['shop.example.com']);

    const dbMachine = (await sole(project.nodes().where('name', 'shop-db').get())).machine_id;
    (await actingAs(owner).getJson(`${base}/machines/${dbMachine}/apps/shop-db/variables`)).assertNotFound();
});

test('an app whose deploys all failed shows as failed, keeps its settings to fix, and deletes without touching the machine', async () => {
    const [workspace, web, , base] = await projectSetup();
    const owner = await ownerOf(workspace);
    await web.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    const failed = await projectDeploy(web, 'vote', { type: 'deploy', service: 'vote', repo: 'https://github.com/acme/vote', commit: 'c'.repeat(40), env: { MAINTENANCE: 'false' }, port: 3001 });
    await failed.forceFill({ state: 'failed' }).save();
    const project = (await workspace.projects().create({ name: 'Vote' })) as Project;
    const node = (await project.nodes().create({ environment_id: (await project.production()).id, machine_id: web.id, name: 'vote', kind: 'app' })) as ProjectNode;

    (await actingAs(owner).get(`${base}/projects/${project.uid}`)).assertInertia((page) => page.where('nodes.0.status', null).where('nodes.0.failed', true).where('nodes.0.href', null));

    const url = `${base}/machines/${web.id}/apps/vote/variables`;
    (await actingAs(owner).getJson(url)).assertOk().assertJsonPath('names.0.name', 'MAINTENANCE');
    (await actingAs(owner).putJson(url, { set: { MAINTENANCE: 'true' } })).assertOk();
    const deploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'vote')!.job;
    expect(deploy.env.MAINTENANCE).toBe('true');
    expect(deploy.commit).toBe('c'.repeat(40));

    const sent = projectCommands().length;
    (await actingAs(owner).delete(`${base}/projects/${project.uid}/nodes/${node.id}`, { delete: true })).assertRedirect().assertSessionHasNoErrors();
    expect(await ProjectNode.query().find(node.id)).toBeNull();
    expect(projectCommands().slice(sent).filter((c) => c.job.type === 'service_remove')).toEqual([]);
});

test('deleting an app from a project removes every version of it from the machine, without deploying it again', async () => {
    const [workspace, project, web, , , base] = await projectWithProduction();
    const owner = await ownerOf(workspace);
    const inventory = { ...(web.inventory as { services: Record<string, unknown>[] }) };
    inventory.services = [
        ...inventory.services,
        { key: 'docker:shop-old', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', status: 'stopped', origin: 'created', details: { managed: 'true' } },
    ];
    await web.forceFill({ inventory }).save();
    const app = await sole(project.nodes().where('name', 'shop').get());
    const url = `${base}/projects/${project.uid}/nodes/${app.id}`;

    (await actingAs(owner).delete(url, { delete: true, confirm: 'nope' })).assertSessionHasErrors('confirm');
    expect(await ProjectNode.query().find(app.id)).not.toBeNull();

    const sent = projectCommands().length;
    (await actingAs(owner).delete(url, { delete: true, confirm: 'shop', delete_data: true })).assertRedirect().assertSessionHasNoErrors();

    const after = projectCommands().slice(sent);
    expect(await ProjectNode.query().find(app.id)).toBeNull();
    expect(await ProjectLink.query().where('app_node_id', app.id).exists()).toBe(false);
    expect(after.filter((c) => c.job.type === 'deploy' && c.job.service === 'shop')).toEqual([]);
    expect(after.find((c) => c.job.service === 'docker:shop-old')!.job).toMatchObject({ type: 'service_remove', delete_data: false });
    expect(after.find((c) => c.job.service === 'docker:shop')!.job.type).toBe('adopt');
});

test('the projects list shows each environment’s app, stack, machine, domain, status and who deployed it', async () => {
    const [workspace, web, db, base] = await projectSetup();
    const owner = await ownerOf(workspace);
    const job = (
        await TemplateDeployment.make(ServiceTemplateCatalog.make().find('nextjs')!, web, {
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: 'b'.repeat(40),
            domain: 'shop.example.com',
        })
    ).job();
    await projectDeploy(web, 'shop', JSON.parse(JSON.stringify(job)));
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const production = await project.production();
    await project.nodes().create({ environment_id: production.id, machine_id: web.id, name: 'shop', kind: 'app' });
    await project.nodes().create({ environment_id: production.id, machine_id: db.id, name: 'shop-db', kind: 'database', template: 'postgres' });
    await project.environments().create({ name: 'Staging', position: 1, source_id: production.id });

    (await actingAs(owner).get(`${base}/projects`)).assertInertia((page) =>
        page
            .component('workspace/Projects')
            .where('projects.0.name', 'Shop')
            .where('projects.0.environments.0.name', 'Production')
            .where('projects.0.environments.0.kind', { slug: 'nextjs', name: 'Next.js' })
            .where('projects.0.environments.0.machine.name', 'web-1')
            .where('projects.0.environments.0.domain', 'shop.example.com')
            .where('projects.0.environments.0.state', 'live')
            .where('projects.0.environments.0.by.name', owner.name)
            .where('projects.0.environments.0.stack.0', { name: 'shop-db', kind: 'database', template: 'postgres', label: 'PostgreSQL', image: null, icon: null })
            .where('projects.0.environments.1.name', 'Staging')
            .where('projects.0.environments.1.state', null)
            .where('projects.0.environments.1.stack', []),
    );
});

test('a shared database lists each app even if only one has a service page', async () => {
    const [workspace, web, db, base] = await projectSetup();
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const env = await project.production();
    const resource = await project.nodes().create({ environment_id: env.id, machine_id: db.id, name: 'shop-db', kind: 'database', template: 'postgres' });
    for (const name of ['shop', 'worker', 'reports']) {
        const node = await project.nodes().create({ environment_id: env.id, machine_id: web.id, name, kind: 'app' });
        await project.links().create({ app_node_id: node.id, resource_node_id: resource.id });
    }

    const page = (await actingAs(await ownerOf(workspace)).get(`${base}/projects/${project.uid}`)).assertOk();
    const nodes = new Map((page.inertiaProps('nodes') as { id: number; name: string; href: string | null }[]).map((node) => [node.id, node]));
    const links = (page.inertiaProps('links') as { app: number; resource: number }[]).filter((link) => link.resource === resource.id);
    const apps = Object.fromEntries(links.map((link) => [nodes.get(link.app)!.name, nodes.get(link.app)!.href]));

    expect(apps).toEqual({ shop: workspace.url(`machines/${web.id}/services/docker:shop`), worker: null, reports: null });
});

test('the project list, stack and map link to the web container and share its icon', async () => {
    const [workspace, web, , base] = await projectSetup();
    const owner = await ownerOf(workspace);
    await web.forceFill({
        service_icons: { 'app:shop': 'shop.png', 'container:serveros-api-web-1': 'api.png' },
        inventory: { services: [
            ...(web.inventory!.services as unknown[]),
            { key: 'docker:worker', name: 'serveros-api-worker-1', ports: [], details: { compose_project: 'serveros-api', image: 'worker:1' } },
            { key: 'docker:web', name: 'serveros-api-web-1', ports: [8080], details: { compose_project: 'serveros-api', image: 'web:1' } },
            { key: 'docker:db', name: 'serveros-data-db-1', details: { compose_project: 'serveros-data', image: 'postgres:16' } },
        ] },
    }).save();
    await projectDeploy(web, 'api', { type: 'deploy', service: 'api', compose_file: 'compose.yaml', port: 8080 });
    const project = await workspace.projects().create({ name: 'Shop' }) as Project;
    const env = await project.production();
    for (const name of ['shop', 'api', 'data']) {
        await project.nodes().create({ environment_id: env.id, machine_id: web.id, name, kind: 'app' });
    }
    const shop = publicStorageUrl('shop.png');
    const api = publicStorageUrl('api.png');
    (await actingAs(owner).get(`${base}/projects`)).assertInertia((page) => page
        .where('projects.0.environments.0.icon', shop)
        .where('projects.0.environments.0.stack.0.icon', api)
        .where('projects.0.environments.0.stack.1.icon', null)
        .where('projects.0.environments.0.stack.1.image', 'postgres:16'));
    (await actingAs(owner).get(`${base}/projects/${project.uid}`)).assertInertia((page) => page
        .where(`overview.${env.id}.icon`, shop)
        .where('nodes.2.icon', shop)
        .where('nodes.0.icon', api)
        .where('nodes.0.image', 'web:1')
        .where('nodes.0.href', workspace.url(`machines/${web.id}/services/docker:web`)));
});

test('a failed first deploy keeps its custom icon without linking to a missing container', async () => {
    const [workspace, web, , base] = await projectSetup();
    await web.forceFill({ service_icons: { 'app:demo': 'demo.png' } }).save();
    const job = await projectDeploy(web, 'demo', { type: 'deploy', service: 'demo', repo: 'https://github.com/acme/demo', commit: 'b'.repeat(40) });
    await job.forceFill({ state: 'failed' }).save();
    const project = await workspace.projects().create({ name: 'Demo' }) as Project;
    await project.nodes().create({ environment_id: (await project.production()).id, machine_id: web.id, name: 'demo', kind: 'app' });
    const owner = await ownerOf(workspace);
    (await actingAs(owner).get(`${base}/projects/${project.uid}`)).assertInertia((page) => page
        .where('nodes.0.icon', publicStorageUrl('demo.png')).where('nodes.0.href', null));
    await web.forceFill({ service_icons: {} }).save();
    (await actingAs(owner).get(`${base}/projects`)).assertInertia((page) => page.where('projects.0.environments.0.icon', null));
});

test('a project shows as deploying while a deploy runs, stopped when its app is stopped, and down when its only deploy failed', async () => {
    const [workspace, web, , base] = await projectSetup();
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project.nodes().create({ environment_id: (await project.production()).id, machine_id: web.id, name: 'shop', kind: 'app' });
    const state = async () => (await actingAs(owner).get(`${base}/projects`)).inertiaProps('projects.0.environments.0.state');

    expect(await state()).toBe('live');

    const running = await projectDeploy(web, 'shop', { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40) });
    await running.forceFill({ state: 'running' }).save();
    expect(await state()).toBe('deploying');

    await running.forceFill({ state: 'succeeded' }).save();
    await web.forceFill({ inventory: { services: [{ key: 'docker:shop', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'exited', details: [] }] } }).save();
    expect(await state()).toBe('stopped');

    const failed = await projectDeploy(web, 'vote', { type: 'deploy', service: 'vote', repo: 'https://github.com/acme/vote', commit: 'c'.repeat(40) });
    await failed.forceFill({ state: 'failed' }).save();
    const vote = (await workspace.projects().create({ name: 'Vote' })) as Project;
    await vote.forceFill({ created_at: now().addMinute() }).save();
    await vote.nodes().create({ environment_id: (await vote.production()).id, machine_id: web.id, name: 'vote', kind: 'app' });

    (await actingAs(owner).get(`${base}/projects`)).assertInertia((page) => page.where('projects.0.name', 'Vote').where('projects.0.environments.0.state', 'down'));
});

test('an app’s framework is told from the template it was deployed from, and a repository’s own Dockerfile tells nothing', async () => {
    const [, web] = await projectSetup();
    const catalog = ServiceTemplateCatalog.make();
    const facts = new ProjectFacts();
    const job = async (slug: string, input: Record<string, unknown> = {}) =>
        new DaemonJob({
            command: {
                job: JSON.parse(
                    JSON.stringify((await TemplateDeployment.make(catalog.find(slug)!, web, { service: 'x', repo: 'https://github.com/acme/x', commit: 'e'.repeat(40), ...input })).job()),
                ),
            },
        });

    expect(facts.kindOf(await job('nextjs'))).toEqual({ slug: 'nextjs', name: 'Next.js' });
    expect(facts.kindOf(await job('node'))).toEqual({ slug: 'node', name: 'Node.js' });
    expect(facts.kindOf(await job('laravel', { php: '8.3' }))).toEqual({ slug: 'laravel', name: 'Laravel' });
    expect(facts.kindOf(await job('ghost'))).toEqual({ slug: 'ghost', name: 'Ghost' });
    expect(facts.kindOf(new DaemonJob({ command: { job: { type: 'deploy', repo: 'https://github.com/acme/x', commit: 'f'.repeat(40), dockerfile: 'Dockerfile' } } }))).toBeNull();
    expect(facts.kindOf(null)).toBeNull();
});

test('a project page gives each service its state, framework, domain, port and page, and each environment a summary', async () => {
    const [workspace, project, web] = await projectWithPreviews();
    const production = await project.production();
    const pr = (await project.environments().create({ name: 'PR #7', position: 1, source_id: production.id })) as ProjectEnvironment;
    await pr.forceFill({ pull_request: 7 }).save();

    (await actingAs(await ownerOf(workspace)).get(`${workspace.url()}/projects/${project.uid}`)).assertInertia((page) =>
        page
            .component('workspace/ProjectShow')
            .where('nodes.0.name', 'shop')
            .where('nodes.0.state', 'live')
            .where('nodes.0.domain', 'shop.example.com')
            .where('nodes.0.port', 3000)
            .where('nodes.0.machine.name', 'web-1')
            .where('nodes.0.href', workspace.url(`machines/${web.id}/services/docker:shop`))
            .where('nodes.1.name', 'shop-db')
            .where('nodes.1.software', { slug: 'postgres', name: 'PostgreSQL' })
            .where('nodes.1.domain', null)
            .where(`overview.${production.id}.state`, 'live')
            .where(`overview.${production.id}.domain`, 'shop.example.com')
            .where(`overview.${production.id}.stack.0.name`, 'shop-db')
            .where('members.0.name', 'web-1')
            .where('members.1.name', 'db-1')
            .where('previews.open', 1),
    );
});
