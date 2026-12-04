/** tests/Feature/WorkflowsTest.php */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import {
    actingAs,
    config,
    mcpCall,
    mcpKey,
    post,
    postJson,
    putJson,
    travel,
    travelTo,
    viewAsUrl,
    withHeader,
    withHeaders,
    withoutDefer,
    type AssertableInertia,
} from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { rawDb } from '@/server/orm/db';
import { Plan } from '@/server/enums/Plan';
import { type ClientRequest, Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { EncryptWorkflowHttpSecrets } from '@/server/support/Workflows/EncryptWorkflowHttpSecrets';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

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

async function flowWorkspace(plan: Plan | null = Plan.Pro): Promise<[Workspace, Machine]> {
    const factory = WorkspaceFactory.new();
    const workspace = await (plan ? factory.onPlan(plan) : factory.trialExpired()).create();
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

function flowUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + '/workflows' + path;
}

type Step = [string, string, Record<string, unknown>, string?, string?];

async function flow(workspace: Workspace, steps: Step[], enabled = true): Promise<Workflow> {
    const nodes: Record<string, unknown>[] = [];
    const edges: Record<string, unknown>[] = [];
    steps.forEach((step, i) => {
        const [id, kind, rules] = step;
        nodes.push({ id, kind, x: 0, y: i * 200, title: '', description: '', rules });
        if (step[3] !== undefined) {
            edges.push({ id: `e${i}`, source: step[3], port: step[4] ?? 'out', target: id });
        }
    });
    const graph = WorkflowSteps.clean({ nodes, edges } as never);

    return (await workspace.workflows().create({
        name: 'Test flow',
        graph,
        enabled,
        run_as: workspace.owner_id,
        trigger: (steps[0][2].event as string | undefined) ?? 'manual',
    })) as Workflow;
}

async function finishJob(machine: Machine, job: DaemonJob, state = 'succeeded', extra: Record<string, unknown> = {}): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, log: ['line one'], ...extra } }],
        })
    ).assertOk();
}

const engine = () => WorkflowEngine.make();

const nodesOf = (graph: unknown) => Object.values((graph as { nodes: Record<string, unknown>[] }).nodes);

test('templates make a workflow that is off until its steps are filled in', async () => {
    const [workspace] = await flowWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(flowUrl(workspace), { template: 'ci-deploy' })).assertRedirect();
    const workflow = await Workflow.query().sole();

    expect(workflow.enabled).toBe(false);
    expect(workflow.trigger).toBe('webhook');
    expect(workflow.webhookUrl()).toMatch(/^http/);
    expect(nodesOf(workflow.graph).map((n) => n.kind)).toEqual(['trigger', 'branch', 'redeploy', 'check_monitor', 'alert', 'alert', 'alert']);

    (await actingAs(owner).get(flowUrl(workspace, `/${workflow.id}`))).assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/WorkflowEditor')
            .where('workflow.name', 'Deploy when CI passes')
            .where('problems', (p: unknown) => Object.keys(p as object).length >= 1)
            .has('options.machines.0.services', 1),
    );

    (await actingAs(owner).put(flowUrl(workspace, `/${workflow.id}`), { name: 'CI', enabled: true, graph: workflow.graph })).assertSessionHasErrors('enabled');
});

test('a run restarts a service, waits for the server, and follows the outcome', async () => {
    const [workspace, machine] = await flowWorkspace();
    const owner = await ownerOf(workspace);
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
        ['ok', 'alert', { subject: 'Restarted {{workflow}}', tone: 'good' }, 'r'],
        ['bad', 'alert', { subject: 'Restart failed' }, 'r', 'failed'],
    ]);

    (await actingAs(owner).post(flowUrl(workspace, `/${workflow.id}/run`))).assertRedirect();
    const run = await WorkflowRun.query().sole();
    const job = await DaemonJob.query().sole();

    expect(run.state).toBe('running');
    expect(run.steps.t.state).toBe('succeeded');
    expect(run.steps.r.state).toBe('running');
    expect(job.only(['kind', 'service', 'workflow_run_id', 'workflow_node'])).toEqual({ kind: 'service_action', service: 'docker:aaa', workflow_run_id: run.id, workflow_node: 'r' });

    await finishJob(machine, job);

    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.ok.state).toBe('succeeded');
    expect(run.steps).not.toHaveProperty('bad');
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'Restarted Test flow');

    const actions = await Activity.query().pluck<string>('action');
    expect(actions).toContain('workflow.run');
    expect(actions).toContain('service.restart');
});

