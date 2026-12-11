/** tests/Feature/WorkflowHostControlTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, withoutDefer } from '@tests/harness';

type Bag = Record<string, unknown>;
type Graph = { nodes: Bag[]; edges: Bag[] };

const WHC_REPO = 'https://github.com/acme/shop';

const WHC_OTHER_REPO = 'https://git.example.net/someone/else.git';

const engine = () => WorkflowEngine.make();
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const jobOf = (job: DaemonJob): Bag => (job.command as Bag).job as Bag;

async function whcDeployed(machine: Machine, service: string, job: Bag): Promise<DaemonJob> {
    const workspace = (await machine.related<Workspace>('workspace'))!;
    return (await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id,
        kind: 'deploy', service, state: 'succeeded', log: [], result: [],
        command: { job: { type: 'deploy', service, ...job } },
    })) as DaemonJob;
}

/**
 * Production and its copy Staging. The app in both runs its repository's own Compose file,
 * deployed from the dashboard by the owner.
 */
async function whcProject(): Promise<[Workspace, Machine, Project, ProjectEnvironment, ProjectEnvironment]> {
    config({ 'serveros.coming_soon': false, 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    Notification.fake();
    withoutDefer();

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: 'v0.2.0', facts: { docker_version: '27.3.1' },
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [] },
    }).save();

    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const production = await project.production();
    const staging = (await project.environments().create({ name: 'Staging', position: 1, source_id: production.id })) as ProjectEnvironment;

    const compose = { repo: WHC_REPO, files: [], compose_file: 'compose.yaml', dockerfile: null, port: 3000 };
    await whcDeployed(machine, 'shop', { ...compose, commit: 'a'.repeat(40), env: { APP_ENV: 'production' }, domains: ['shop.example.com'] });
    await whcDeployed(machine, 'shop-staging', { ...compose, commit: 'b'.repeat(40), env: { APP_ENV: 'staging' }, domains: [] });

    const node = async (env: ProjectEnvironment, name: string, origin: ProjectNode | null): Promise<ProjectNode> => {
        const n = new ProjectNode();
        await n.forceFill({
            project_id: project.id, environment_id: env.id, machine_id: machine.id,
            name, kind: 'app', template: null, origin_id: origin?.id ?? null,
        }).save();
        return n;
    };
    const app = await node(production, 'shop', null);
    await node(staging, 'shop-staging', app);

    return [workspace, machine, project, production, staging];
}

function whcGraph(kind: string, rules: Bag, event = 'manual'): Graph {
    return {
        nodes: [
            { id: 't', kind: 'trigger', rules: { event } },
            { id: 's', kind, rules },
        ],
        edges: [{ source: 't', port: 'out', target: 's' }],
    };
}

/** A workflow the owner saved in the dashboard. */
async function whcOwnersWorkflow(workspace: Workspace, kind: string, rules: Bag, event = 'manual'): Promise<Workflow> {
    const created = await actingAs(await ownerOf(workspace)).post(workspace.url() + '/workflows', { template: 'blank' });
    created.assertRedirect();
    const workflow = (await workspace.workflows().latest('id').firstOrFail()) as Workflow;
    await workflow.forceFill({ name: 'Ship', graph: WorkflowSteps.clean(whcGraph(kind, rules, event) as never), trigger: event, enabled: true }).save();
    await Auth.logout();

    return workflow.refresh();
}

async function whcProductionDeploys(machine: Machine): Promise<number> {
    return DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', 'shop').where('state', 'queued').count();
}

async function whcLatestRun(): Promise<WorkflowRun> {
    return (await WorkflowRun.query().latest('id').firstOrFail()) as WorkflowRun;
}

test('a workflow saved and run by a key that can’t run commands promotes nothing into an app that runs its own Compose file', async () => {
    const [workspace, machine, project, production, staging] = await whcProject();
    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);

    // The staging copy becomes a Dockerfile app from another repository: nothing there controls the machine.
    const replaced = await mcpCall(workspace, writeOnly, 'deploy_from_git', {
        machine: 'web-1', repo: WHC_OTHER_REPO, ref: 'c'.repeat(40), name: 'shop-staging', port: 3000, replace: true,
    });
    expect(replaced.error, replaced.text).toBe(false);
    await (await DaemonJob.query().findOrFail((replaced.data as Bag).jobId as string)).forceFill({ state: 'succeeded', finished_at: now() }).save();

    expect((await mcpCall(workspace, writeOnly, 'create_workflow', { template: 'blank', name: 'Ship' })).error).toBe(false);
    const saved = await mcpCall(workspace, writeOnly, 'update_workflow', { workflow: 'Ship', graph: whcGraph('promote', { project: project.id, from: staging.id, to: production.id }) });
    expect(saved.error, saved.text).toBe(false);
    expect(((await workspace.workflows().sole()) as Workflow).host_control).toBe(false);

    await ((await workspace.workflows().sole()) as Workflow).forceFill({ agent_access: 'ask' }).save();
    const ran = await mcpCall(workspace, writeOnly, 'run_workflow', { workflow: 'Ship' });
    expect(ran.error, ran.text).toBe(false);
    // A person's approval runs it with the access the asking key had.
    await AgentRuns.make().approve(await whcLatestRun(), await ownerOf(workspace));

    const run = await whcLatestRun();
    expect(await whcProductionDeploys(machine)).toBe(0);
    expect(run.host_control).toBe(false);
    expect(run.steps.s.state).toBe('failed');
    expect(run.steps.s.message).toContain('Nothing was promoted');

    // On its schedule, with no key in sight, it still deploys nothing there.
    await engine().start((await workspace.workflows().sole()) as Workflow, 'schedule', 'On schedule', {}, null, false);
    expect(await whcProductionDeploys(machine)).toBe(0);
});

