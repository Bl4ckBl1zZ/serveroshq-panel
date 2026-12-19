/**
 * The helpers tests/Feature/ProjectsTest.php defines at file level (projectSetup, projectMachine,
 * projectDeploy, projectCommands, networkUp, projectWithProduction, makeStaging, pullRequest,
 * projectWithPreviews, runsOwnCompose), shared with MovedMachine.test.ts.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, type TestResponse } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Job = Record<string, any>;

export const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

export async function projectMachine(workspace: Workspace, name: string, ip: string, services: Record<string, unknown>[]): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: ip });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            inventory: { services },
            facts: { docker_version: '27.3.1', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
        })
        .save();

    return machine;
}

export async function projectDeploy(machine: Machine, service: string, job: Job): Promise<DaemonJob> {
    const workspace = await machine.related<Workspace>('workspace');

    return DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        command: { job },
        result: [],
    });
}

/** @return [workspace, web, db, base url] */
export async function projectSetup(sameMachine = false): Promise<[Workspace, Machine, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const web = await projectMachine(workspace, 'web-1', '203.0.113.10', [
        { key: 'docker:shop', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: [] },
        ...(sameMachine ? [{ key: 'docker:pg', name: 'serveros-shop-db-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db' } }] : []),
    ]);
    const db = sameMachine
        ? web
        : await projectMachine(workspace, 'db-1', '203.0.113.20', [
              { key: 'docker:pg', name: 'serveros-shop-db-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db' } },
          ]);

    await projectDeploy(web, 'shop', { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), env: { APP_ENV: 'production' }, port: 3000 });
    const template = ServiceTemplateCatalog.make().find('postgres')!;
    const spec = (await TemplateDeployment.make(template, db, { service: 'shop-db', port: 5432, env: { POSTGRES_PASSWORD: 's3cret' } })).job();
    await projectDeploy(db, 'shop-db', JSON.parse(JSON.stringify(spec)));

    return [workspace, web, db, workspace.url()];
}

/** Every job sent to the gateway's /commands, with the machine's uid. */
export function projectCommands(): { machine: string; job: Job }[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => ({ machine: request.url().split('/')[4] ?? '', job: JSON.parse(request.body()).command.job as Job }));
}

export function lastCommand(match: (c: { machine: string; job: Job }) => boolean): { machine: string; job: Job } | undefined {
    return projectCommands().findLast(match);
}

export async function networkUp(machine: Machine, key: string): Promise<void> {
    const job = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'network').latest().first())!;
    await job.forceFill({ state: 'succeeded', result: { public_key: key } }).save();
    await ProjectNetwork.make().jobFinished((await job.fresh())!);
}

/** @return [workspace, project, web, db, stage, base] */
export async function projectWithProduction(): Promise<[Workspace, Project, Machine, Machine, Machine, string]> {
    const [workspace, web, db, base] = await projectSetup();
    const stage = await projectMachine(workspace, 'stage-1', '203.0.113.30', []);
    for (const machine of [web, db, stage]) {
        await machine.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    }
    const owner = await ownerOf(workspace);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project.production();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();
    (await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: db.id, name: 'shop-db' })).assertRedirect();
    const nodes = await keyedNodes(project);
    (await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id })).assertRedirect();
    await networkUp(web, 'web-public-key');
    await networkUp(db, 'db-public-key');
    const redeploy = lastCommand((c) => c.job.type === 'deploy' && c.job.service === 'shop')!.job;
    // The queued job and its successful redeploy must sort in the same order on second-precision databases.
    await DaemonJob.query().where('machine_id', web.id).where('kind', 'deploy').where('service', 'shop').update({ created_at: now().subSecond() });
    await projectDeploy(web, 'shop', { ...redeploy, domains: ['shop.example.com'] });

    return [workspace, (await project.fresh())!, web, db, stage, base];
}

export async function keyedNodes(project: Project, by: 'name' | 'kind' = 'name') {
    const nodes = await project.nodes().get();
    return Object.fromEntries(nodes.map((node) => [node[by], node]));
}

export async function makeStaging(workspace: Workspace, project: Project, web: Machine, db: Machine, stage: Machine, base: string, copyData = false): Promise<ProjectEnvironment> {
    (
        await actingAs(await ownerOf(workspace)).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
            copy_data: copyData,
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    return project.environments().where('name', 'Staging').sole();
}

export function pullRequest(action: string, number: number, head: string, headRepo = 'acme/shop'): Promise<TestResponse> {
    const body = JSON.stringify({
        action,
        installation: { id: 42 },
        repository: { full_name: 'acme/shop' },
        pull_request: { number, title: 'Fix the cart', head: { sha: head, repo: { full_name: headRepo } } },
    });

    return call(
        'POST',
        '/api/github/webhook',
        {},
        {},
        {},
        {
            CONTENT_TYPE: 'application/json',
            HTTP_X_GITHUB_EVENT: 'pull_request',
            HTTP_X_HUB_SIGNATURE_256: 'sha256=' + createHmac('sha256', 'hook-secret').update(body).digest('hex'),
        },
        body,
    );
}

/** @return [workspace, project, web, db, stage, base] */
export async function projectWithPreviews(settings: Record<string, unknown> = {}): Promise<[Workspace, Project, Machine, Machine, Machine, string]> {
    config({ 'services.github_app.webhook_secret': 'hook-secret' });
    const [workspace, project, web, db, stage, base] = await projectWithProduction();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    (
        await actingAs(await ownerOf(workspace)).patch(`${base}/projects/${project.uid}/previews`, {
            enabled: true,
            repo: 'acme/shop',
            machine: stage.id,
            copy_data: false,
            domain: 'preview.example.com',
            limit: 2,
            ...settings,
        })
    ).assertSessionHasNoErrors();

    return [workspace, (await project.fresh())!, web, db, stage, base];
}

export async function runsOwnCompose(machine: Machine, service: string): Promise<void> {
    for (const job of await DaemonJob.query().where('machine_id', machine.id).where('service', service).get()) {
        const command = job.command as { job: Job };
        await job.forceFill({ command: { job: { ...command.job, compose_file: 'deploy/compose.preview.yaml', dockerfile: null } } }).save();
    }
}

/** $page->reloadOnly($keys, ...): the partial reload the client makes for those props. */
export async function reloadOnly(user: User, url: string, component: string, keys: string): Promise<TestResponse> {
    const client = actingAs(user).withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Partial-Component': component, 'X-Inertia-Partial-Data': keys });
    const response = await client.get(url);
    client.flushHeaders();

    return response;
}
