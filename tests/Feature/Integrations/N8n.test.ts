/** tests/Feature/Integrations/N8nTest.php */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { Notification } from '@/server/notifications';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';
import { N8nWorkflows } from '@/server/support/Integrations/N8n/N8nWorkflows';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, getJson, pestTest, postJson, travel, type TestResponse, matchArray } from '@tests/harness';
import { FakeN8n } from '@tests/Support/FakeN8n';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    Notification.fake();
    config({ 'app.url': 'https://panel.example.com' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return host.endsWith('.internal') || host === 'localhost' ? ['10.9.9.9'] : ['93.184.215.14'];
            }
        })(),
    );
});

async function n8nConnect(workspace: Workspace, key: string = FakeN8n.KEY, url: string | null = 'https://acme.app.n8n.cloud', as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/n8n'), { credentials: { token: key, url } });
}

async function n8nAccount(workspace: Workspace, url = 'https://acme.app.n8n.cloud'): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'n8n',
        label: 'acme.app.n8n.cloud',
        credentials: { token: FakeN8n.KEY, url },
        fingerprint: Integration.fingerprintOf('n8n', { token: FakeN8n.KEY, url }),
        meta: { instance: url, workflows: 1, active: 1, webhooks: 1 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function n8nMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

type After = [string, string, Row, string?, string?];

async function n8nFlow(workspace: Workspace, rules: Row, after: After[] = [], event = 'manual'): Promise<Workflow> {
    const nodes: Row[] = [
        { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event } },
        { id: 'n', kind: 'n8n', x: 0, y: 200, title: '', description: '', rules },
    ];
    const edges: Row[] = [{ id: 'e0', source: 't', port: 'out', target: 'n' }];
    after.forEach((step, i) => {
        nodes.push({ id: step[0], kind: step[1], x: 0, y: 400 + i * 200, title: '', description: '', rules: step[2] });
        edges.push({ id: `e${step[0]}`, source: step[3] ?? 'n', port: step[4] ?? 'out', target: step[0] });
    });

    return workspace.workflows().create({
        name: 'Tell n8n',
        graph: WorkflowSteps.clean({ nodes, edges }),
        enabled: true,
        run_as: workspace.owner_id,
        trigger: event,
    }) as Promise<Workflow>;
}

async function n8nMachine(workspace: Workspace): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            cpu_percent: 41,
            inventory: { services: [{ key: 'docker:aaa', name: 'shop', kind: 'app', status: 'exited', details: { managed: 'true' } }] },
        })
        .save();

    return machine;
}

const engine = (): WorkflowEngine => WorkflowEngine.make();

/** app(WorkflowEngine::class)->start(...): every case here expects a run. */
async function start(workflow: Workflow, kind: string, summary: string, data: Row = {}, user: User | null = null, limited = true): Promise<WorkflowRun> {
    const run = await engine().start(workflow, kind, summary, data, user, limited);
    expect(run).not.toBeNull();

    return run!;
}

