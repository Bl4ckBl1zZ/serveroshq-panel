/** tests/Feature/WorkflowPlanLockTest.php */
import { test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('on Essential the workflows page is locked, with a real workflow to show behind it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    await MachineFactory.new().for(workspace).create({ name: 'web-1' });

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/workflows')).assertInertia((page: AssertableInertia) =>
        page.component('workspace/Workflows').where('planAllows', false).has('preview.graph.nodes', 7).has('preview.options.machines', 1).etc(),
    );
});

test('on Pro there is nothing to preview', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/workflows')).assertInertia((page: AssertableInertia) =>
        page.where('planAllows', true).where('preview', null).etc(),
    );
});