test('a failure goes down the failed path, or fails the run when there is none', async () => {
    const [workspace, machine] = await flowWorkspace();
    const handled = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
        ['bad', 'alert', { subject: 'Restart failed' }, 'r', 'failed'],
    ]);
    let run = (await engine().start(handled, 'manual', 'test'))!;
    await finishJob(machine, (await DaemonJob.query().latest().first())!, 'failed', { error: { message: 'container not found' } });
    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.r.message).toBe('container not found');
    expect(run.steps.bad.state).toBe('succeeded');

    Notification.assertSentTimes(MonitorAlert, 1);

    const unhandled = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:gone' }, 't'],
    ]);
    run = (await engine().start(unhandled, 'manual', 'test'))!;
    expect(run.state).toBe('failed');
    expect(run.steps.r.message).toContain('isn’t on web-1');
    Notification.assertSentTimes(MonitorAlert, 1);

    await engine().start(unhandled, 'schedule', 'On schedule', {}, null, false);
    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n: MonitorAlert) => n.subject === 'Test flow failed');
});

test('waits are picked up by the tick, and branches choose a side', async () => {
    const [workspace] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'webhook' }],
        ['w', 'wait', { minutes: 2 }, 't'],
        ['b', 'branch', { condition: 'trigger_field', field: 'ref', value: 'refs/heads/main' }, 'w'],
        ['yes', 'http', { method: 'POST', url: 'https://example.com/hook' }, 'b', 'true'],
        ['no', 'alert', { subject: 'Not main' }, 'b', 'false'],
    ]);

    const run = (await engine().start(workflow, 'webhook', 'push', { ref: 'refs/heads/main' }))!;
    expect(run.steps.w.state).toBe('waiting');
    expect(run.wake_at).not.toBeNull();

    await engine().tick();
    expect((await run.fresh())!.steps.w.state).toBe('waiting');

    travel(3).minutes();
    await engine().tick();
    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.b.port).toBe('true');
    expect(run.steps.yes.message).toContain('answered 200');
    expect(run.steps).not.toHaveProperty('no');
});

test('the webhook starts an enabled workflow with its JSON as data', async () => {
    const [workspace] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'webhook' }],
        ['a', 'alert', { subject: 'Pushed {{data.ref}}' }, 't'],
    ]);
    const token = workflow.rotateWebhook();
    await workflow.save();

    (await postJson('/api/hooks/workflows/' + token, { ref: 'refs/heads/main' })).assertStatus(202);
    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n: MonitorAlert) => n.subject === 'Pushed refs/heads/main');

    (await postJson('/api/hooks/workflows/wh_' + 'x'.repeat(40))).assertNotFound();
    await workflow.update({ enabled: false });
    (await postJson('/api/hooks/workflows/' + token)).assertStatus(409);
});

test('trigger data reaches a command as variables, never as shell text', async () => {
    const [workspace, machine] = await flowWorkspace();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.36' }).save();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'webhook' }],
        ['c', 'command', { machine_id: machine.id, service: 'docker:aaa', command: "echo {{data.ref}} \"{{trigger}}\" '{{data.ref}}' # {{data.x}}" }, 't'],
    ]);
    const token = workflow.rotateWebhook();
    await workflow.save();

    (await postJson('/api/hooks/workflows/' + token, { ref: 'main; touch /tmp/pwned $(id) `id`', x: 'y' })).assertStatus(202);

    const spec = ((await DaemonJob.query().where('kind', 'service_exec').sole()).command as { job: { command: string; env: Record<string, string> } }).job;
    expect(spec.command).toBe('echo ${SERVEROS_V1} "${SERVEROS_V2}" \'\'"${SERVEROS_V1}"\'\' # ${SERVEROS_V3}');
    expect(spec.env.SERVEROS_V1).toBe('main; touch /tmp/pwned $(id) `id`');
    expect(spec.env.SERVEROS_V3).toBe('y');
    expect(spec.env).toHaveProperty('SERVEROS_V2');

    travel(10).minutes();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.30', last_seen_at: now() }).save();
    (await postJson('/api/hooks/workflows/' + token, { ref: 'main' })).assertStatus(202);
    expect(await DaemonJob.query().where('kind', 'service_exec').count()).toBe(1);
    expect((await WorkflowRun.query().latest('id').first())!.steps.c.message).toContain('Update the ServerOS daemon on web-1');
});