test('connecting n8n lists its workflows with the API key, keeps the key encrypted and the address tidy', async () => {
    const n8n = FakeN8n.install();
    n8n.workflow('Deploy alerts');
    n8n.workflow('Nightly report', null, false);
    const workspace = await WorkspaceFactory.new().create();

    (await n8nConnect(workspace, FakeN8n.KEY, 'acme.app.n8n.cloud/api/v1/')).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('acme.app.n8n.cloud');
    expect(integration.credential('token')).toBe(FakeN8n.KEY);
    expect(integration.credential('url')).toBe('https://acme.app.n8n.cloud');
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeN8n.KEY);
    expect(integration.meta).toEqual({ instance: 'https://acme.app.n8n.cloud', workflows: 2, active: 1, webhooks: 1 });
    expect(n8n.called()).toEqual(['GET workflows']);
    expect(n8n.calls[0].query).toMatchObject({ limit: '250', excludePinnedData: 'true' });
    Http.assertSent((r) => r.hasHeader('X-N8N-API-KEY', FakeN8n.KEY) && r.url().startsWith('https://acme.app.n8n.cloud/api/v1/'));

    const activity = await Activity.query().where('action', 'integration.connect').sole();
    expect(await ActivityLine.sentence(activity)).toBe((await owner(workspace)).name + ' connected acme.app.n8n.cloud (n8n)');
    expect(JSON.stringify(activity.meta)).not.toContain(FakeN8n.KEY);

    const url = workspace.url('/integrations/' + integration.id);
    const page = (await actingAs(await owner(workspace)).get(url)).assertOk();
    expect((page.inertiaProps('integration') as Row).summary).toBe('2 workflows on acme.app.n8n.cloud');
    const provider = page.inertiaProps('provider') as { capabilities: Row[]; fields: Row[] };
    expect(provider.capabilities[0].key).toBe('workflows');
    expect(provider.fields[1].value).toBeNull();
    const deferred = await deferredOnly(await owner(workspace), url, page);
    const account = deferred.account as { workflows: Row[]; api: { baseUrl: string; examples: { json: string }[] } };
    expect(account.workflows).toHaveLength(2);
    matchArray(account.workflows[0], { name: 'Deploy alerts', active: true, problem: null, webhook: { node: 'Webhook', method: 'POST', answers: false } });
    expect(account.workflows[1].problem).toBe('It doesn’t start with a Webhook trigger. Add one in n8n to start it from ServerOS.');
    expect(account.api.baseUrl).toBe('https://panel.example.com/api/v1');
    expect(account.api.examples).toHaveLength(2);
    matchArray(JSON.parse(account.api.examples[0].json).nodes[0], {
        type: 'n8n-nodes-base.httpRequest',
        parameters: { url: 'https://panel.example.com/api/v1/machines', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {} },
    });
    expect(JSON.stringify(page.inertiaPage().props) + JSON.stringify(deferred)).not.toContain(FakeN8n.KEY);
});