test('the owner’s workflow doesn’t carry another repository into the Compose app when nobody is looking', async () => {
    const [workspace, machine, project, production, staging] = await whcProject();
    const workflow = await whcOwnersWorkflow(workspace, 'promote', { project: project.id, from: staging.id, to: production.id }, 'schedule');
    expect(workflow.host_control).toBe(true);

    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);
    for (const repo of [WHC_OTHER_REPO, WHC_REPO + '.git']) {
        const replaced = await mcpCall(workspace, writeOnly, 'deploy_from_git', {
            machine: 'web-1', repo, ref: 'c'.repeat(40), name: 'shop-staging', port: 3000, replace: true,
        });
        expect(replaced.error, replaced.text).toBe(false);
        await (await DaemonJob.query().findOrFail((replaced.data as Bag).jobId as string)).forceFill({ state: 'succeeded', finished_at: now() }).save();

        const run = (await engine().start(workflow, 'schedule', 'On schedule', {}, null, false))!;
        await run.refresh();
        expect(await whcProductionDeploys(machine)).toBe(0);
        expect(run.steps.s.state).toBe('failed');
        expect(run.steps.s.message).toContain('doesn’t run that repository’s Compose file');
    }
});

test('the owner’s workflow still promotes a Compose app from its own copy, but not for a key that can’t run commands', async () => {
    const [workspace, machine, project, production, staging] = await whcProject();
    const workflow = await whcOwnersWorkflow(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });

    await workflow.forceFill({ agent_access: 'ask' }).save();
    const ran = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'run_workflow', { workflow: 'Ship' });
    expect(ran.error, ran.text).toBe(false);
    await AgentRuns.make().approve(await whcLatestRun(), await ownerOf(workspace));
    expect(await whcProductionDeploys(machine)).toBe(0);
    expect((await whcLatestRun()).steps.s.state).toBe('failed');
    expect((await workflow.refresh()).host_control).toBe(true);

    const run = (await engine().start(workflow, 'schedule', 'On schedule', {}, null, false))!;
    await run.refresh();
    const deploy = (await DaemonJob.query().where('machine_id', machine.id).where('service', 'shop').where('state', 'queued').sole()) as DaemonJob;
    expect(run.steps.s.state).toBe('running');
    expect(jobOf(deploy).compose_file).toBe('compose.yaml');
    expect(jobOf(deploy).repo).toBe(WHC_REPO);
    expect(jobOf(deploy).commit).toBe('b'.repeat(40));
});

test('saving the owner’s workflow through a key that can’t run commands takes its access away, and saving it in the dashboard gives it back', async () => {
    const [workspace, , project, production, staging] = await whcProject();
    const workflow = await whcOwnersWorkflow(workspace, 'promote', { project: project.id, from: staging.id, to: production.id });
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'admin' });

    const saved = await mcpCall(workspace, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE]), 'update_workflow', { workflow: 'Ship', description: 'Mine now' });
    expect(saved.error, saved.text).toBe(false);
    expect((await workflow.refresh()).host_control).toBe(false);

    (await actingAs(await ownerOf(workspace)).put(workspace.url() + `/workflows/${workflow.id}`, {
        name: 'Ship', description: null, enabled: true, graph: workflow.graph as unknown as Bag,
    })).assertSessionHasNoErrors();
    expect((await workflow.refresh()).host_control).toBe(true);
});

test('a redeploy step takes a new commit for a Compose app only from a push, and never for a key that can’t run commands', async () => {
    const [workspace, machine] = await whcProject();
    const rules = { machine_id: machine.id, service: 'shop' };
    const workflow = await whcOwnersWorkflow(workspace, 'redeploy', rules, 'webhook');
    const data = { repo: 'acme/shop', commit: 'd'.repeat(40) };

    let run = (await engine().start(workflow, 'webhook', 'Webhook', data, null, false))!;
    await run.refresh();
    expect(await whcProductionDeploys(machine)).toBe(0);
    expect(run.steps.s.state).toBe('failed');
    expect(run.steps.s.message).toContain('only when it starts from a push');

    run = (await engine().start(workflow, 'git.push', 'Push', data, null, false))!;
    await run.refresh();
    expect(run.steps.s.state).toBe('running');
    expect(jobOf((await DaemonJob.query().where('service', 'shop').where('state', 'queued').sole()) as DaemonJob).commit).toBe('d'.repeat(40));
    await DaemonJob.query().where('state', 'queued').update({ state: 'succeeded' });

    // Saved through a key that can't run commands, it doesn't even send the app again as it was.
    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);
    expect((await mcpCall(workspace, writeOnly, 'create_workflow', { template: 'blank', name: 'Again' })).error).toBe(false);
    const saved = await mcpCall(workspace, writeOnly, 'update_workflow', { workflow: 'Again', graph: whcGraph('redeploy', rules) });
    expect(saved.error, saved.text).toBe(false);
    await ((await workspace.workflows().where('name', 'Again').sole()) as Workflow).forceFill({ agent_access: 'auto' }).save();
    const ran = await mcpCall(workspace, writeOnly, 'run_workflow', { workflow: 'Again' });
    expect(ran.error, ran.text).toBe(false);
    expect(await whcProductionDeploys(machine)).toBe(0);
    expect((await whcLatestRun()).steps.s.message).toContain('root access');
});
