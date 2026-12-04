/** tests/Feature/Mcp/AgentToolsTest.php */
import crypto, { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { AgentQueued } from '@/server/models/AgentQueued';
import { AgentTask } from '@/server/models/AgentTask';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({
        'serveros.agents': true,
        'mcp.groups': ['App\\Mcp\\Tools\\AgentTools'],
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': {
            id: '12345',
            slug: 'serveros',
            client_id: 'Iv1.abc',
            client_secret: 'shh',
            private_key: Buffer.from(pem).toString('base64'),
        },
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/shop/pulls/12': Http.response({
            state: 'open',
            merged: false,
            head: { sha: 'c'.repeat(40), ref: 'feature/coupons', repo: { full_name: 'acme/shop' } },
        }),
        'api.github.com/repos/acme/shop/pulls/13': Http.response({
            state: 'open',
            merged: false,
            head: { sha: 'd'.repeat(40), ref: 'patch-1', repo: { full_name: 'someone/shop' } },
        }),
        'api.github.com/repos/acme/shop/pulls/14': Http.response({
            state: 'closed',
            merged: false,
            head: { sha: 'e'.repeat(40), ref: 'old', repo: { full_name: 'acme/shop' } },
        }),
        '*': Http.response('ok'),
    });
    Notification.fake();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const canonical = (values: unknown[]) => [...values].map(String).sort();
const toolNames = async (workspace: Workspace, key: string) =>
    ((await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as Row[]).map((t) => t.name as string);

async function agentToolsSetup(memoryGb = 8): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const machine = await agentToolsMachine(workspace, 'web-1', memoryGb);

    return [workspace, machine, await mcpKey(workspace)];
}

async function agentToolsMachine(workspace: Workspace, name: string, memoryGb = 8, agentContainer = true): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            facts: { memory_bytes: memoryGb * 1024 ** 3 },
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    agentContainer
                        ? { key: `docker:${name}-agent`, name: 'coding-agent-1', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } }
                        : null,
                    { key: `docker:${name}-shop`, name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', manager: 'systemd', status: 'running', ports: [80], details: [] },
                ].filter((s) => s !== null),
            },
        })
        .save();

    return machine;
}

const AGENT_TOOLS_READ = ['list_agent_machines', 'list_agent_tasks', 'get_agent_task'];

test('agent tools are listed only while Agents is on, and by what the connection allows', async () => {
    const [workspace, , key] = await agentToolsSetup();

    const all = new Map(((await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as Row[]).map((t) => [t.name as string, t]));
    expect(canonical([...all.keys()])).toStrictEqual(canonical([...AGENT_TOOLS_READ, 'start_agents', 'add_agents', 'stop_agent_task', 'merge_agent_pull_request']));
    expect(all.get('stop_agent_task')!.annotations.destructiveHint).toBe(true);
    expect(all.get('start_agents')!.inputSchema.properties.agents.maximum).toBe(20);

    const write = await toolNames(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]));
    expect(canonical(write)).toStrictEqual(canonical([...AGENT_TOOLS_READ, 'stop_agent_task', 'merge_agent_pull_request']));

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const viewed = await toolNames(workspace, await mcpKey(workspace, viewer));
    expect(canonical(viewed)).toStrictEqual(canonical(AGENT_TOOLS_READ));

    config({ 'serveros.agents': false });
    expect((await mcpRequest(workspace, key, 'tools/list')).json('result.tools')).toStrictEqual([]);
});

test('list_agent_machines shows where agents can run and how many fit', async () => {
    const [workspace, machine, key] = await agentToolsSetup(8);

    const result = await mcpCall(workspace, key, 'list_agent_machines');
    const data = result.data as Row;

    expect(result.error).toBe(false);
    expect(data.machines[0]).toMatchObject({ id: machine.id, name: 'web-1', online: true, slots: 4, running: 0, free: 4 });
    expect(data.machines[0].containers[0]).toStrictEqual({ key: 'docker:web-1-agent', name: 'coding-agent-1', agent: true });
    expect(data.note).toBeNull();
});

