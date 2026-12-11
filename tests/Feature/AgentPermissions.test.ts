/** tests/Feature/AgentPermissionsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, withoutDefer } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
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