test('events start the workflows waiting on them, once per cooldown', async () => {
    const [workspace, machine] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'service.down' }],
        ['s', 'start', { machine_id: '@trigger', service: '@trigger' }, 't'],
    ]);
    await flow(workspace, [
        ['t', 'trigger', { event: 'monitor.down' }],
        ['a', 'alert', { subject: 'x' }, 't'],
    ]);

    await Activity.system(workspace, 'service.down', 'shop', machine, { key: 'docker:aaa' });

    const run = await WorkflowRun.query().sole();
    expect(run.workflow_id).toBe(workflow.id);
    expect(run.trigger.summary).toBe('shop stopped');
    expect(((await DaemonJob.query().sole()).command as { job: unknown }).job).toEqual({ type: 'service_action', service: 'docker:aaa', action: 'start' });

    await Activity.system(workspace, 'service.down', 'shop', machine, { key: 'docker:aaa' });
    expect(await WorkflowRun.query().count()).toBe(1);
});

test('scheduled workflows run when due and move to the next time', async () => {
    const [workspace] = await flowWorkspace();
    const owner = await ownerOf(workspace);
    travelTo(now().setTimeOfDay(2, 59));
    await actingAs(owner).post(flowUrl(workspace), { template: 'nightly-backup' });
    const workflow = await Workflow.query().sole();
    (await actingAs(owner).put(flowUrl(workspace, `/${workflow.id}`), { name: 'Nightly', enabled: true, graph: workflow.graph })).assertSessionHasNoErrors();

    expect((await workflow.fresh())!.next_run_at!.format('H:i')).toBe('03:00');

    await artisan('workflows:tick');
    expect(await WorkflowRun.query().count()).toBe(0);

    travel(2).minutes();
    await artisan('workflows:tick');
    expect(await WorkflowRun.query().count()).toBe(1);
    expect((await workflow.fresh())!.next_run_at!.isTomorrow()).toBe(true);
});

test('only people who manage machines change or run workflows; commands need two-factor', async () => {
    const [workspace, machine] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { subject: 'x' }, 't'],
    ]);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(flowUrl(workspace, `/${workflow.id}`))).assertOk();
    (await actingAs(viewer).post(flowUrl(workspace, `/${workflow.id}/run`))).assertForbidden();
    (await actingAs(viewer).put(flowUrl(workspace, `/${workflow.id}`), { name: 'x', enabled: false, graph: workflow.graph })).assertForbidden();

    const graph = workflow.graph as { nodes: unknown[]; edges: unknown[] };
    const withCommand = {
        nodes: [
            ...Object.values(graph.nodes),
            { id: 'c', kind: 'command', x: 0, y: 400, title: '', description: '', rules: { machine_id: machine.id, service: 'docker:aaa', command: 'php artisan migrate' } },
        ],
        edges: graph.edges,
    };
    (await actingAs(await ownerOf(workspace)).put(flowUrl(workspace, `/${workflow.id}`), { name: 'x', enabled: false, graph: withCommand })).assertSessionHasErrors('graph');

    const other = (await flowWorkspace())[0];
    (await actingAs(await ownerOf(other)).get(flowUrl(other, `/${workflow.id}`))).assertNotFound();
});