pestTest(
    'an n8n address in a private network, or one that isn’t https, is refused before anything is sent',
    {
        'plain http': ['http://n8n.example.com'],
        loopback: ['https://127.0.0.1'],
        'a private address': ['https://10.0.0.5:5678'],
        'link local': ['https://169.254.169.254'],
        'a name that points inside': ['https://n8n.internal'],
        'a password in it': ['https://user:secret@n8n.example.com'],
    } as Record<string, [string]>,
    async (url) => {
        FakeN8n.install();
        const workspace = await WorkspaceFactory.new().create();

        (await n8nConnect(workspace, FakeN8n.KEY, url)).assertSessionHasErrors('credentials.url');

        expect(await Integration.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

test('a self-hosted panel can reach its own n8n on a private address when it allows that', async () => {
    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': true });
    const n8n = FakeN8n.install();
    const workspace = await WorkspaceFactory.new().create();

    (await n8nConnect(workspace, FakeN8n.KEY, 'http://10.0.0.5:5678')).assertSessionHasNoErrors();

    expect((await Integration.query().sole()).credential('url')).toBe('http://10.0.0.5:5678');
    expect(n8n.calls[0].host).toBe('10.0.0.5');
});

test('a key n8n turns down is never saved, and only people who manage machines connect n8n', async () => {
    FakeN8n.install();
    const workspace = await WorkspaceFactory.new().create();

    (await n8nConnect(workspace, 'fake-wrong-n8n-key-for-tests')).assertSessionHasErrors({ 'credentials.token': 'n8n turned these details down. Check they’re copied in full and still valid.' });
    (await n8nConnect(workspace, FakeN8n.KEY, 'https://acme.app.n8n.cloud', await n8nMember(workspace, 'viewer'))).assertForbidden();

    expect(await Integration.query().count()).toBe(0);
});

test('the webhook ServerOS calls is read from the workflow’s nodes, as n8n builds its production URL', async () => {
    const instance = 'https://acme.app.n8n.cloud';
    const hook = (parameters: Row, node: Row = {}) => N8nWorkflows.webhook({ name: 'Webhook', type: 'n8n-nodes-base.webhook', webhookId: 'abc-123', parameters, ...node }, 'wf1', instance);

    expect(hook({ httpMethod: 'POST', path: '/deploy hook' })).toMatchObject({ url: instance + '/webhook/deploy%20hook', method: 'POST', answers: false, problem: null });
    expect(hook({ httpMethod: 'POST', path: '' }).url).toBe(instance + '/webhook/abc-123');
    expect(hook({ httpMethod: ['GET', 'PATCH', 'POST'], path: 'x', responseMode: 'lastNode' })).toMatchObject({ method: 'POST', answers: true });
    expect(hook({ httpMethod: 'PUT', path: 'x', responseMode: 'responseNode' })).toMatchObject({ method: 'PUT', answers: true });
    expect(hook({ path: 'x' }).problem).toBe('Its webhook only takes GET. Set its HTTP Method to POST.');
    expect(hook({ httpMethod: 'POST', path: 'orders/:id' })).toMatchObject({ url: null, problem: 'Its webhook path has a route parameter in it. Use a fixed path to start it from ServerOS.' });
    expect(hook({ httpMethod: 'POST', path: 'x', authentication: 'headerAuth' }).problem).toBe(
        'Its webhook asks for a login, which ServerOS can’t send. Set its Authentication to None and keep the long random path n8n made.',
    );
    expect(N8nWorkflows.webhook({ name: 'My Hook', parameters: { httpMethod: 'POST', path: 'go' } }, 'wf1', instance).url).toBe(instance + '/webhook/wf1/my%20hook/go');

    const disabled = N8nWorkflows.describe(
        { id: 'wf2', name: 'Off', nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook', disabled: true, parameters: { httpMethod: 'POST', path: 'x' } }] },
        instance,
    );
    expect(disabled.problem).toBe('Its Webhook trigger is turned off in n8n.');

    const n8n = FakeN8n.install();
    n8n.workflow('Deploy alerts', { httpMethod: ['GET', 'POST'], path: 'deploy', responseMode: 'lastNode' });
    n8n.workflow('Lookup', { path: 'lookup' });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);

    const body = (await actingAs(await owner(workspace)).getJson(workspace.url(`/integrations/${account.id}/n8n/workflows`))).assertOk().json() as { error: unknown; workflows: Row[] };
    expect(body.error).toBeNull();
    matchArray(body.workflows[0], {
        name: 'Deploy alerts',
        webhook: { node: 'Webhook', method: 'POST', answers: true },
        problem: null,
        href: 'https://acme.app.n8n.cloud/workflow/wf000001',
    });
    expect(body.workflows[1].problem).toBe('Its webhook only takes GET. Set its HTTP Method to POST.');
    expect(JSON.stringify(body)).not.toContain('/webhook/');

    (await actingAs(await n8nMember(workspace, 'viewer')).getJson(workspace.url(`/integrations/${account.id}/n8n/workflows`))).assertForbidden();
});

test('a workflow step that doesn’t wait posts what happened to the webhook and goes on once n8n has it', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Deploy alerts');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const machine = await n8nMachine(workspace);
    const monitor = await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', status: 'down', last_error: 'Timed out', interval_seconds: 60, timeout_seconds: 10 });
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id, workflow_name: 'Deploy alerts', wait: 'no', body: '{"reason": "{{trigger}}"}' }, [], 'monitor.down');
    expect(await WorkflowSteps.problems(WorkflowSteps.clean(workflow.graph), workspace)).toEqual({});

    const run = await start(workflow, 'monitor.down', 'Shop went down', { monitor_id: monitor.id, monitor: 'Shop', machine_id: machine.id, machine: 'web-1', service_key: 'docker:aaa', service: 'shop' });

    expect(run.state).toBe('succeeded');
    matchArray(run.steps.n, { state: 'succeeded', port: 'out', status: 200, response: { message: 'Workflow was started' } });
    expect(String(run.steps.n.message).startsWith('Deploy alerts answered 200 in ')).toBe(true);
    expect(n8n.called()).toEqual(['GET workflows/' + id]);
    expect(n8n.deliveries).toHaveLength(1);
    const sent = n8n.deliveries[0];
    const body = sent.body as Row;
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('deploy-hook');
    matchArray(body, {
        event: 'monitor.down',
        summary: 'Shop went down',
        workspace: { name: workspace.name, slug: workspace.slug, url: workspace.url() },
        workflow: { id: workflow.id, name: 'Tell n8n', run: run.id, run_url: workspace.url(`/workflows/${workflow.id}?run=${run.id}`), step: 'n' },
        service: { key: 'docker:aaa', name: 'shop', status: 'exited', kind: 'app', managed: true },
        input: { reason: 'Shop went down' },
    });
    expect(body.machine).toMatchObject({ id: machine.id, name: 'web-1', online: true, cpu_percent: 41 });
    expect(body.monitor).toMatchObject({ id: monitor.id, name: 'Shop', status: 'down', last_error: 'Timed out', target: 'https://shop.example.com' });
    expect(body).not.toHaveProperty('callback_url');
    expect(JSON.stringify(body)).not.toContain(FakeN8n.KEY);
    Http.assertSent((r) => r.url().includes('/webhook/') && !r.hasHeader('X-N8N-API-KEY'));
});