test('start_agents runs 20 agents on a machine: as many as fit start, the rest wait in line', async () => {
    const [workspace, , key] = await agentToolsSetup(8);

    const result = await mcpCall(workspace, key, 'start_agents', {
        prompt: 'Make checkout faster.',
        agents: 20,
        machine: 'web-1',
        repo: 'acme/shop',
    });
    const data = result.data as Row;

    expect(result.error).toBe(false);
    expect(data.started).toHaveLength(4);
    expect(data.waiting).toBe(16);
    expect(data.task.container).toBe('docker:web-1-agent');
    expect(data.note).toContain('4 started on web-1; 16 wait in line');

    const task = (await AgentTask.query().sole()) as AgentTask;
    expect(task.only(['repo', 'branch', 'agents', 'pull_request', 'service'])).toStrictEqual({
        repo: 'acme/shop',
        branch: 'main',
        agents: 20,
        pull_request: true,
        service: 'docker:web-1-agent',
    });
    expect(await task.runs().count()).toBe(4);
    expect(await AgentQueued.query().count()).toBe(16);
    expect([...new Set(await DaemonJob.query().pluck('service'))]).toStrictEqual(['docker:web-1-agent']);
    expect(((await Activity.query().where('action', 'agent.task').sole()) as Activity).meta).toMatchObject({ via: 'mcp', agents: 20 });
});

test('start_agents works on an open pull request: agents start from its branch', async () => {
    const [workspace, , key] = await agentToolsSetup();

    const result = await mcpCall(workspace, key, 'start_agents', {
        prompt: 'Review this and fix what you find.',
        agents: 2,
        pull_request: 'https://github.com/acme/shop/pull/12',
    });

    expect(result.error).toBe(false);
    expect((result.data as Row).task).toMatchObject({ repo: 'acme/shop', branch: 'feature/coupons', pullRequest: 'https://github.com/acme/shop/pull/12' });
    const env = (((await DaemonJob.query().first()) as DaemonJob).command as Row).job.env as Row;
    expect(env.SERVEROS_AGENT_BRANCH).toBe('feature/coupons');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('https://github.com/acme/shop/pull/12');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('Review this and fix what you find.');

    expect((await mcpCall(workspace, key, 'start_agents', { prompt: 'x', pull_request: 'acme/shop#13' })).text).toContain('comes from a fork');
    expect((await mcpCall(workspace, key, 'start_agents', { prompt: 'x', pull_request: '14', repo: 'acme/shop' })).text).toContain('is closed');
    expect((await mcpCall(workspace, key, 'start_agents', { prompt: 'x', pull_request: '12' })).text).toContain('Give repo too');
    expect(await AgentTask.query().count()).toBe(1);
});

test('start_agents picks the online machine with an agent container and the most room', async () => {
    const [workspace, , key] = await agentToolsSetup(4);
    await agentToolsMachine(workspace, 'big', 32);
    await agentToolsMachine(workspace, 'bigger-no-agent', 64, false);
    await (await agentToolsMachine(workspace, 'offline', 64)).forceFill({ last_seen_at: now().subHour() }).save();

    const result = await mcpCall(workspace, key, 'start_agents', { prompt: 'Tidy the README.' });
    const data = result.data as Row;

    expect(result.error).toBe(false);
    expect(data.task.machine.name).toBe('big');
    expect(data.task.container).toBe('docker:big-agent');
    expect(data.task.repo).toBeNull();
});