test('an HTTP step’s URL and body are stored encrypted and hidden from people who can’t manage machines', async () => {
    const [workspace] = await flowWorkspace();
    const owner = await ownerOf(workspace);
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['h', 'http', { method: 'POST', url: 'https://hooks.slack.com/services/T1/B2/SECRET', body: '{"routing_key":"RK123"}' }, 't'],
    ]);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    const raw = String(((await rawDb().selectFrom('workflows').select('graph').where('id', '=', workflow.id).executeTakeFirst()) as { graph: string }).graph);
    expect(raw).not.toContain('SECRET');
    expect(raw).not.toContain('RK123');
    expect((nodesOf((await workflow.fresh())!.graph)[1].rules as Record<string, unknown>).url).toBe('https://hooks.slack.com/services/T1/B2/SECRET');

    const text = (await mcpCall(workspace, await mcpKey(workspace, viewer), 'get_workflow', { workflow: workflow.id })).text;
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('RK123');
    expect((await mcpCall(workspace, await mcpKey(workspace), 'get_workflow', { workflow: workflow.id })).text).toContain('RK123');

    await engine().start((await workflow.fresh())!, 'manual', 'Run by hand', {}, owner);
    const run = await WorkflowRun.query().sole();
    expect(String(((await rawDb().selectFrom('workflow_runs').select('graph').where('id', '=', run.id).executeTakeFirst()) as { graph: string }).graph)).not.toContain('SECRET');
    Http.assertSent((r: ClientRequest) => r.url() === 'https://hooks.slack.com/services/T1/B2/SECRET' && r.body() === '{"routing_key":"RK123"}');

    (await actingAs(viewer).get(flowUrl(workspace, `/${workflow.id}?run=${run.id}`)))
        .assertOk()
        .assertDontSee('SECRET')
        .assertDontSee('RK123')
        .assertInertia((page: AssertableInertia) => page.where('workflow.graph.nodes.1.rules.url', 'https://hooks.slack.com/…').where('run.graph.nodes.1.rules.body', '[hidden]'));

    (await actingAs(owner).get(flowUrl(workspace, `/${workflow.id}`))).assertInertia((page: AssertableInertia) =>
        page.where('workflow.graph.nodes.1.rules.url', 'https://hooks.slack.com/services/T1/B2/SECRET'),
    );
});

test('existing HTTP step secrets are encrypted by the migration, and put back by its rollback', async () => {
    const [workspace] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['h', 'http', { method: 'POST', url: 'https://example.com/hook', body: '' }, 't'],
    ]);
    const plain = JSON.stringify({
        nodes: [
            { id: 't', kind: 'trigger', rules: { event: 'manual' } },
            { id: 'h', kind: 'http', rules: { method: 'POST', url: 'https://example.com/hook?key=abc', body: '{"k":"v"}' } },
        ],
        edges: [],
    }).replace(/\//g, '\\/');
    await rawDb().updateTable('workflows').set({ graph: plain }).where('id', '=', workflow.id).execute();
    const migration = EncryptWorkflowHttpSecrets;
    const stored = async () => String(((await rawDb().selectFrom('workflows').select('graph').where('id', '=', workflow.id).executeTakeFirst()) as { graph: string }).graph);

    await migration.up();
    await migration.up();
    const raw = await stored();
    expect(raw).not.toContain('key=abc');
    expect(raw).not.toContain('"k"');
    expect(nodesOf((await workflow.fresh())!.graph)[1].rules).toEqual({ method: 'POST', url: 'https://example.com/hook?key=abc', body: '{"k":"v"}' });

    await migration.down();
    expect(JSON.parse(await stored())).toEqual(JSON.parse(plain));
});

test('workflows need Pro', async () => {
    const [workspace] = await flowWorkspace(Plan.Essential);

    (await actingAs(await ownerOf(workspace)).post(flowUrl(workspace), { template: 'blank' })).assertSessionHasErrors('template');
});

test('a step is the workflow’s doing: marked as such, without the IP of whoever pressed Run, even staff viewing as them', async () => {
    const [workspace, machine] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
    ]);
    const boss = await UserFactory.new().admin().create({ name: 'Boss' });

    await actingAs(boss).post(viewAsUrl(await ownerOf(workspace)), { reason: 'Their restart fails' });
    (await withHeader('User-Agent', 'Mozilla/5.0 (Macintosh) Chrome/155.0').post(flowUrl(workspace, `/${workflow.id}/run`))).assertRedirect();

    const run = await Activity.query().where('action', 'workflow.run').sole();
    expect(run.impersonation_session_id).not.toBeNull();

    const step = await Activity.query().where('action', 'service.restart').sole();
    expect(step.user_id).toBe(workspace.owner_id);
    expect(step.impersonation_session_id).toBeNull();
    expect(step.source).toBe('workflow');
    expect(step.meta).toMatchObject({ via: 'workflow', workflow: 'Test flow', run: (await WorkflowRun.query().sole()).id });
    expect(step.ip).toBeNull();
    expect(step.user_agent).toBeNull();
});