test('a step that waits for the answer exposes it to later steps, and a check can branch on it', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Decide', { httpMethod: 'POST', path: 'decide', responseMode: 'lastNode' });
    n8n.answer('decide', 200, { restart: 'yes', note: 'disk is fine' });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id, wait: 'answer' }, [
        ['b', 'branch', { condition: 'n8n_field', field: 'restart', value: 'yes' }],
        ['a', 'alert', { subject: 'n8n says {{n8n.note}}', to: 'team' }, 'b', 'true'],
    ]);

    const run = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace));

    expect(run.state).toBe('succeeded');
    matchArray(run.steps.n, { state: 'succeeded', phase: null, response: { restart: 'yes', note: 'disk is fine' } });
    expect(run.steps.b).toMatchObject({ state: 'succeeded', port: 'true' });
    expect(run.steps.a.message).toBe('Sent “n8n says disk is fine” to the team');
    expect(run.logs.map((l) => l.message).join('\n')).toContain('Started Decide in n8n, waiting for its answer');

    const viewer = await n8nMember(workspace, 'viewer');
    (await actingAs(viewer).get(workspace.url(`/workflows/${workflow.id}?run=${run.id}`)))
        .assertOk()
        .assertInertia((p) => p.missing('run.steps.n.response').where('run.steps.n.state', 'succeeded'));
});

test('a step that waits for a callback hands n8n a one-off URL and finishes when n8n posts to it', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Long job');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id, wait: 'callback', minutes: 15 }, [['a', 'alert', { subject: 'Done: {{n8n.result}}' }]]);

    const run = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace));

    expect(run.state).toBe('running');
    expect(run.steps.n).toMatchObject({ state: 'running', phase: 'callback', timeout: 15 });
    const callback = String((n8n.deliveries[0].body as Row).callback_url);
    expect(callback.startsWith(`https://panel.example.com/api/n8n/callback/${run.id}/n/`)).toBe(true);
    const base = callback.slice(callback.lastIndexOf('/') + 1);
    expect(JSON.stringify(run.steps)).not.toContain(base);

    (await postJson(callback.slice(0, callback.lastIndexOf('/')) + '/' + '0'.repeat(64), { result: 'nope' })).assertNotFound();
    (await postJson(callback, { result: 'shipped' })).assertOk().assertJson({ ok: true });
    (await postJson(callback, { result: 'again' })).assertStatus(409);

    await run.refresh();
    expect(run.state).toBe('succeeded');
    matchArray(run.steps.n, { state: 'succeeded', message: 'n8n called back', response: { result: 'shipped' } });
    expect(run.steps.a.message).toBe('Sent “Done: shipped” to the team');
});

test('a callback with an error fails the step, and one that never comes runs out of time', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Long job');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id, wait: 'callback', minutes: 5 });

    const first = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace));
    (await postJson(String((n8n.deliveries[0].body as Row).callback_url), { error: 'The backup didn’t finish' })).assertOk();
    await first.refresh();
    expect(first.state).toBe('failed');
    expect(first.steps.n).toMatchObject({ state: 'failed', message: 'n8n called back with an error: The backup didn’t finish' });

    const second = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace), false);
    travel(6).minutes();
    await engine().tick();
    await second.refresh();
    expect(second.state).toBe('failed');
    expect(second.steps.n.message).toBe('Long job didn’t call back within 5 minutes.');
});

test('an n8n workflow that’s off fails the step with what to do, and can be turned on from ServerOS', async () => {
    const n8n = FakeN8n.install();
    n8n.legacyActivate = false;
    const id = n8n.workflow('Deploy alerts', undefined, false);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id });

    const run = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace));
    expect(run.state).toBe('failed');
    expect(run.steps.n.message).toBe('Deploy alerts is off in n8n, so its webhook doesn’t answer. Turn it on from the step, or in n8n.');
    expect(n8n.deliveries).toEqual([]);

    (await actingAs(await n8nMember(workspace, 'viewer')).postJson(workspace.url(`/integrations/${account.id}/n8n/workflows/${id}/activate`))).assertForbidden();
    (await actingAs(await owner(workspace)).postJson(workspace.url(`/integrations/${account.id}/n8n/workflows/${id}/activate`))).assertOk().assertJson({ active: true });

    expect(n8n.workflows[id].active).toBe(true);
    expect(n8n.called('POST')).toEqual([`POST workflows/${id}/activate`, `POST workflows/${id}/publish`]);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.n8n_activate').sole())).toBe((await owner(workspace)).name + ' turned on Deploy alerts in n8n');

    const again = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace), false);
    expect(again.state).toBe('succeeded');
});

