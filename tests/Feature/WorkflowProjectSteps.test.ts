/** tests/Feature/WorkflowProjectStepsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, pestTest, withoutDefer } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { ProjectData } from '@/server/support/Projects/ProjectData';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowInputs } from '@/server/support/Workflows/WorkflowInputs';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response('ok') });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const engine = () => WorkflowEngine.make();

async function wfpSetup(): Promise<[Workspace, Machine, Project, ProjectEnvironment, ProjectEnvironment]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.40',
            facts: { docker_version: '27.3.1', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
            inventory: {
                services: [
                    {
                        key: 'docker:copy1',
                        name: 'serveros-shop-db-staging-postgres-1',
                        kind: 'container',
                        status: 'running',
                        details: { compose_project: 'serveros-shop-db-staging' },
                    },
                ],
            },
        })
        .save();

    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const production = await project.production();
    const staging = (await project.environments().create({ name: 'Staging', position: 1, source_id: production.id })) as ProjectEnvironment;

    const postgres = ServiceTemplateCatalog.make().find('postgres')!;
    for (const [name, password] of Object.entries({ 'shop-db': 's3cret', 'shop-db-staging': 'other' })) {
        const spec = (await TemplateDeployment.make(postgres, machine, { service: name, port: name === 'shop-db' ? 5432 : 5433, env: { POSTGRES_PASSWORD: password } })).job();
        await wfpDeploy(machine, name, JSON.parse(JSON.stringify(spec)));
    }
    await wfpDeploy(machine, 'shop', {
        type: 'deploy',
        service: 'shop',
        repo: 'https://github.com/acme/shop',
        commit: 'a'.repeat(40),
        env: { APP_ENV: 'production' },
        domains: ['shop.example.com'],
        port: 3000,
    });
    await wfpDeploy(machine, 'shop-staging', {
        type: 'deploy',
        service: 'shop-staging',
        repo: 'https://github.com/acme/shop',
        commit: 'b'.repeat(40),
        env: { APP_ENV: 'staging' },
        domains: [],
        port: 3000,
    });

    const node = async (env: ProjectEnvironment, name: string, kind: string, template: string | null, origin: ProjectNode | null) => {
        const n = new ProjectNode();
        await n
            .forceFill({
                project_id: project.id,
                environment_id: env.id,
                machine_id: machine.id,
                name,
                kind,
                template,
                origin_id: origin?.id ?? null,
            })
            .save();
        return n;
    };
    const app = await node(production, 'shop', 'app', null, null);
    const db = await node(production, 'shop-db', 'database', 'postgres', null);
    await node(staging, 'shop-staging', 'app', null, app);
    await node(staging, 'shop-db-staging', 'database', 'postgres', db);

    return [workspace, machine, project, production, staging];
}

async function wfpDeploy(machine: Machine, service: string, job: Row): Promise<DaemonJob> {
    const workspace = (await machine.related<Workspace>('workspace'))!;
    return (await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        command: { job },
        result: [],
    })) as DaemonJob;
}

async function wfpRun(workspace: Workspace, kind: string, rules: Row): Promise<WorkflowRun> {
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 't', kind: 'trigger', x: 0, y: 0, rules: { event: 'manual' } },
            { id: 's', kind, x: 0, y: 200, rules },
            { id: 'ok', kind: 'alert', x: 0, y: 400, rules: { subject: 'Worked' } },
            { id: 'bad', kind: 'alert', x: 200, y: 400, rules: { subject: 'Failed' } },
        ],
        edges: [
            { id: 'e1', source: 't', port: 'out', target: 's' },
            { id: 'e2', source: 's', port: 'out', target: 'ok' },
            { id: 'e3', source: 's', port: 'failed', target: 'bad' },
        ],
    });
    const workflow = (await workspace.workflows().create({ name: 'Flow', graph, enabled: true, run_as: workspace.owner_id, trigger: 'manual' })) as Workflow;

    const run = (await engine().start(workflow, 'manual', 'By hand', {}, await ownerOf(workspace), false))!;
    await run.refresh();
    return run;
}

async function wfpFinish(job: DaemonJob, state: string, result: Row = {}): Promise<void> {
    await job.forceFill({ state, result, finished_at: now() }).save();
    await ProjectData.make().jobFinished((await job.fresh())!);
    await engine().jobFinished((await job.fresh())!);
}

const fresh = async (run: WorkflowRun) => (await run.fresh())!;

test('the steps need a project in the workspace and the right environments', async () => {
    const [workspace, , project, production, staging] = await wfpSetup();
    const other = (await (await WorkspaceFactory.new().create()).projects().create({ name: 'Theirs' })) as Project;

    const problems = async (kind: string, rules: Row) =>
        (
            await WorkflowSteps.problems(
                WorkflowSteps.clean({
                    nodes: [
                        { id: 't', kind: 'trigger', rules: { event: 'manual' } },
                        { id: 's', kind, rules },
                    ],
                    edges: [],
                }),
                workspace,
            )
        ).s ?? null;

    expect(await problems('copy_data', {})).toBe('Choose a project.');
    expect(await problems('copy_data', { project: other.id, environment: staging.id })).toBe('Choose a project.');
    expect(await problems('copy_data', { project: project.id })).toBe('Choose the environment to copy data into.');
    expect(await problems('copy_data', { project: project.id, environment: production.id })).toContain('Choose a copy');
    expect(await problems('copy_data', { project: project.id, environment: staging.id })).toBeNull();
    expect(await problems('promote', { project: project.id, from: staging.id, to: staging.id })).toBe('Choose two different environments.');
    expect(await problems('promote', { project: project.id, from: staging.id })).toBe('Choose the environment it goes to.');
    expect(await problems('promote', { project: project.id, from: staging.id, to: production.id })).toBeNull();
});

test('copying data waits for the copy, with a longer timeout, and goes on when it worked', async () => {
    const [workspace, , project, , staging] = await wfpSetup();
    const run = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });

    const job = await DaemonJob.query().where('kind', 'service_exec').sole();
    expect(run.steps.s.state).toBe('running');
    expect(run.steps.s.timeout).toBe(WorkflowEngine.COPY_TIMEOUT_MINUTES);
    expect(run.steps.s.message).toContain('Copying 1 database from Production into Staging');
    expect(job.only(['workflow_run_id', 'workflow_node'])).toEqual({ workflow_run_id: run.id, workflow_node: 's' });
    expect(((job.command as Row).job as { env: Row }).env.SOURCE_HOST).toBe('172.17.0.1');

    const steps = run.steps;
    steps.s.startedAt = now().subMinutes(50).getTimestamp();
    await run.forceFill({ steps, started_at: now().subMinutes(50) }).save();
    await engine().tick();
    expect((await fresh(run)).steps.s.state).toBe('running');

    await wfpFinish(job, 'succeeded', { exit_code: 0 });
    await run.refresh();
    expect(run.steps.s.state).toBe('succeeded');
    expect(run.steps.s.message).toBe('Data copied');
    expect(run.steps).toHaveProperty('ok');
    expect(run.steps).not.toHaveProperty('bad');
    expect(await ProjectNode.query().where('name', 'shop-db-staging').value('data_state')).toBe('copied');
});

test('a copy that exits badly takes the failed path, and one that never reports times out at 70 minutes', async () => {
    const [workspace, , project, , staging] = await wfpSetup();
    const run = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });
    await wfpFinish(await DaemonJob.query().where('kind', 'service_exec').sole(), 'succeeded', { exit_code: 1 });

    await run.refresh();
    expect(run.steps.s.state).toBe('failed');
    expect(run.steps.s.message).toContain('exit code 1');
    expect(run.steps).toHaveProperty('bad');

    const again = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });
    const steps = again.steps;
    steps.s.startedAt = now().subMinutes(71).getTimestamp();
    await again.forceFill({ steps, started_at: now().subMinutes(71) }).save();
    await engine().tick();
    expect((await fresh(again)).steps.s).toMatchObject({ state: 'failed', message: 'The machine didn’t report back within 70 minutes.' });
});

test('copying into an environment with no database to copy fails and says so', async () => {
    const [workspace, , project, , staging] = await wfpSetup();
    await staging.nodes().where('kind', 'database').delete();

    const run = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });
    expect(run.steps.s).toMatchObject({ state: 'failed', message: 'There’s no database in it to copy into.' });
    expect(run.steps).toHaveProperty('bad');
});

test('promoting waits on each deploy and follows how they went', async () => {
    const [workspace, , project, production, staging] = await wfpSetup();
    const run = await wfpRun(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });

    const deploy = await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').where('state', '!=', 'succeeded').sole();
    const job = (deploy.command as Row).job as Row;
    expect(run.steps.s.state).toBe('running');
    expect(deploy.workflow_run_id).toBe(run.id);
    expect(job.commit).toBe('b'.repeat(40));
    expect(job.domains).toEqual(['shop.example.com']);
    expect((job.env as Row).APP_ENV).toBe('production');

    await wfpFinish(deploy, 'succeeded');
    expect((await fresh(run)).steps.s).toMatchObject({ state: 'succeeded', message: 'Promoted' });

    const machine = (await workspace.machines().first())!;
    await wfpDeploy(machine, 'shop-staging', { type: 'deploy', service: 'shop-staging', repo: 'https://github.com/acme/shop', commit: 'c'.repeat(40), env: [], domains: [], port: 3000 });
    const failing = await wfpRun(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });
    await wfpFinish(await DaemonJob.query().where('kind', 'deploy').where('service', 'shop').where('workflow_run_id', failing.id).sole(), 'failed');
    expect((await fresh(failing)).steps.s.state).toBe('failed');
    expect((await fresh(failing)).steps).toHaveProperty('bad');
});

test('with nothing to promote the step goes straight on', async () => {
    const [workspace, machine, project, production, staging] = await wfpSetup();
    await wfpDeploy(machine, 'shop-staging', { type: 'deploy', service: 'shop-staging', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), env: [], domains: [], port: 3000 });

    const run = await wfpRun(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });
    expect(run.steps.s).toMatchObject({ state: 'succeeded', message: 'Nothing to promote: every app is already at that code.' });
    expect(run.steps).toHaveProperty('ok');
});

test('a step pointed at another workspace’s project fails without touching it', async () => {
    const [workspace] = await wfpSetup();
    const [, , theirs, , theirStaging] = await wfpSetup();

    const run = await wfpRun(workspace, 'copy_data', { project: theirs.id, environment: theirStaging.id });
    expect(run.steps.s).toMatchObject({ state: 'failed', message: 'The project is gone; choose another.' });
    expect(await DaemonJob.query().where('kind', 'service_exec').exists()).toBe(false);
});

test('the staging templates fill in the first project’s copy, and the editor gets projects to choose from', async () => {
    const [workspace, , project, production, staging] = await wfpSetup();

    const refresh = await WorkflowTemplates.build('staging-refresh', workspace);
    const copy = refresh.graph.nodes.find((n) => n.kind === 'copy_data')!;
    expect(copy.rules).toMatchObject({ project: project.id, environment: staging.id });

    const promote = await WorkflowTemplates.build('staging-promote', workspace);
    const step = promote.graph.nodes.find((n) => n.kind === 'promote')!;
    expect(step.rules).toMatchObject({ project: project.id, from: staging.id, to: production.id });
    expect(step.title).toBe('Promote to Production');

    expect((await WorkflowInputs.options(workspace)).projects).toEqual([
        {
            id: project.id,
            name: 'Shop',
            environments: [
                { id: production.id, name: 'Production', source: null },
                { id: staging.id, name: 'Staging', source: production.id },
            ],
        },
    ]);
});

pestTest(
    'a command that exits badly takes the failed path, and one that works goes on',
    {
        'exits 0': [0, 'out'],
        'exits 1': [1, 'failed'],
    },
    async (code: number, port: string) => {
        const [workspace, machine] = await wfpSetup();
        await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
        await machine
            .forceFill({ inventory: { services: [{ key: 'docker:app1', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: { managed: 'true' } }] } })
            .save();

        const run = await wfpRun(workspace, 'command', { machine_id: String(machine.id), service: 'docker:app1', command: 'php artisan migrate --force' });
        await wfpFinish(await DaemonJob.query().where('kind', 'service_exec').sole(), 'succeeded', { exit_code: code });

        const step = (await fresh(run)).steps.s;
        expect(step.port).toBe(port);
        if (code !== 0) {
            expect(step.message).toContain(`exit code ${code}`);
        }
    },
);

test('a copy already running (a nightly refresh) is waited on, not mistaken for an empty environment', async () => {
    const [workspace, , project, , staging] = await wfpSetup();
    await ProjectData.make().refresh(staging, await ownerOf(workspace));
    const job = await DaemonJob.query().where('kind', 'service_exec').sole();

    const run = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });
    expect(run.steps.s.state).toBe('running');
    expect(run.steps.s.jobs).toEqual([job.id]);
    expect(await DaemonJob.query().where('kind', 'service_exec').count()).toBe(1);

    await wfpFinish(job, 'succeeded', { exit_code: 0 });
    expect((await fresh(run)).steps.s.state).toBe('succeeded');
});

test('a copy that couldn’t start fails the step and says why', async () => {
    const [workspace, machine, project, , staging] = await wfpSetup();
    await machine.forceFill({ daemon_version: '0.1.1-pre.30' }).save();

    const run = await wfpRun(workspace, 'copy_data', { project: project.id, environment: staging.id });
    expect(run.steps.s.state).toBe('failed');
    expect(run.steps.s.message).toContain('too old');
    expect(run.steps).toHaveProperty('bad');
});

test('a promote that can’t deploy fails instead of saying there was nothing to promote, and unrelated environments are refused', async () => {
    const [workspace, machine, project, production, staging] = await wfpSetup();
    await machine.forceFill({ last_seen_at: now().subDay() }).save();

    const run = await wfpRun(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });
    expect(run.steps.s.state).toBe('failed');
    expect(run.steps.s.message).toMatch(/^Nothing was promoted\. shop:/);
    expect(run.steps).toHaveProperty('bad');

    const qa = (await project.environments().create({ name: 'QA', position: 2, source_id: production.id })) as ProjectEnvironment;
    expect(
        await WorkflowSteps.problems(
            WorkflowSteps.clean({
                nodes: [
                    { id: 't', kind: 'trigger', x: 0, y: 0, rules: { event: 'manual' } },
                    { id: 's', kind: 'promote', x: 0, y: 200, rules: { project: project.id, from: staging.id, to: qa.id } },
                ],
                edges: [{ id: 'e', source: 't', port: 'out', target: 's' }],
            }),
            workspace,
        ),
    ).toHaveProperty('s');
});