test('stopping a run is recorded, and names ServerOS Support when staff did it', async () => {
    const [workspace, machine] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
    ]);
    await actingAs(await ownerOf(workspace)).post(flowUrl(workspace, `/${workflow.id}/run`));
    const run = await WorkflowRun.query().sole();

    const boss = await UserFactory.new().admin().create({ name: 'Boss' });
    await actingAs(boss).post(viewAsUrl(await ownerOf(workspace)), { reason: 'Stuck run' });
    (await post(flowUrl(workspace, `/${workflow.id}/runs/${run.id}/cancel`))).assertRedirect();

    const entry = await Activity.query().where('action', 'workflow.cancel').sole();
    expect(entry.impersonation_session_id).not.toBeNull();
    expect(entry.meta).toMatchObject({ run: run.id });
    await run.refresh();
    expect(run.logs[run.logs.length - 1].message).toBe('Cancelled by ServerOS Support.');

    (await post(flowUrl(workspace, `/${workflow.id}/runs/${run.id}/cancel`))).assertRedirect();
    expect(await Activity.query().where('action', 'workflow.cancel').count()).toBe(1);
});

test('staff viewing as someone can run a workflow but not save one, which would go on running as them', async () => {
    const [workspace, machine] = await flowWorkspace();
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
    ]);
    const boss = await UserFactory.new().admin().create({ name: 'Boss' });
    await actingAs(boss).post(viewAsUrl(await ownerOf(workspace)), { reason: 'Their restart fails' });

    (await postJson(flowUrl(workspace), { template: 'blank' }))
        .assertForbidden()
        .assertJsonPath('message', 'You’re viewing as this person, so saving workflows is off limits. They’d go on running as them.');
    (await putJson(flowUrl(workspace, `/${workflow.id}`), { name: 'Renamed' })).assertForbidden();

    expect(await workspace.workflows().count()).toBe(1);
    expect((await workflow.fresh())!.name).toBe('Test flow');
});

test('a command step’s output reaches only people who manage machines', async () => {
    const [workspace, machine] = await flowWorkspace();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const workflow = await flow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['c', 'command', { machine_id: String(machine.id), service: 'docker:aaa', command: 'printenv' }, 't'],
    ]);
    const run = (await engine().start(workflow, 'manual', 'By hand', {}, owner, false))!;
    await finishJob(machine, await DaemonJob.query().where('kind', 'service_exec').sole(), 'succeeded', {
        log: ['$ printenv', 'DB_PASSWORD=hunter2'],
        result: { exit_code: 0, stdout: 'DB_PASSWORD=hunter2' },
    });
    expect((await run.fresh())!.steps.c.message).toBe('Command finished: DB_PASSWORD=hunter2');

    (await actingAs(viewer).get(flowUrl(workspace, `/${workflow.id}?run=${run.id}`)))
        .assertDontSee('hunter2')
        .assertInertia((page: AssertableInertia) => page.where('run.steps.c.state', 'succeeded').where('run.steps.c.message', 'Command finished'));

    (await actingAs(owner).get(flowUrl(workspace, `/${workflow.id}?run=${run.id}`))).assertInertia((page: AssertableInertia) =>
        page.where('run.steps.c.message', 'Command finished: DB_PASSWORD=hunter2'),
    );
});

test('workflows is its own sidebar item, not a tab on monitors', () => {
    const nav = readFileSync(resolve(__dirname, '../../src/ui/components/workspace/workspaceNav.ts'), 'utf8');
    const tabs = readFileSync(resolve(__dirname, '../../src/ui/components/monitors/MonitorTabs.tsx'), 'utf8');
    const page = readFileSync(resolve(__dirname, '../../src/ui/pages/workspace/Workflows.tsx'), 'utf8');

    expect(nav).toMatch(/key: 'monitors',.*?current: is\(\s*component,\s*'workspace\/Monitors',\s*'workspace\/MonitorShow',\s*'workspace\/Logs',\s*\),/s);
    expect(nav).toMatch(
        /key: 'workflows',\s+label: trans\('Workflows'\),\s+icon: 'branch-fill',\s+href: url\(onWorkspace\(workflows\.index\(slug\)\)\),\s+section: 'menu',\s+current: is\(\s*component,\s*'workspace\/Workflows',\s*'workspace\/WorkflowEditor',\s*\),/s,
    );
    expect(tabs).not.toContain('Workflows');
    expect(page).not.toContain('MonitorTabs');
});
