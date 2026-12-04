/** tests/Feature/WorkflowEditorTest.php */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function editorWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            inventory: {
                services: [{ key: 'docker:aaa', name: 'serveros-shop-0123456789ab', details: { managed: 'true', image: 'ghcr.io/acme/shop:1' } }],
            },
        })
        .save();

    return [workspace, machine];
}

test('the editor gets the latest run to draw on the canvas, and names services and monitors like the rest of the panel', async () => {
    const [workspace, machine] = await editorWorkspace();
    const monitor = await workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/health',
        interval_seconds: 60,
        timeout_seconds: 10,
        status: 'up',
        alerts: true,
    });
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 'trigger', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'monitor.down', monitor_id: monitor.id } },
            { id: 'restart', kind: 'restart', x: 300, y: 0, title: '', description: '', rules: { machine_id: machine.id, service: 'docker:aaa' } },
        ],
        edges: [{ id: 'e1', source: 'trigger', port: 'out', target: 'restart' }],
    });
    const workflow = (await workspace.workflows().create({
        name: 'Restart shop',
        graph,
        enabled: false,
        run_as: workspace.owner_id,
        trigger: 'monitor.down',
    })) as Workflow;
    for (const state of ['failed', 'succeeded']) {
        await workflow.runs().create({
            state,
            trigger: { kind: 'monitor.down', summary: 'Shop went down', data: [] },
            graph,
            steps: { trigger: { state: 'succeeded', message: '1 alert', port: 'out', edges: ['e1'] } },
            frontier: [],
            logs: [],
            started_at: now().subMinutes(3),
            finished_at: now().subMinutes(2),
        });
    }

    (await actingAs(await ownerOf(workspace)).get(workspace.url(`/workflows/${workflow.id}`))).assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/WorkflowEditor')
            .where('run', null)
            .where('lastRun.state', 'succeeded')
            .where('lastRun.steps.trigger.edges', ['e1'])
            .has('lastRun.graph.nodes', 2)
            .where('options.monitors.0.target', 'shop.example.com')
            .where('options.machines.0.services.0.label', 'shop')
            .where('options.machines.0.services.0.image', 'ghcr.io/acme/shop:1'),
    );
});

test('a workflow that never ran has no last run', async () => {
    const [workspace] = await editorWorkspace();
    const workflow = (await workspace.workflows().create({
        name: 'Nothing yet',
        graph: { nodes: [{ id: 'trigger', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'manual' } }], edges: [] },
        enabled: false,
        run_as: workspace.owner_id,
        trigger: 'manual',
    })) as Workflow;

    (await actingAs(await ownerOf(workspace)).get(workspace.url(`/workflows/${workflow.id}`))).assertInertia((page: AssertableInertia) => page.where('lastRun', null));
});