test('n8n answering with an error, or not at all, fails the step with words', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Deploy alerts');
    n8n.answer('deploy-hook', 500, { message: 'Error in workflow' });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id });

    const run = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace));
    expect(run.steps.n.message).toBe('Deploy alerts answered 500: Error in workflow');

    n8n.failNext('GET', `workflows/${id}`, 404, { message: 'Not Found' });
    const gone = await start(workflow, 'manual', 'Run by hand', {}, await owner(workspace), false);
    expect(gone.steps.n.message).toBe('That n8n workflow is gone. Choose another in the step.');
});

test('the step’s problems say what’s missing before it can be turned on', async () => {
    FakeN8n.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const problems = async (rules: Row): Promise<string | null> => (await WorkflowSteps.problems(WorkflowSteps.clean((await n8nFlow(workspace, rules)).graph), workspace)).n ?? null;

    expect(await problems({ integration: 1, workflow: 'x' })).toBe('Connect n8n first, from Integrations.');
    const account = await n8nAccount(workspace);
    expect(await problems({ integration: 999, workflow: 'x' })).toBe('Choose the n8n account.');
    expect(await problems({ integration: account.id })).toBe('Choose the n8n workflow to start.');
    expect(await problems({ integration: account.id, workflow: 'x', body: '[1, 2' })).toBe('Extra input is a JSON object, like {"reason": "{{trigger}}"}.');
    expect(await problems({ integration: account.id, workflow: 'x', body: '{"count": {{data.count}}}' })).toBeNull();
});

test('the starter workflow gets its own read-only key, kept in n8n as a credential, and disconnecting revokes it', async () => {
    const n8n = FakeN8n.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);

    (await actingAs(await n8nMember(workspace, 'viewer')).post(workspace.url(`/integrations/${account.id}/n8n/starter`))).assertForbidden();
    (
        await actingAs(await owner(workspace))
            .from(workspace.url(`/integrations/${account.id}`))
            .post(workspace.url(`/integrations/${account.id}/n8n/starter`))
    )
        .assertSessionHasNoErrors()
        .assertRedirect();

    const key = await McpToken.query().where('audience', McpToken.API).sole();
    const credential = Object.values(n8n.credentials)[0] as Row & { data: Row };
    expect(key.scopes).toEqual(['workspace:read']);
    expect(key.name).toBe('n8n starter workflow');
    expect(credential.type).toBe('httpHeaderAuth');
    expect(credential.data.name).toBe('Authorization');
    expect(String(credential.data.value).startsWith('Bearer sos_')).toBe(true);
    expect(McpToken.hash(String(credential.data.value).slice(7))).toBe(key.token_hash);

    const made = n8n.bodyOf('POST', 'workflows') as Row & { nodes: Row[]; connections: Row & { Start: { main: Row[][] } } };
    expect(made.name).toBe('ServerOS: list machines');
    expect(made).not.toHaveProperty('active');
    expect(made.nodes.map((n) => n.type)).toEqual(['n8n-nodes-base.manualTrigger', 'n8n-nodes-base.httpRequest', 'n8n-nodes-base.stickyNote']);
    expect((made.nodes[1].parameters as Row).url).toBe('https://panel.example.com/api/v1/machines');
    expect(made.nodes[1].credentials).toEqual({ httpHeaderAuth: { id: credential.id, name: 'ServerOS API (' + workspace.name + ')' } });
    expect(made.connections.Start.main[0][0].node).toBe('List ServerOS machines');
    expect(made.settings).toEqual({ executionOrder: 'v1' });

    const secret = String(credential.data.value).slice(7);
    await account.refresh();
    expect(account.setting('starter')).toMatchObject({ name: 'ServerOS: list machines', credential: credential.id, key: key.id });
    expect(JSON.stringify(account.settings)).not.toContain(secret);
    expect((await Activity.query().where('action', 'integration.n8n_starter').sole()).subject).toBe('ServerOS: list machines');

    (await getJson('/api/v1/machines', { Authorization: 'Bearer ' + secret })).assertOk();

    const url = workspace.url('/integrations/' + account.id);
    const page = await actingAs(await owner(workspace)).get(url);
    expect((page.inertiaProps('dependents') as string[])[0]).toBe('The API key ServerOS made for the starter workflow is revoked, so n8n can’t call ServerOS with it.');
    const deferred = await deferredOnly(await owner(workspace), url, page);
    expect((deferred.account as Row).starter).toMatchObject({
        name: 'ServerOS: list machines',
        href: 'https://acme.app.n8n.cloud/workflow/' + (account.setting('starter') as Row).workflow,
        credential: true,
    });
    expect(JSON.stringify(deferred)).not.toContain(secret);

    (await actingAs(await owner(workspace)).delete(workspace.url('/integrations/' + account.id), { confirm: account.label })).assertRedirect();
    await key.refresh();
    expect(key.revoked_at).not.toBeNull();
});

