/** tests/Feature/Mcp/WorkflowToolsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest, travelTo, withHeaders, withoutDefer } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { WorkflowReference } from '@/server/mcp/tools/Workflow/WorkflowReference';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({
        'mcp.groups': ['App\\Mcp\\Tools\\WorkflowTools'],
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response('ok') });
    Notification.fake();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const canonical = (values: unknown[]) => [...values].map(String).sort();
const data = (result: { data: unknown }) => result.data as Row;

async function wfToolsMachine(workspace: Workspace, name = 'web-1'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', manager: 'systemd', status: 'running', ports: [80], details: [] },
                    { key: 'docker:bbb', name: 'worker', kind: 'app', manager: 'docker', status: 'exited', ports: [], details: [] },
                ],
            },
        })
        .save();

    return machine;
}

async function wfToolsSetup(plan: Plan = Plan.Pro, owner: User | null = null): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new()
        .onPlan(plan)
        .create({ name: 'Acme', ...(owner ? { owner_id: owner.id } : {}) });
    const machine = await wfToolsMachine(workspace);

    return [workspace, machine, await mcpKey(workspace)];
}

async function wfToolsViewer(workspace: Workspace): Promise<string> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    return mcpKey(workspace, viewer);
}

type Step = [string, string, Row, string?, string?];

async function wfToolsFlow(workspace: Workspace, steps: Step[], enabled = false, name = 'Test flow', agentAccess = 'auto'): Promise<Workflow> {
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
        enabled,
        run_as: workspace.owner_id,
        trigger: (steps[0][2].event as string | undefined) ?? 'manual',
        agent_access: agentAccess,
    })) as Workflow;
}

function wfToolsRestartFlow(workspace: Workspace, machine: Machine, name = 'Restart shop'): Promise<Workflow> {
    return wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 't'],
            ['bad', 'alert', { subject: 'Restart failed' }, 'r', 'failed'],
        ],
        false,
        name,
    );
}

function makeRun(workflow: Workflow, attributes: Row): Promise<WorkflowRun> {
    return workflow.runs().create({ graph: workflow.graph, steps: [], frontier: [], logs: [], ...attributes }) as Promise<WorkflowRun>;
}

const WF_TOOLS_READ = ['list_workflows', 'get_workflow', 'get_workflow_reference', 'list_workflow_templates', 'list_workflow_runs', 'get_workflow_run'];

const WF_TOOLS_WRITE = ['create_workflow', 'update_workflow', 'run_workflow', 'cancel_workflow_run', 'delete_workflow'];

const toolNames = async (workspace: Workspace, key: string) => ((await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as Row[]).map((t) => t.name as string);

test('tools are listed by what the connection and role allow', async () => {
    const [workspace, , key] = await wfToolsSetup();

    const all = new Map(((await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as Row[]).map((t) => [t.name as string, t]));
    expect(canonical([...all.keys()])).toEqual(canonical([...WF_TOOLS_READ, ...WF_TOOLS_WRITE]));
    expect(all.get('delete_workflow')!.annotations.destructiveHint).toBe(true);
    expect(all.get('cancel_workflow_run')!.annotations.destructiveHint).toBe(true);
    expect(all.get('update_workflow')!.annotations.destructiveHint).toBe(false);
    expect(all.get('get_workflow')!.annotations.readOnlyHint).toBe(true);
    expect(all.get('run_workflow')!.annotations.openWorldHint).toBe(true);
    expect(all.get('delete_workflow')!.inputSchema.required).toContain('confirm');

    expect(canonical(await toolNames(workspace, await mcpKey(workspace, null, [Scopes.READ])))).toEqual(canonical(WF_TOOLS_READ));

    expect(canonical(await toolNames(workspace, await wfToolsViewer(workspace)))).toEqual(canonical(WF_TOOLS_READ));
});

test('list_workflows shows each workflow like the Workflows page', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const monitor = await workspace.monitors().create({ name: 'Shop site', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' });
    const nightly = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'schedule', every: 'day', at: '03:00' }],
            ['b', 'backup', { machine_id: machine.id }, 't'],
        ],
        true,
        'Nightly',
    );
    await nightly.forceFill({ next_run_at: now().addHours(3) }).save();
    const down = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'monitor.down', monitor_id: monitor.id }],
            ['a', 'alert', { subject: 'Down' }, 't'],
        ],
        false,
        'Alarm',
    );
    for (const [i, state] of ['succeeded', 'failed'].entries()) {
        await makeRun(nightly, { state, trigger: { kind: 'schedule', summary: 'On schedule' }, started_at: now().subHours(2 - i) });
    }
    await makeRun(nightly, { state: 'succeeded', trigger: { kind: 'schedule', summary: 'Old' }, started_at: now().subDays(9) });

    const result = await mcpCall(workspace, key, 'list_workflows');
    expect(result.error).toBe(false);
    expect(data(result).total).toBe(2);
    expect(data(result).planAllows).toBe(true);
    expect((data(result).workflows as Row[]).map((w) => w.name)).toEqual(['Alarm', 'Nightly']);

    const [alarm, row] = data(result).workflows as Row[];
    expect(row).toMatchObject({
        id: nightly.id,
        enabled: true,
        trigger: 'schedule',
        triggerWords: 'Every day at 03:00 UTC',
        steps: 1,
        runs7d: 2,
        failed7d: 1,
    });
    expect(row.lastRun.state).toBe('failed');
    expect(row.nextRunAt).not.toBeNull();
    expect(row.url).toMatch(new RegExp(`/workflows/${nightly.id}$`));
    expect(alarm.triggerWords).toBe('A monitor goes down: Shop site');
    expect(alarm.enabled).toBe(false);
    expect(alarm.nextRunAt).toBeNull();
    expect(alarm.lastRun).toBeNull();

    const on = await mcpCall(workspace, key, 'list_workflows', { enabled: true });
    expect((data(on).workflows as Row[]).map((w) => w.name)).toEqual(['Nightly']);
    expect((data(await mcpCall(workspace, key, 'list_workflows', { trigger: 'monitor.down' })).workflows as Row[]).map((w) => w.id)).toEqual([down.id]);
});

test('get_workflow returns the graph, the steps in words and the problems, never the webhook URL', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'webhook' }],
            ['b', 'branch', { condition: 'trigger_field', field: 'ref', value: 'refs/heads/main' }, 't'],
            ['r', 'restart', { machine_id: machine.id, service: 'docker:aaa' }, 'b', 'true'],
            ['s', 'stop', { machine_id: machine.id, service: 'systemd:nginx.service' }, 'r'],
            ['a', 'alert', { subject: '', to: 'emails', emails: 'client@example.com' }, 'r', 'failed'],
            ['loose', 'wait', { minutes: 5 }],
        ],
        false,
        'CI',
    );
    const token = workflow.rotateWebhook();
    await workflow.save();

    const result = await mcpCall(workspace, key, 'get_workflow', { workflow: 'ci' });
    const d = data(result);
    expect(result.error).toBe(false);
    expect(result.text).not.toContain(token);
    expect(result.text).not.toContain('api/hooks');
    expect(d.id).toBe(workflow.id);
    expect(d.trigger).toEqual({ event: 'webhook', label: 'Webhook', words: 'Webhook' });
    expect(d.webhook.hasUrl).toBe(true);
    expect(d.runAs).toBe((await ownerOf(workspace)).name);
    expect(d.graph.nodes).toHaveLength(6);
    expect(d.graph.edges[0]).toMatchObject({ source: 't', port: 'out', target: 'b' });
    expect(d.canTurnOn).toBe(false);

    const steps = new Map((d.steps as Row[]).map((s) => [s.id as string, s]));
    expect((d.steps as Row[]).map((s) => s.id)).toEqual(['t', 'b', 'r', 's', 'a', 'loose']);
    expect(steps.get('b')!.does).toBe('Is ref “refs/heads/main”?');
    expect(steps.get('b')!.next).toEqual({ true: ['r'], false: [] });
    expect(steps.get('r')!.does).toBe('Restart shop on web-1');
    expect(steps.get('r')!.next).toEqual({ out: ['s'], failed: ['a'] });
    expect(steps.get('a')!.does).toBe('Email client@example.com: “…”');
    expect(steps.get('a')!.problem).toBe('Write what the alert says.');
    expect(steps.get('loose')!.connected).toBe(false);
    expect(d.problems).toEqual([{ step: 'a', title: 'alert', problem: 'Write what the alert says.' }]);
    const hints = (d.hints as Row[]).map((h) => h.hint);
    expect(hints).toContain('nginx isn’t managed by ServerOS yet, so this step would fail; adopt it first.');
    expect(hints).toContain('Nothing leads to this step, so it never runs.');

    expect(data(await mcpCall(workspace, key, 'get_workflow', { workflow: String(workflow.id) })).name).toBe('CI');
    const [other, , otherKey] = await wfToolsSetup();
    const missing = await mcpCall(other, otherKey, 'get_workflow', { workflow: workflow.id });
    expect(missing.error).toBe(true);
    expect(data(missing).error).toContain('No workflow');

    expect((await mcpCall(workspace, await wfToolsViewer(workspace), 'get_workflow', { workflow: workflow.id })).error).toBe(false);
});

test('get_workflow_reference matches what the server accepts, and its example is a working graph', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    await workspace.monitors().create({ name: 'Shop site', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' });

    const d = data(await mcpCall(workspace, key, 'get_workflow_reference'));
    expect((d.events as Row[]).map((e) => e.event)).toEqual(WorkflowSteps.EVENTS);
    expect(Object.fromEntries((d.kinds as Row[]).map((k) => [k.kind, k.ports]))).toEqual(WorkflowSteps.PORTS);
    expect((d.conditions as Row[]).map((c) => c.condition)).toEqual(WorkflowSteps.CONDITIONS);
    expect(d.limits.nodes).toBe(WorkflowSteps.MAX_NODES);
    expect(d.limits.edges).toBe(WorkflowSteps.MAX_EDGES);
    expect(Object.keys(d.placeholders.values)).toEqual(expect.arrayContaining(['{{service}}', '{{machine}}', '{{run_url}}']));
    expect(Object.keys(d.specialValues)).toEqual(expect.arrayContaining(['@trigger', '@all']));
    expect((d.events as Row[]).find((e) => e.event === 'schedule')!.filters.every.values).toEqual(['hour', 'day', 'week']);
    expect((d.kinds as Row[]).find((k) => k.kind === 'alert')!.rules.to.values).toEqual(WorkflowSteps.ALERT_TO);
    expect(d.choices.machines[0]).toMatchObject({ id: machine.id, name: 'web-1' });
    expect(d.choices.machines[0].services[0]).toEqual({ key: 'docker:aaa', name: 'shop', managed: true, container: true });
    expect(d.choices.monitors[0].name).toBe('Shop site');

    for (const [kind, rules] of Object.entries({
        redeploy: ['machine_id', 'service'],
        command: ['machine_id', 'service', 'command'],
        backup: ['machine_id'],
        check_monitor: ['monitor_id', 'timeout'],
        http: ['method', 'url', 'body'],
        alert: ['subject', 'message', 'tone', 'to', 'emails'],
        wait: ['minutes'],
    })) {
        expect(Object.keys((d.kinds as Row[]).find((k) => k.kind === kind)!.rules)).toEqual(rules);
    }

    expect(await WorkflowSteps.problems(WorkflowSteps.clean(WorkflowReference.example()), workspace)).toEqual({});
    expect(data(await mcpCall(workspace, key, 'get_workflow_reference', { include_choices: false })).choices).toBeNull();

    const workflow = await wfToolsFlow(workspace, [['t', 'trigger', { event: 'manual' }]]);
    const saved = await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, graph: d.example, enabled: true });
    expect(saved.error).toBe(false);
    expect(data(saved).workflow.enabled).toBe(true);
    expect((await workflow.fresh())!.trigger).toBe('service.down');
});

test('list_workflow_templates lists the picker’s templates', async () => {
    const [workspace, , key] = await wfToolsSetup();

    const d = data(await mcpCall(workspace, key, 'list_workflow_templates'));
    expect((d.templates as Row[]).map((t) => t.key)).toEqual(WorkflowTemplates.list().map((t) => t.key));
    expect(d.planAllows).toBe(true);
    expect(d.limit).toBe(100);

    const [essential, , essentialKey] = await wfToolsSetup(Plan.Essential);
    expect(data(await mcpCall(essential, essentialKey, 'list_workflow_templates')).planAllows).toBe(false);
});

test('create_workflow makes one from a template, off, credited via MCP', async () => {
    const [workspace, , key] = await wfToolsSetup();

    const result = await mcpCall(workspace, key, 'create_workflow', { template: 'ci-deploy', name: 'Ship it' });
    const workflow = await Workflow.query().sole();
    expect(result.error).toBe(false);
    expect(workflow.name).toBe('Ship it');
    expect(workflow.enabled).toBe(false);
    expect(workflow.trigger).toBe('webhook');
    expect(workflow.run_as).toBe(workspace.owner_id);
    expect(workflow.webhook_token).toMatch(/^wh_/);
    expect(result.text).not.toContain(workflow.webhook_token);
    expect(data(result).workflow.webhook.hasUrl).toBe(true);
    expect(data(result).workflow.problems).not.toEqual([]);
    expect(data(result).note).toContain('It’s off');

    const activity = await Activity.query().where('action', 'workflow.add').sole();
    expect(activity.subject).toBe('Ship it');
    expect(activity.user_id).toBe(workspace.owner_id);
    expect((activity.meta as Row).via).toBe('mcp');

    const blank = await mcpCall(workspace, key, 'create_workflow', { template: 'blank' });
    expect(data(blank).workflow.name).toBe('Untitled workflow');
    expect(data(blank).workflow.problems[0].problem).toBe('Add at least one step after the trigger.');

    const bad = await mcpCall(workspace, key, 'create_workflow', { template: 'nope' });
    expect(bad.error).toBe(true);
    expect(data(bad).error).toContain('The template must be one of');
});

test('create_workflow needs Pro, and stops at 100', async () => {
    const [essential, , essentialKey] = await wfToolsSetup(Plan.Essential);
    const denied = await mcpCall(essential, essentialKey, 'create_workflow', { template: 'blank' });
    expect(denied.error).toBe(true);
    expect(data(denied).error).toBe('Workflows aren’t included in this workspace’s plan. Choose a plan that includes them to use them.');
    expect(await Workflow.query().count()).toBe(0);

    const [workspace, , key] = await wfToolsSetup();
    const graph = (await WorkflowTemplates.build('blank', workspace)).graph;
    for (let i = 1; i <= 100; i++) {
        await workspace.workflows().create({ name: `W${i}`, graph, trigger: 'manual' });
    }
    const full = await mcpCall(workspace, key, 'create_workflow', { template: 'blank' });
    expect(full.error).toBe(true);
    expect(data(full).error).toBe('A workspace can have 100 workflows.');

    expect(data(await mcpCall(workspace, await wfToolsViewer(workspace), 'create_workflow', { template: 'blank' })).error).toContain('doesn’t allow that');
    expect(data(await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'create_workflow', { template: 'blank' })).error).toContain('read-only');
});

test('update_workflow replaces the graph as the editor saves it, laying out new steps', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [['t', 'trigger', { event: 'manual' }]], false, 'Draft');
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });

    const result = await mcpCall(workspace, await mcpKey(workspace, admin), 'update_workflow', {
        workflow: 'Draft',
        name: '  Keep shop up ',
        description: 'Restarts shop',
        graph: {
            nodes: [
                { id: 'start', kind: 'trigger', rules: { event: 'manual' } },
                { id: 'restart', kind: 'restart', rules: { machine_id: machine.id, service: 'docker:aaa' } },
                { id: 'ok', kind: 'alert', title: 'All good', rules: { subject: 'Restarted {{service}}', tone: 'good' } },
                { id: 'bad', kind: 'alert', rules: { subject: 'Restart failed' } },
            ],
            edges: [
                { source: 'start', target: 'restart' },
                { source: 'restart', port: 'out', target: 'ok' },
                { source: 'restart', port: 'failed', target: 'bad' },
            ],
        },
    });

    await workflow.refresh();
    const graph = workflow.graph as Row;
    const nodes = new Map((Object.values(graph.nodes) as Row[]).map((n) => [n.id as string, n]));
    expect(result.error).toBe(false);
    expect(canonical(data(result).changed)).toEqual(canonical(['name', 'description', 'graph']));
    expect(workflow.name).toBe('Keep shop up');
    expect(workflow.description).toBe('Restarts shop');
    expect(workflow.enabled).toBe(false);
    expect(workflow.run_as).toBe(admin.id);
    expect(graph.edges).toHaveLength(3);
    expect(nodes.get('restart')!.title).toBe('Restart a service');
    expect(nodes.get('ok')!.title).toBe('All good');
    expect([nodes.get('start')!.y, nodes.get('restart')!.y, nodes.get('ok')!.y]).toEqual([0, 200, 400]);
    expect(nodes.get('ok')!.x).not.toBe(nodes.get('bad')!.x);
    expect(data(result).workflow.problems).toEqual([]);
    expect(data(result).workflow.runAs).toBe(admin.name);

    const activity = await Activity.query().where('action', 'workflow.update').sole();
    expect(activity.user_id).toBe(admin.id);
    expect((activity.meta as Row).via).toBe('mcp');

    expect(data(await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, enabled: true })).note).toContain('is on');
    expect((await workflow.fresh())!.enabled).toBe(true);
    await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, enabled: false });
    expect((await workflow.fresh())!.enabled).toBe(false);
    expect(await Activity.query().orderBy('id').pluck<string>('action')).toEqual(['workflow.update', 'workflow.enable', 'workflow.disable']);
    expect((await workflow.fresh())!.run_as).toBe(workspace.owner_id);

    const nothing = await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id });
    expect(nothing.error).toBe(true);
    expect(data(nothing).error).toContain('Give what to change');
});

test('update_workflow won’t turn on a workflow with problems, or on a plan without workflows', async () => {
    const [workspace, , key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['r', 'restart', { machine_id: '', service: '' }, 't'],
    ]);

    const result = await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, enabled: true });
    expect(result.error).toBe(true);
    expect(data(result).error).toContain('Fix the steps marked with a warning before turning it on.');
    expect(data(result).error).toContain('Choose a machine.');
    expect((await workflow.fresh())!.enabled).toBe(false);
    expect(await Activity.query().count()).toBe(0);

    const draft = await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, name: 'Draft' });
    expect(draft.error).toBe(false);
    expect(data(draft).workflow.problems[0]).toEqual({ step: 'r', title: 'restart', problem: 'Choose a machine.' });
    expect(data(draft).note).toContain('fix its problems');

    const on = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['a', 'alert', { subject: 'x' }, 't'],
        ],
        true,
        'On',
    );
    const broken = await mcpCall(workspace, key, 'update_workflow', {
        workflow: on.id,
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', rules: { event: 'manual' } },
                { id: 'a', kind: 'alert', rules: [] },
            ],
            edges: [{ source: 't', target: 'a' }],
        },
    });
    expect(broken.error).toBe(true);
    expect(data(broken).error).toContain('pass enabled false');

    const [essential, , essentialKey] = await wfToolsSetup(Plan.Essential);
    const ok = await wfToolsFlow(essential, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { subject: 'x' }, 't'],
    ]);
    const plan = await mcpCall(essential, essentialKey, 'update_workflow', { workflow: ok.id, enabled: true });
    expect(plan.error).toBe(true);
    expect(data(plan).error).toBe('Workflows aren’t included in this workspace’s plan. Choose a plan that includes them to turn one on.');
    expect((await mcpCall(essential, essentialKey, 'update_workflow', { workflow: ok.id, name: 'Still off' })).error).toBe(false);
});

test('update_workflow tells the agent what is wrong with a graph instead of dropping it', async () => {
    const [workspace, , key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { subject: 'x' }, 't'],
    ]);
    const before = workflow.graph;

    const result = await mcpCall(workspace, key, 'update_workflow', {
        workflow: workflow.id,
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', rules: { event: 'manual' } },
                { id: 't2', kind: 'trigger' },
                { id: 'x', kind: 'teleport' },
                { id: 'a', kind: 'alert', rules: { subject: ['nested'] } },
                { id: 'a', kind: 'wait' },
                { id: 'bad id!', kind: 'wait' },
            ],
            edges: [
                { source: 't', port: 'failed', target: 'a' },
                { source: 't', target: 'ghost' },
                { source: 'a', target: 't' },
            ],
        },
    });

    const error = data(result).error as string;
    expect(result.error).toBe(true);
    expect(error).toContain('The graph wasn’t saved');
    expect(error).toContain('one trigger');
    expect(error).toContain('kind must be one of');
    expect(error).toContain('rules.subject must be a string');
    expect(error).toContain('Two steps have the id “a”');
    expect(error).toContain('nodes[5].id');
    expect(error).toContain('a trigger step leaves by out, not “failed”');
    expect(error).toContain('target must be the id of a step');
    expect(error).toContain('nothing can lead into the trigger');
    expect((await workflow.fresh())!.graph).toEqual(before);

    const notObject = await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, graph: { nodes: 'x' } });
    expect(notObject.error).toBe(true);
    expect(data(notObject).error).toContain('graph.nodes must be a list');

    const tooMany = await mcpCall(workspace, key, 'update_workflow', {
        workflow: workflow.id,
        graph: { nodes: Array.from({ length: 61 }, (_, i) => ({ id: `n${i + 1}`, kind: 'wait' })), edges: [] },
    });
    expect(data(tooMany).error).toContain('up to 60 steps');
});

test('update_workflow sets the schedule’s next run and makes a webhook URL it never shows', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    travelTo(now().setTimeOfDay(2, 0));
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['b', 'backup', { machine_id: machine.id }, 't'],
    ]);

    const scheduled = await mcpCall(workspace, key, 'update_workflow', {
        workflow: workflow.id,
        enabled: true,
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', rules: { event: 'schedule', every: 'day', at: '03:30' } },
                { id: 'b', kind: 'backup', rules: { machine_id: machine.id } },
            ],
            edges: [{ source: 't', target: 'b' }],
        },
    });
    expect(scheduled.error).toBe(false);
    expect((await workflow.fresh())!.next_run_at!.format('H:i')).toBe('03:30');
    expect(data(scheduled).workflow.trigger.words).toBe('Every day at 03:30 UTC');
    expect(data(scheduled).workflow.nextRunAt).not.toBeNull();

    const hooked = await mcpCall(workspace, key, 'update_workflow', {
        workflow: workflow.id,
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', rules: { event: 'webhook' } },
                { id: 'b', kind: 'backup', rules: { machine_id: machine.id } },
            ],
            edges: [{ source: 't', target: 'b' }],
        },
    });
    await workflow.refresh();
    expect(hooked.error).toBe(false);
    expect(workflow.trigger).toBe('webhook');
    expect(workflow.next_run_at).toBeNull();
    expect(workflow.webhook_token).toMatch(/^wh_/);
    expect(hooked.text).not.toContain(workflow.webhook_token);
    expect(data(hooked).workflow.webhook.hasUrl).toBe(true);

    const token = workflow.webhook_token;
    await mcpCall(workspace, key, 'update_workflow', { workflow: workflow.id, name: 'Hooked' });
    expect((await workflow.fresh())!.webhook_token).toBe(token);
});

test('workflows with commands need two-factor and a connection that may run commands', async () => {
    const [workspace, machine] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [['t', 'trigger', { event: 'manual' }]]);
    const graph = {
        nodes: [
            { id: 't', kind: 'trigger', rules: { event: 'manual' } },
            { id: 'c', kind: 'command', rules: { machine_id: machine.id, service: 'docker:aaa', command: 'php artisan migrate --force' } },
        ],
        edges: [{ source: 't', target: 'c' }],
    };

    const writeOnly = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'update_workflow', { workflow: workflow.id, graph });
    expect(writeOnly.error).toBe(true);
    expect(data(writeOnly).error).toContain('needs a connection allowed to run commands');
    expect(WorkflowSteps.hasCommand(WorkflowSteps.clean((await workflow.fresh())!.graph))).toBe(false);

    const noTwoFactor = await mcpCall(workspace, await mcpKey(workspace), 'update_workflow', { workflow: workflow.id, graph });
    expect(noTwoFactor.error).toBe(true);
    expect(data(noTwoFactor).error).toBe('Workflows that run commands run them as you, so turn on two-factor authentication first.');

    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const saved = await mcpCall(workspace, await mcpKey(workspace), 'update_workflow', { workflow: workflow.id, graph });
    expect(saved.error).toBe(false);
    expect(WorkflowSteps.hasCommand(WorkflowSteps.clean((await workflow.fresh())!.graph))).toBe(true);
    expect((data(saved).workflow.steps as Row[]).find((s) => s.id === 'c')!.does).toBe('Run “php artisan migrate --force” in shop on web-1');

    const run = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'run_workflow', { workflow: workflow.id });
    expect(run.error).toBe(true);
    expect(data(run).error).toContain('so running it needs a connection allowed to run commands');
    expect(await WorkflowRun.query().count()).toBe(0);
});

test('run_workflow runs it now like the Run button, and the run can be followed', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const workflow = await wfToolsRestartFlow(workspace, machine);
    const owner = await ownerOf(workspace);

    const result = await mcpCall(workspace, key, 'run_workflow', { workflow: 'Restart shop' });
    const run = await WorkflowRun.query().sole();
    const job = await DaemonJob.query().sole();

    const r = data(result).run as Row;
    expect(result.error).toBe(false);
    expect(r.id).toBe(run.id);
    expect(r.state).toBe('running');
    expect(r.trigger).toMatchObject({ kind: 'manual', summary: 'Run by ' + owner.name });
    expect(r.trigger.data).toMatchObject({ test: true, machine: 'web-1', service_key: 'docker:aaa' });
    expect(r.user).toBe(owner.name);
    expect(Object.fromEntries((r.steps as Row[]).map((s) => [s.id, s.state]))).toEqual({ t: 'succeeded', r: 'running' });
    expect((r.steps as Row[]).find((s) => s.id === 'r')!.jobs).toEqual([job.id]);
    expect(r.notReached).toEqual(['bad']);
    expect(data(result).note).toContain('still going');
    expect(job.only(['kind', 'service', 'workflow_run_id'])).toEqual({ kind: 'service_action', service: 'docker:aaa', workflow_run_id: run.id });
    expect(run.user_id).toBe(workspace.owner_id);

    const activity = await Activity.query().where('action', 'workflow.run').sole();
    expect(activity.meta).toMatchObject({ run: run.id, trigger: 'manual', via: 'mcp' });

    withoutDefer();
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'failed', log: ['line one'], error: { message: 'container not found' } } }],
        })
    ).assertOk();

    const followed = await mcpCall(workspace, key, 'get_workflow_run', { run: run.id, logs: 50 });
    const f = data(followed);
    const steps = new Map((f.steps as Row[]).map((s) => [s.id as string, s]));
    expect(followed.error).toBe(false);
    expect(f.state).toBe('succeeded');
    expect(f.finished).toBe(true);
    expect(f.workflow).toEqual({ id: workflow.id, name: 'Restart shop' });
    expect(steps.get('r')).toMatchObject({ state: 'failed', message: 'container not found', leftBy: 'failed' });
    expect(steps.get('bad')!.state).toBe('succeeded');
    expect(f.notReached).toEqual([]);
    expect((f.logs as Row[]).map((l) => l.message)).toContain('line one');
    expect(f.logs[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    expect((await mcpCall(workspace, await wfToolsViewer(workspace), 'get_workflow_run', { run: run.id })).error).toBe(false);
});

test('run_workflow waits for a run that finishes on its own', async () => {
    const [workspace, , key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'webhook' }],
        ['b', 'branch', { condition: 'trigger_field', field: 'ref', value: 'refs/heads/main' }, 't'],
        ['a', 'alert', { subject: 'Main {{data.ref}}' }, 'b', 'true'],
    ]);

    const result = await mcpCall(workspace, key, 'run_workflow', { workflow: workflow.id, wait: 5 });
    const r = data(result).run as Row;
    expect(r.state).toBe('succeeded');
    expect(data(result).note).toBe(`Run #${r.id} succeeded.`);
    expect((r.steps as Row[]).find((s) => s.id === 'b')!.leftBy).toBe('true');
    expect((r.steps as Row[]).find((s) => s.id === 'a')!.message).toBe('Sent “Main refs/heads/main” to the team');
});

test('run_workflow refuses what the Run button refuses', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const broken = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['r', 'restart', { machine_id: machine.id, service: '' }, 't'],
        ],
        false,
        'Broken',
    );
    const result = await mcpCall(workspace, key, 'run_workflow', { workflow: broken.id });
    expect(result.error).toBe(true);
    expect(data(result).error).toBe('Fix the steps marked with a warning first. r (“restart”): Choose a service.');

    const ok = await wfToolsRestartFlow(workspace, machine);
    for (let i = 1; i <= Workflow.RUNS_PER_HOUR; i++) {
        await makeRun(ok, { state: 'succeeded', trigger: { kind: 'manual', summary: 'x' }, started_at: now().subMinutes(5) });
    }
    const limited = await mcpCall(workspace, key, 'run_workflow', { workflow: ok.id });
    expect(limited.error).toBe(true);
    expect(data(limited).error).toBe('It has run 30 times in the last hour; try again later.');

    const [essential, other, essentialKey] = await wfToolsSetup(Plan.Essential);
    const flow = await wfToolsRestartFlow(essential, other);
    expect(data(await mcpCall(essential, essentialKey, 'run_workflow', { workflow: flow.id })).error).toBe('Workflows aren’t included in this workspace’s plan.');

    expect(data(await mcpCall(workspace, await wfToolsViewer(workspace), 'run_workflow', { workflow: ok.id })).error).toContain('doesn’t allow that');
    expect(await DaemonJob.query().count()).toBe(0);
});

test('a test run only ever pretends to be about this workspace’s machines', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const [, foreign] = await wfToolsSetup();
    await foreign.update({ name: 'their-secret-box' });
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'service.down', machine_id: foreign.id }],
        ['a', 'alert', { subject: '{{service}} on {{machine}}' }, 't'],
    ]);

    const result = await mcpCall(workspace, key, 'run_workflow', { workflow: workflow.id });
    expect(data(result).run.trigger.data).toMatchObject({ machine_id: machine.id, machine: 'web-1' });
    expect(result.text).not.toContain('their-secret-box');
});

test('list_workflow_runs lists runs newest first, by workflow, state and page', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const a = await wfToolsRestartFlow(workspace, machine, 'A');
    const b = await wfToolsRestartFlow(workspace, machine, 'B');
    const make = (w: Workflow, state: string, steps: Row = []) =>
        makeRun(w, { state, trigger: { kind: 'schedule', summary: 'On schedule' }, steps, started_at: now(), finished_at: state === 'running' ? null : now() });
    const first = await make(a, 'succeeded');
    const failed = await make(a, 'failed', { r: { state: 'failed', message: 'container not found', unhandled: true } });
    const other = await make(b, 'running');
    const [elsewhere, theirMachine] = await wfToolsSetup();
    await make(await wfToolsRestartFlow(elsewhere, theirMachine), 'failed');

    const all = data(await mcpCall(workspace, key, 'list_workflow_runs'));
    expect((all.runs as Row[]).map((r) => r.id)).toEqual([other.id, failed.id, first.id]);
    expect(all.runs[0].workflow).toBe('B');
    expect(all.runs[1].failedBecause).toBe('container not found');
    expect(all.more).toBe(false);

    expect((data(await mcpCall(workspace, key, 'list_workflow_runs', { workflow: 'A' })).runs as Row[]).map((r) => r.id)).toEqual([failed.id, first.id]);
    expect((data(await mcpCall(workspace, key, 'list_workflow_runs', { state: 'failed' })).runs as Row[]).map((r) => r.id)).toEqual([failed.id]);

    const page = data(await mcpCall(workspace, key, 'list_workflow_runs', { limit: 2 }));
    expect(page.more).toBe(true);
    expect(page.nextBefore).toBe(failed.id);
    expect((data(await mcpCall(workspace, key, 'list_workflow_runs', { before: failed.id })).runs as Row[]).map((r) => r.id)).toEqual([first.id]);
});

test('runs are only found in this workspace, and under the workflow named', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const a = await wfToolsRestartFlow(workspace, machine, 'A');
    const b = await wfToolsRestartFlow(workspace, machine, 'B');
    const run = await makeRun(a, { state: 'succeeded', trigger: { kind: 'manual', summary: 'x' }, started_at: now() });
    const [other, , otherKey] = await wfToolsSetup();

    const wrongWorkspace = await mcpCall(other, otherKey, 'get_workflow_run', { run: run.id });
    expect(wrongWorkspace.error).toBe(true);
    expect(data(wrongWorkspace).error).toContain(`No run #${run.id}`);

    const wrongWorkflow = await mcpCall(workspace, key, 'get_workflow_run', { run: run.id, workflow: b.id });
    expect(wrongWorkflow.error).toBe(true);
    expect(data(wrongWorkflow).error).toBe(`Run #${run.id} isn’t a run of “B”.`);

    expect(data(await mcpCall(other, otherKey, 'cancel_workflow_run', { run: run.id, confirm: 'A' })).error).toContain(`No run #${run.id}`);
});

test('cancel_workflow_run stops a run after the person confirms', async () => {
    const [workspace, , key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(
        workspace,
        [
            ['t', 'trigger', { event: 'manual' }],
            ['w', 'wait', { minutes: 10 }, 't'],
            ['a', 'alert', { subject: 'x' }, 'w'],
        ],
        false,
        'Slow',
    );
    const runId = data(await mcpCall(workspace, key, 'run_workflow', { workflow: workflow.id })).run.id as number;
    const find = async () => (await WorkflowRun.query().find(runId))!;
    expect((await find()).steps.w.state).toBe('waiting');

    const unconfirmed = await mcpCall(workspace, key, 'cancel_workflow_run', { run: runId });
    expect(unconfirmed.error).toBe(true);
    expect(data(unconfirmed).error).toContain('“Slow”');
    expect((await find()).state).toBe('running');
    expect(data(await mcpCall(workspace, key, 'cancel_workflow_run', { run: runId, confirm: 'slow' })).error).toContain('doesn’t match');

    const cancelled = await mcpCall(workspace, key, 'cancel_workflow_run', { run: runId, confirm: 'Slow' });
    const run = await find();
    expect(cancelled.error).toBe(false);
    expect(run.state).toBe('cancelled');
    expect(run.steps.w.state).toBe('cancelled');
    expect(data(cancelled).run.state).toBe('cancelled');
    expect(run.logs[run.logs.length - 1].message).toBe(`Cancelled by ${(await ownerOf(workspace)).name}.`);

    const again = await mcpCall(workspace, key, 'cancel_workflow_run', { run: runId });
    expect(again.error).toBe(false);
    expect(data(again).note).toContain('already cancelled');

    expect(data(await mcpCall(workspace, await wfToolsViewer(workspace), 'cancel_workflow_run', { run: runId, confirm: 'Slow' })).error).toContain('doesn’t allow that');
});

test('delete_workflow needs the name typed, and is recorded', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const workflow = await wfToolsRestartFlow(workspace, machine, 'Old one');
    await makeRun(workflow, { state: 'succeeded', trigger: { kind: 'manual', summary: 'x' }, started_at: now() });

    const unconfirmed = await mcpCall(workspace, key, 'delete_workflow', { workflow: workflow.id });
    expect(unconfirmed.error).toBe(true);
    expect(data(unconfirmed).error).toContain('confirm set to the workflow’s name exactly: “Old one”');
    expect(data(await mcpCall(workspace, key, 'delete_workflow', { workflow: workflow.id, confirm: 'Old' })).error).toContain('doesn’t match');
    expect(await Workflow.query().count()).toBe(1);

    const [other, , otherKey] = await wfToolsSetup();
    expect(data(await mcpCall(other, otherKey, 'delete_workflow', { workflow: workflow.id, confirm: 'Old one' })).error).toContain('No workflow');
    expect(data(await mcpCall(workspace, await wfToolsViewer(workspace), 'delete_workflow', { workflow: workflow.id, confirm: 'Old one' })).error).toContain('doesn’t allow that');

    const deleted = await mcpCall(workspace, key, 'delete_workflow', { workflow: 'old one', confirm: 'Old one' });
    expect(deleted.error).toBe(false);
    expect(data(deleted).deleted).toEqual({ id: workflow.id, name: 'Old one' });
    expect(await Workflow.query().count()).toBe(0);
    expect(await WorkflowRun.query().count()).toBe(0);

    const activity = await Activity.query().where('action', 'workflow.remove').sole();
    expect(activity.subject).toBe('Old one');
    expect((activity.meta as Row).via).toBe('mcp');
});

test('workflows are found by name, and several with one name need the id', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const one = await wfToolsRestartFlow(workspace, machine, 'Twin');
    const two = await wfToolsRestartFlow(workspace, machine, 'Twin');

    const ambiguous = await mcpCall(workspace, key, 'get_workflow', { workflow: 'twin' });
    expect(ambiguous.error).toBe(true);
    expect(data(ambiguous).error).toBe(`Several workflows are called “twin”: #${one.id}, #${two.id}. Use the id.`);

    const close = await mcpCall(workspace, key, 'get_workflow', { workflow: 'tw' });
    expect(data(close).error).toContain('Did you mean: Twin, Twin?');

    expect(data(await mcpCall(workspace, key, 'get_workflow', { workflow: ['x'] })).error).toContain('must be an id or a name');
});

test('get_workflow_run leaves a command step’s output out for people who don’t manage machines', async () => {
    const [workspace, machine, key] = await wfToolsSetup();
    const workflow = await wfToolsFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['c', 'command', { machine_id: String(machine.id), service: 'docker:aaa', command: 'printenv' }, 't'],
    ]);
    const run = (await WorkflowRun.query().create({
        workflow_id: workflow.id,
        state: 'succeeded',
        trigger: { kind: 'manual', summary: 'By hand' },
        graph: workflow.graph,
        steps: { t: { state: 'succeeded' }, c: { state: 'succeeded', message: 'Command finished: DB_PASSWORD=hunter2' } },
        frontier: [],
        started_at: now(),
        finished_at: now(),
        logs: [
            { t: 1, node: 'c', level: 'info', message: 'DB_PASSWORD=hunter2' },
            { t: 2, node: 'c', level: 'success', message: 'Run a command: Command finished: DB_PASSWORD=hunter2' },
        ],
    })) as WorkflowRun;

    const hidden = data(await mcpCall(workspace, await wfToolsViewer(workspace), 'get_workflow_run', { run: run.id }));
    expect(JSON.stringify(hidden)).not.toContain('hunter2');
    expect((hidden.steps as Row[]).find((s) => s.id === 'c')!.message).toBe('Command finished');
    expect(hidden.logs).toHaveLength(1);
    expect(hidden.logs[0].message).toBe('Run a command: Command finished');

    const shown = data(await mcpCall(workspace, key, 'get_workflow_run', { run: run.id }));
    expect((shown.steps as Row[]).find((s) => s.id === 'c')!.message).toBe('Command finished: DB_PASSWORD=hunter2');
    expect(shown.logs).toHaveLength(2);
});
