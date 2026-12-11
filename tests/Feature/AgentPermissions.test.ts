/** tests/Feature/AgentPermissionsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, travel, withHeaders, withoutDefer } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { addAgentAccessToWorkflows } from '@/server/db/migrations/2027_01_06_003000_add_agent_access_to_workflows';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { FixActions } from '@/server/support/Fixes/FixActions';
import { FixEvidence } from '@/server/support/Fixes/FixEvidence';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { AgentUndo } from '@/server/support/Workflows/AgentUndo';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const WORKFLOW_TOOLS = 'App\\Mcp\\Tools\\WorkflowTools';

beforeEach(() => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response('ok') });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const data = (result: { data: unknown }) => result.data as Row;

async function apWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } }],
            },
        })
        .save();

    return [workspace, machine];
}

type Step = [string, string, Row, string?, string?];

async function apFinish(machine: Machine, job: DaemonJob, state = 'succeeded', extra: Row = {}): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, log: ['ok'], ...extra } }],
        })
    ).assertOk();
}

async function apFlow(workspace: Workspace, steps: Step[], access = 'off', name = 'Fix shop'): Promise<Workflow> {
    const nodes: Row[] = [];
    const edges: Row[] = [];
    steps.forEach((step, i) => {
        const [id, kind, rules] = step;
        nodes.push({ id, kind, x: 0, y: i * 200, title: '', description: '', rules });
        if (step[3] !== undefined) {
            edges.push({ id: `e${i}`, source: step[3], port: step[4] ?? 'out', target: id });
        }
    });

    return (await workspace.workflows().create({
        name,
        graph: WorkflowSteps.clean({ nodes, edges }),
        enabled: false,
        run_as: workspace.owner_id,
        trigger: 'manual',
        agent_access: access,
    })) as Workflow;
}

function apRestart(workspace: Workspace, machine: Machine, access = 'off'): Promise<Workflow> {
    return apFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
        ],
        access,
        'Restart shop',
    );
}

function apStop(workspace: Workspace, machine: Machine, access = 'ask'): Promise<Workflow> {
    return apFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['s', 'stop', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
        ],
        access,
        'Stop shop',
    );
}

test('agent access is off by default, and a step that stops things holds it to ask', async () => {
    const [workspace, machine] = await apWorkspace();

    const restart = await apRestart(workspace, machine);
    expect((await restart.fresh())!.agent_access).toBe('off');

    const stop = await apStop(workspace, machine, 'auto');
    expect((await stop.fresh())!.agent_access).toBe('ask');
    expect(AgentAccess.ceiling(stop.graph)).toBe('ask');
    expect(AgentAccess.destructiveKinds(stop.graph)).toEqual(['stop']);
    expect(AgentAccess.ceiling(restart.graph)).toBe('auto');

    for (const kind of ['command', 'promote', 'copy_data', 'release', 'agent']) {
        expect(AgentAccess.clamp('auto', { nodes: [{ id: 'x', kind }], edges: [] })).toBe('ask');
    }
});

test('a person sets agent access in the editor, and it is in the activity log', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const restart = await apRestart(workspace, machine);
    const stop = await apStop(workspace, machine, 'off');
    const url = workspace.url() + `/workflows/${restart.id}`;

    (await actingAs(owner).get(url)).assertInertia((page) => page.where('workflow.agentAccess', 'off').where('workflow.agentCeiling', 'auto').etc());

    (await actingAs(owner).put(`${url}/agent-access`, { access: 'auto' })).assertRedirect();
    expect((await restart.fresh())!.agent_access).toBe('auto');
    expect((await Activity.query().where('action', 'workflow.agent_access').sole()).meta).toMatchObject({ access: 'auto' });

    (await actingAs(owner).put(workspace.url() + `/workflows/${stop.id}/agent-access`, { access: 'auto' })).assertSessionHasErrors({
        access: 'It has a step that stops or replaces things, so agents always need a person to approve it.',
    });
    expect((await stop.fresh())!.agent_access).toBe('off');

    (await actingAs(owner).get(workspace.url() + `/workflows/${stop.id}`)).assertInertia((page) => page.where('workflow.agentCeiling', 'ask').where('workflow.destructive', ['Stop service']).etc());

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).put(`${url}/agent-access`, { access: 'off' })).assertForbidden();
});

test('changing a workflow’s steps over MCP turns agent access off', async () => {
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    const [workspace, machine] = await apWorkspace();
    const restart = await apRestart(workspace, machine, 'auto');
    const graph = JSON.parse(JSON.stringify(restart.graph)) as Row;
    graph.nodes[1].title = 'Restart it';

    const renamed = await mcpCall(workspace, await mcpKey(workspace), 'update_workflow', { workflow: restart.id, name: 'Restart the shop' });
    expect(renamed.error).toBe(false);
    expect((await restart.fresh())!.agent_access).toBe('auto');
    expect(data(renamed).workflow.agentAccess).toBe('auto');

    const saved = await mcpCall(workspace, await mcpKey(workspace), 'update_workflow', { workflow: restart.id, graph });
    expect(saved.error).toBe(false);
    expect((await restart.fresh())!.agent_access).toBe('off');
    expect(data(saved).note).toContain('agents may no longer run it');
});

test('run_workflow over MCP refuses a workflow agents may not run', async () => {
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    const [workspace, machine] = await apWorkspace();
    const restart = await apRestart(workspace, machine);

    const result = await mcpCall(workspace, await mcpKey(workspace), 'run_workflow', { workflow: restart.id });
    expect(result.error).toBe(true);
    expect(data(result).error).toContain('its agent access is off');
    expect(await restart.runs().count()).toBe(0);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('an auto workflow runs at once, and the run and activity say which agent started it', async () => {
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    const [workspace, machine] = await apWorkspace();
    const restart = await apRestart(workspace, machine, 'auto');

    const result = await mcpCall(workspace, await mcpKey(workspace), 'run_workflow', { workflow: restart.id, reason: 'shop keeps timing out' });
    const run = (await restart.runs().sole()) as WorkflowRun;
    expect(result.error).toBe(false);
    expect(run.state).toBe('running');
    expect(run.agent).toMatchObject({ kind: 'mcp', name: 'Test key', reason: 'shop keeps timing out' });
    expect((await DaemonJob.query().sole()).kind).toBe('service_action');
    expect(data(result).run.agent).toMatchObject({ kind: 'mcp', name: 'Test key', approval: null });

    expect((await Activity.query().where('action', 'workflow.run').sole()).meta).toMatchObject({ run: run.id, agent: 'mcp', agent_name: 'Test key', via: 'mcp' });
});

test('an ask workflow waits for a person instead of running', async () => {
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    const [workspace, machine] = await apWorkspace();
    const stop = await apStop(workspace, machine);

    const result = await mcpCall(workspace, await mcpKey(workspace), 'run_workflow', { workflow: 'Stop shop', reason: 'It is using all the memory', wait: 2 });
    const run = (await stop.runs().sole()) as WorkflowRun;
    expect(result.error).toBe(false);
    expect(data(result).waitingForApproval).toBe(true);
    expect(data(result).note).toContain('waiting for a person to approve it');
    expect(data(result).run.state).toBe('approval');
    expect(data(result).run.agent.steps).toEqual([{ id: 's', kind: 'stop', title: 'Stop service', destructive: true }]);
    expect(run.state).toBe('approval');
    expect(run.agent!.approval).toEqual({ state: 'pending' });
    expect(await DaemonJob.query().count()).toBe(0);

    expect((await Activity.query().where('action', 'workflow.ask').sole()).meta).toMatchObject({ run: run.id, agent: 'mcp', agent_name: 'Test key' });
});

test('people, schedules and events are not agents', async () => {
    const [workspace, machine] = await apWorkspace();
    const restart = await apRestart(workspace, machine);

    (await actingAs(await ownerOf(workspace)).post(workspace.url() + `/workflows/${restart.id}/run`)).assertRedirect();
    const run = (await restart.runs().sole()) as WorkflowRun;
    expect(run.state).toBe('running');
    expect(run.agent).toBeNull();
    expect((await Activity.query().where('action', 'workflow.run').sole()).meta).not.toHaveProperty('agent');
});

async function apAsk(workspace: Workspace, workflow: Workflow, reason = 'It is using all the memory'): Promise<WorkflowRun> {
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    const result = await mcpCall(workspace, await mcpKey(workspace), 'run_workflow', { workflow: workflow.id, reason });
    expect(result.error, result.text).toBe(false);

    return (await workflow.runs().latest('id').firstOrFail()) as WorkflowRun;
}

test('a waiting run shows on the workflow, the workflows list and home, with what the agent asked', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);

    (await actingAs(owner).get(workspace.url() + '/workflows')).assertInertia((page) =>
        page
            .has('approvals', 1)
            .where('approvals.0.id', run.id)
            .where('approvals.0.workflow', 'Stop shop')
            .where('approvals.0.agent.name', 'Test key')
            .where('approvals.0.agent.reason', 'It is using all the memory')
            .where('approvals.0.agent.steps.0.title', 'Stop service')
            .etc(),
    );

    (await actingAs(owner).get(workspace.url() + `/workflows/${stop.id}?run=${run.id}`)).assertInertia((page) =>
        page.where('waiting', [run.id]).where('run.state', 'approval').where('run.agent.approval.state', 'pending').where('runs.0.agent', 'Test key').etc(),
    );

    (await actingAs(owner).get(workspace.url())).assertInertia((page) =>
        page.where('issues', (issues: Row[]) => issues.some((i) => i.id === 'agent-runs-waiting' && i.detail === 'Test key wants to run Stop shop.')).etc(),
    );
});

test('approving needs two-factor, then runs it as the workflow and records who approved it', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    const url = workspace.url() + `/workflows/${stop.id}/runs/${run.id}`;

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    (await actingAs(admin).post(`${url}/approve`)).assertSessionHasErrors('approve');
    expect((await run.fresh())!.state).toBe('approval');
    expect(await DaemonJob.query().count()).toBe(0);

    (await actingAs(owner).post(`${url}/approve`)).assertRedirect();
    await run.refresh();
    const job = await DaemonJob.query().sole();
    expect(run.state).toBe('running');
    expect(run.agent!.approval).toMatchObject({ state: 'approved', by: workspace.owner_id, byName: owner.name });
    expect({ kind: job.kind, workflow_run_id: job.workflow_run_id }).toEqual({ kind: 'service_action', workflow_run_id: run.id });
    expect((job.command as Row).job.action).toBe('stop');

    const approved = await Activity.query().where('action', 'workflow.approve').sole();
    expect(approved.user_id).toBe(workspace.owner_id);
    expect(approved.meta).toMatchObject({ run: run.id, agent: 'mcp', agent_name: 'Test key', approved_by: owner.name });

    (await actingAs(owner).post(`${url}/approve`)).assertSessionHasErrors({ approve: 'This run isn’t waiting for approval any more.' });
    expect(await DaemonJob.query().count()).toBe(1);
});

test('declining runs nothing and records why; turning agent access off blocks approving', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    const url = workspace.url() + `/workflows/${stop.id}/runs/${run.id}`;

    await stop.forceFill({ agent_access: 'off' }).save();
    (await actingAs(owner).post(`${url}/approve`)).assertSessionHasErrors('approve');

    (await actingAs(owner).post(`${url}/decline`, { why: 'Not during the sale' })).assertRedirect();
    await run.refresh();
    expect(run.state).toBe('cancelled');
    expect(run.agent!.approval).toMatchObject({ state: 'declined', why: 'Not during the sale' });
    expect(await DaemonJob.query().count()).toBe(0);
    expect((await Activity.query().where('action', 'workflow.decline').sole()).meta).toMatchObject({ why: 'Not during the sale', agent_name: 'Test key' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).post(`${url}/decline`)).assertForbidden();
});

test('a request nobody answers expires after a day', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);

    travel(25).hours();
    (await actingAs(owner).post(workspace.url() + `/workflows/${stop.id}/runs/${run.id}/approve`)).assertSessionHasErrors({
        approve: 'This request expired: nobody approved it within 24 hours.',
    });

    await artisan('workflows:tick').assertSuccessful();
    await run.refresh();
    expect(run.state).toBe('cancelled');
    expect((run.agent!.approval as Row).state).toBe('expired');
    expect(await DaemonJob.query().count()).toBe(0);
    expect((await Activity.query().where('action', 'workflow.expire').sole()).meta).toMatchObject({ run: run.id, agent: 'mcp' });
});

test('the Fixes agent sees and may propose only workflows open to agents', async () => {
    const [workspace, machine] = await apWorkspace();
    const open = await apRestart(workspace, machine, 'auto');
    const closed = await apFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
        ],
        'off',
        'Closed',
    );

    const evidence = await FixEvidence.gather(machine, 'docker:aaa');
    expect(evidence.workflows).toEqual([{ id: open.id, name: 'Restart shop', steps: ['Restart service'] }]);

    const steps = await FixActions.clean(
        [
            { type: 'workflow', workflow: open.id, why: 'Restarting fixes it' },
            { type: 'workflow', workflow: closed.id, why: 'no' },
            { type: 'workflow', workflow: 999999, why: 'no' },
        ],
        machine,
    );
    expect(steps).toEqual([{ type: 'workflow', service: '', service_name: 'Restart shop', workflow: open.id, why: 'Restarting fixes it' }]);
});

test('approving a fix that runs a workflow starts it as the Fixes agent, and the fix waits for the run', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine, 'ask');
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        service_key: 'docker:aaa',
        service_name: 'shop',
        state: 'needs_approval',
        title: 'shop leaks memory',
        actions: await FixActions.clean([{ type: 'workflow', workflow: stop.id, why: 'Stop it until the leak is fixed' }], machine),
    });

    (await actingAs(owner).post(workspace.url() + `/fixes/${fix.id}/approve`)).assertRedirect();
    const run = (await stop.runs().sole()) as WorkflowRun;
    expect(run.state).toBe('running');
    expect(run.agent).toMatchObject({ kind: 'fixes', name: 'Fixes agent', fix: fix.id, reason: 'Stop it until the leak is fixed' });
    expect(run.agent!.approval).toMatchObject({ state: 'approved', by: workspace.owner_id });
    expect(run.trigger.data).toMatchObject({ machine_id: machine.id, service_key: 'docker:aaa' });
    await fix.refresh();
    expect(fix.state).toBe('running');
    expect((fix.results as Row[])[0]).toMatchObject({ state: 'running', run: run.id });
    expect((await Activity.query().where('action', 'workflow.run').sole()).meta).toMatchObject({ agent: 'fixes', fix: fix.id, approved_by: owner.name });

    await apFinish(machine, await DaemonJob.query().sole());
    await run.refresh();
    await fix.refresh();
    expect(run.state).toBe('succeeded');
    expect(fix.state).toBe('fixed');
    expect((fix.results as Row[])[0].state).toBe('succeeded');
});

test('a fix whose workflow was closed to agents meanwhile stops there', async () => {
    const [workspace, machine] = await apWorkspace();
    const restart = await apRestart(workspace, machine, 'auto');
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'shop is slow',
        actions: await FixActions.clean([{ type: 'workflow', workflow: restart.id, why: 'x' }], machine),
    });
    await restart.forceFill({ agent_access: 'off' }).save();

    (await actingAs(await ownerOf(workspace)).post(workspace.url() + `/fixes/${fix.id}/approve`)).assertRedirect();
    await fix.refresh();
    expect(fix.state).toBe('failed');
    expect((fix.results as Row[])[0].message).toBe('Agents may no longer run that workflow, or it has problems to fix first.');
    expect(await restart.runs().count()).toBe(0);
});

async function apBackups(workspace: Workspace, machine: Machine): Promise<void> {
    const destination = new BackupDestination({
        name: 'R2',
        type: 's3',
        settings: { endpoint: 'acc.r2.cloudflarestorage.com', region: 'auto', bucket: 'b', access_key: 'AKIA1', secret_key: 'shh', path_style: true, prefix: 'p' },
    });
    destination.workspace_id = workspace.id;
    destination.status = 'ready';
    await destination.save();
    await machine.forceFill({ backup_destination_id: destination.id }).save();
}

async function apApprove(workspace: Workspace, workflow: Workflow, run: WorkflowRun): Promise<void> {
    (await actingAs(await ownerOf(workspace)).post(workspace.url() + `/workflows/${workflow.id}/runs/${run.id}/approve`)).assertSessionHasNoErrors();
}

test('an agent’s run snapshots the service before a step that stops it, then runs the step', async () => {
    const [workspace, machine] = await apWorkspace();
    await apBackups(workspace, machine);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    await apApprove(workspace, stop, run);

    const backupJob = await DaemonJob.query().sole();
    const backup = await Backup.query().sole();
    expect({ kind: backupJob.kind, service: backupJob.service, workflow_run_id: backupJob.workflow_run_id, workflow_node: backupJob.workflow_node }).toEqual({
        kind: 'backup_to',
        service: 'docker:aaa',
        workflow_run_id: run.id,
        workflow_node: 's',
    });
    expect((await run.refresh()).steps.s).toMatchObject({ state: 'running', phase: 'snapshot', backup: backup.id });

    await apFinish(machine, backupJob, 'succeeded', { result: { snapshot: 'snap-1', bytes: 10 } });
    const stopJob = await DaemonJob.query().where('kind', 'service_action').sole();
    expect((stopJob.command as Row).job.action).toBe('stop');
    expect((await run.refresh()).steps.s).toMatchObject({ state: 'running', snapshot: backup.id });

    await apFinish(machine, stopJob);
    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.s.snapshot).toBe(backup.id);
});

test('when the snapshot fails the destructive step never runs', async () => {
    const [workspace, machine] = await apWorkspace();
    await apBackups(workspace, machine);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    await apApprove(workspace, stop, run);

    await apFinish(machine, await DaemonJob.query().sole(), 'failed', { error: { message: 'disk full', phase: 'disk' } });
    await run.refresh();
    expect(run.state).toBe('failed');
    expect(String(run.steps.s.message)).toMatch(/^The snapshot before this step failed, so it didn’t run/);
    expect(await DaemonJob.query().where('kind', 'service_action').count()).toBe(0);
});

test('without backups set up, or for a person’s run, no snapshot is taken', async () => {
    const [workspace, machine] = await apWorkspace();
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    await apApprove(workspace, stop, run);
    expect((await DaemonJob.query().sole()).kind).toBe('service_action');
    const step = (await run.refresh()).steps.s;
    expect(step).toHaveProperty('snapshot');
    expect(step.snapshot).toBeNull();

    const [other, otherMachine] = await apWorkspace();
    await apBackups(other, otherMachine);
    const flow = await apStop(other, otherMachine);
    (await actingAs(await ownerOf(other)).post(other.url() + `/workflows/${flow.id}/run`)).assertRedirect();
    expect((await DaemonJob.query().where('machine_id', otherMachine.id).sole()).kind).toBe('service_action');
});

test('an agent’s stop can be undone by starting it again, once, and it is in the activity log', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    await apApprove(workspace, stop, run);
    await apFinish(machine, await DaemonJob.query().sole());

    const page = async () => actingAs(owner).get(workspace.url() + `/workflows/${stop.id}?run=${run.id}`);
    (await page()).assertInertia((p) => p.where('run.undo', [{ node: 's', title: 'Stop service', kind: 'start' }]).etc());

    const url = workspace.url() + `/workflows/${stop.id}/runs/${run.id}/undo/s`;
    (await actingAs(owner).post(url, { kind: 'stop' })).assertSessionHasErrors({ undo: 'That can’t be undone, or it was undone already.' });
    (await actingAs(owner).post(url, { kind: 'start' })).assertRedirect();

    const jobs = await DaemonJob.query().where('kind', 'service_action').latest('created_at').get();
    const job = jobs.find((j) => (j.command as Row).job.action === 'start');
    expect(job).toBeDefined();
    expect((await Activity.query().where('action', 'workflow.undo').sole()).meta).toMatchObject({ run: run.id, undo: 'start', agent: 'mcp', agent_name: 'Test key' });
    (await page()).assertInertia((p) => p.where('run.undo', []).etc());
    (await actingAs(owner).post(url, { kind: 'start' })).assertSessionHasErrors('undo');
});

test('a step with a snapshot can put it back, only when confirmed; a person’s own run offers no undo', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    await apBackups(workspace, machine);
    const stop = await apStop(workspace, machine);
    const run = await apAsk(workspace, stop);
    await apApprove(workspace, stop, run);
    await apFinish(machine, await DaemonJob.query().sole(), 'succeeded', { result: { snapshot: 'snap-1', bytes: 10 } });
    await apFinish(machine, await DaemonJob.query().where('kind', 'service_action').sole());

    expect((await AgentUndo.options(await run.refresh())).map((o) => o.kind)).toEqual(['start', 'restore']);
    const url = workspace.url() + `/workflows/${stop.id}/runs/${run.id}/undo/s`;
    (await actingAs(owner).post(url, { kind: 'restore' })).assertSessionHasErrors('confirm');
    (await actingAs(owner).post(url, { kind: 'restore', confirm: true })).assertRedirect();
    const restore = await DaemonJob.query().where('kind', 'restore').sole();
    expect((restore.command as Row).job).toMatchObject({ service: 'docker:aaa', snapshot: 'snap-1' });

    (await actingAs(owner).post(workspace.url() + `/workflows/${stop.id}/run`)).assertRedirect();
    expect(await AgentUndo.options((await stop.runs().latest('id').first()) as WorkflowRun)).toEqual([]);
});

test('the activity log can be narrowed to what agents did, by kind of agent', async () => {
    const [workspace, machine] = await apWorkspace();
    const owner = await ownerOf(workspace);
    const restart = await apRestart(workspace, machine, 'auto');
    config({ 'mcp.groups': [WORKFLOW_TOOLS] });
    await mcpCall(workspace, await mcpKey(workspace), 'run_workflow', { workflow: restart.id });
    (await actingAs(owner).post(workspace.url() + `/workflows/${restart.id}/run`)).assertRedirect();
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'needs_approval', title: 'x', actions: [] });
    (await actingAs(owner).post(workspace.url() + `/fixes/${fix.id}/decline`)).assertRedirect();

    const actions = async (agent: string) => {
        const response = await actingAs(owner).get(workspace.url() + `/activity?agent=${agent}`);
        response.assertOk();

        return (response.inertiaProps('entries') as Row[]).map((entry) => entry.action);
    };

    expect(await actions('mcp')).toEqual(['workflow.run']);
    expect(await actions('fixes')).toEqual(['fix.decline']);
    expect(await actions('any')).toEqual(['fix.decline', 'workflow.run']);
    expect(await actions('assistant')).toEqual([]);
    (await actingAs(owner).get(workspace.url() + '/activity?agent=robots')).assertSessionHasErrors('agent');
});

test('workflows made before agent access existed ask first, and new ones start off', async () => {
    const [workspace, machine] = await apWorkspace();
    const existing = await apRestart(workspace, machine);

    await addAgentAccessToWorkflows.down!(db());
    await addAgentAccessToWorkflows.up(db());

    const created = (await workspace.workflows().create({ name: 'New', graph: existing.graph, enabled: false, run_as: workspace.owner_id, trigger: 'manual' })) as Workflow;

    expect((await existing.refresh()).agent_access).toBe('ask');
    expect((await created.refresh()).agent_access).toBe('off');
});
