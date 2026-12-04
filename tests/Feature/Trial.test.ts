/** tests/Feature/TrialTest.php */
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, post } from '@tests/harness';

test('only someone’s first workspace gets the Pro trial', async () => {
    const user = await UserFactory.new().create();

    const first = await createWorkspace().create(user, null, 'First');
    expect(first.onTrial()).toBe(true);
    expect(first.effectivePlan()).toBe(Workspace.TRIAL_PLAN);
    expect((await user.fresh())!.trial_used_at).not.toBeNull();

    (await actingAs(user).post('/workspaces', { name: 'Second' })).assertRedirect();
    const second = (await Workspace.query().where('name', 'Second').sole()) as Workspace;
    expect(second.trial_ends_at).toBeNull();
    expect(second.onTrial()).toBe(false);
    expect(second.effectivePlan()).toBeNull();
});

test('deleting the trial workspace doesn’t give another trial', async () => {
    const user = await UserFactory.new().create();
    await (await createWorkspace().create(user, null, 'First')).delete();

    const again = await createWorkspace().create((await user.fresh())!);
    expect(again.onTrial()).toBe(false);
});

test('the dialog says whether a new workspace gets the trial', async () => {
    const user = await UserFactory.new().create();
    (await actingAs(user).getJson('/workspaces/movable-machines')).assertJsonPath('trial', true).assertJsonPath('limit', Plan.machineLimit(Workspace.TRIAL_PLAN));

    await createWorkspace().create(user, null, 'First');
    (await actingAs((await user.fresh())!).getJson('/workspaces/movable-machines')).assertJsonPath('trial', false).assertJsonPath('limit', null);
});

test('machines moved into a later workspace land without a plan, so there’s no fresh trial to gain', async () => {
    const user = await UserFactory.new().create();
    const from = await createWorkspace().create(user, null, 'First');
    await from.forceFill({ trial_ends_at: now().subDays(1) }).save();
    const machines = await MachineFactory.new()
        .for(from)
        .count(Plan.machineLimit(Workspace.TRIAL_PLAN) + 1)
        .createQuietly();

    (await actingAs((await user.fresh())!).post('/workspaces', { name: 'Fresh start', machines: machines.map((m) => m.id) })).assertRedirect();

    const to = (await Workspace.query().where('name', 'Fresh start').sole()) as Workspace;
    expect(await to.machines().count()).toBe(machines.length);
    expect(to.effectivePlan()).toBeNull();
    expect(await to.canAddMachine()).toBe(false);
});

test('existing owners count as having had their trial', async () => {
    const owner = (await (await WorkspaceFactory.new().create()).related<User>('owner'))!;
    await owner.forceFill({ trial_used_at: null }).save();

    await db()
        .updateTable('users')
        .where('trial_used_at', 'is', null)
        .set({ trial_used_at: sql`(select min(workspaces.created_at) from workspaces where workspaces.owner_id = users.id)` } as never)
        .execute();

    expect((await owner.fresh())!.trial_used_at).not.toBeNull();
    expect((await (await UserFactory.new().create()).fresh())!.trial_used_at).toBeNull();
});

test('workspaces can’t be created in a flood', async () => {
    const user = await UserFactory.new().create();
    actingAs(user);

    for (let i = 1; i <= 10; i++) {
        (await post('/workspaces', { name: `Workspace ${i}` })).assertRedirect();
    }
    (await post('/workspaces', { name: 'One too many' })).assertTooManyRequests();
});