test('start_agents needs two-factor authentication, a managed container and a connection that runs commands', async () => {
    const [workspace, , key] = await agentToolsSetup();

    expect((await mcpCall(workspace, key, 'start_agents', { prompt: 'x', machine: 'web-1', container: 'nginx' })).text).toContain('No managed container “nginx”');

    const readWrite = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);
    expect((await mcpCall(workspace, readWrite, 'start_agents', { prompt: 'x' })).error).toBe(true);

    await (await ownerOf(workspace)).forceFill({ two_factor_secret: null, two_factor_confirmed_at: null }).save();
    const result = await mcpCall(workspace, key, 'start_agents', { prompt: 'x' });
    expect(result.error).toBe(true);
    expect(result.text).toContain('two-factor');
    expect(await AgentTask.query().count()).toBe(0);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('get_agent_task, add_agents and stop_agent_task follow a task through', async () => {
    const [workspace, , key] = await agentToolsSetup(2);
    const id = ((await mcpCall(workspace, key, 'start_agents', { prompt: 'Fix the coupon total.', agents: 2, repo: 'acme/shop' })).data as Row).task.id as number;
    const task = (await AgentTask.query().findOrFail(id)) as AgentTask;
    const first = (await task.runs().sole()) as WorkflowRun;
    const steps = first.steps as Row;
    await first.forceFill({ steps: { ...steps, agent: { ...((steps.agent as Row | undefined) ?? {}), summary: 'Moved the discount into the cart.' } } }).save();

    const got = await mcpCall(workspace, key, 'get_agent_task', { task: id });
    const gotData = got.data as Row;
    expect(got.error).toBe(false);
    expect(gotData.task).toMatchObject({ id, status: 'running', repo: 'acme/shop' });
    expect(gotData.agents).toHaveLength(1);
    expect(gotData.agents[0].summary).toBe('Moved the discount into the cart.');
    expect(gotData.waiting).toHaveLength(1);

    expect((await mcpCall(workspace, key, 'add_agents', { task: id, after: first.id })).text).toContain('Say what to change');
    const more = await mcpCall(workspace, key, 'add_agents', { task: id, agents: 3, after: first.id, notes: 'Keep the receipt field.' });
    expect(more.error).toBe(false);
    expect((more.data as Row).waiting).toBe(3);
    expect(await AgentQueued.query().where('notes', 'Keep the receipt field.').count()).toBe(3);

    expect((await mcpCall(workspace, key, 'stop_agent_task', { task: id, confirm: 'nope' })).text).toContain('doesn’t match');
    const stopped = await mcpCall(workspace, key, 'stop_agent_task', { task: id, confirm: 'Fix the coupon total.' });
    expect(stopped.error).toBe(false);
    expect((stopped.data as Row).stopped).toBe(5);
    expect([...new Set(await task.runs().pluck('state'))]).toStrictEqual(['cancelled']);
    expect(await AgentQueued.query().count()).toBe(0);

    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    expect((await mcpCall(other, await mcpKey(other), 'get_agent_task', { task: id })).text).toContain(`No agent task #${id}`);
});

test('merge_agent_pull_request only merges with confirm set to the pull request', async () => {
    const [workspace, , key] = await agentToolsSetup();
    const id = ((await mcpCall(workspace, key, 'start_agents', { prompt: 'Fix it.', repo: 'acme/shop' })).data as Row).task.id as number;
    const run = (await ((await AgentTask.query().findOrFail(id)) as AgentTask).runs().sole()) as WorkflowRun;

    expect((await mcpCall(workspace, key, 'merge_agent_pull_request', { task: id, agent: run.id, confirm: 'x' })).text).toContain('has no pull request');

    await run
        .forceFill({ state: 'succeeded', steps: { ...(run.steps as Row), agent: { state: 'succeeded', pr: 'https://github.com/acme/shop/pull/7' } } })
        .save();
    const asked = await mcpCall(workspace, key, 'merge_agent_pull_request', { task: id, agent: run.id, confirm: '' });
    expect(asked.error).toBe(true);
    expect(asked.text).toContain('https://github.com/acme/shop/pull/7');
    expect(AgentSpec.pullRequestBranch(run, 'agent')).not.toBe('');
    Http.assertNotSent((r: ClientRequest) => r.url().endsWith('/merge'));
});