test('an n8n key that can’t make credentials still gets the starter workflow, without a ServerOS key', async () => {
    const n8n = FakeN8n.install();
    n8n.canMakeCredentials = false;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);

    (await actingAs(await owner(workspace)).post(workspace.url(`/integrations/${account.id}/n8n/starter`))).assertSessionHasNoErrors();

    expect(await McpToken.query().scope('active').count()).toBe(0);
    expect((n8n.bodyOf('POST', 'workflows') as { nodes: Row[] }).nodes[1]).not.toHaveProperty('credentials');
    await account.refresh();
    expect(account.setting('starter')).toMatchObject({ credential: null, key: 0 });

    n8n.failNext('POST', 'workflows', 400, { message: 'request/body/nodes/0 must NOT have additional properties' });
    n8n.canMakeCredentials = true;
    (await actingAs(await owner(workspace)).post(workspace.url(`/integrations/${account.id}/n8n/starter`))).assertSessionHasErrors({
        starter: 'Request/body/nodes/0 must NOT have additional properties.',
    });
    expect(await McpToken.query().scope('active').count()).toBe(0);
    expect(n8n.credentials).toEqual({});
});

test('the account page says what the account is used for', async () => {
    const n8n = FakeN8n.install();
    const id = n8n.workflow('Deploy alerts');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await n8nAccount(workspace);
    const workflow = await n8nFlow(workspace, { integration: account.id, workflow: id });

    const url = workspace.url('/integrations/' + account.id);
    const page = (await actingAs(await owner(workspace)).get(url)).assertOk();
    page.assertInertia((p) => p.where('usage.0', 'Tell n8n starts an n8n workflow here.').where('dependents.0', 'Tell n8n can’t start its n8n step any more.'));
    const deferred = await deferredOnly(await owner(workspace), url, page);
    expect(((deferred.account as { workflows: Row[] }).workflows[0] as Row).usedBy).toEqual([{ id: workflow.id, name: 'Tell n8n', enabled: true, href: '/workflows/' + workflow.id }]);

    (await actingAs(await owner(workspace)).get(workspace.url('/workflows/' + workflow.id)))
        .assertOk()
        .assertInertia((p) => p.where('options.n8n', [{ id: account.id, label: 'acme.app.n8n.cloud', failing: false }]));
});

test('the run’s callback route only takes the step it was made for', async () => {
    FakeN8n.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const run = await WorkflowRun.query().create({
        workflow_id: (await n8nFlow(workspace, { integration: (await n8nAccount(workspace)).id, workflow: 'x' })).id,
        state: 'running',
        trigger: { kind: 'manual', summary: 'x' },
        graph: { nodes: [], edges: [] },
        steps: { n: { state: 'running', phase: 'callback', startedAt: 100 } },
        frontier: [],
        logs: [],
        started_at: now(),
    });

    expect(N8nStep.callbackToken(run, 'n', 100)).not.toBe(N8nStep.callbackToken(run, 'n', 101));
    expect(N8nStep.callbackToken(run, 'n', 100)).not.toBe(N8nStep.callbackToken(run, 'm', 100));
    (await postJson(`/api/n8n/callback/${run.id}/n/` + N8nStep.callbackToken(run, 'n', 101), {})).assertNotFound();
});
