/** tests/Feature/DashboardRailTest.php */
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('on the new dashboard, every page shows the workspace’s machines in the side bar by state', async () => {
    const user = await UserFactory.new().create({ dashboard_design: 'new' });
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'owner' });

    await MachineFactory.new().for(workspace).create({ name: 'a-online', uid: 'one', last_seen_at: now() });
    await MachineFactory.new().for(workspace).create({ name: 'b-offline', uid: 'two', last_seen_at: now().subHour() });
    await MachineFactory.new().for(workspace).create({ name: 'c-restart', uid: 'three', last_seen_at: now(), reboot_required: true });
    await MachineFactory.new().for(workspace).create({ name: 'd-waiting', uid: null });
    await MachineFactory.new().create({ name: 'someone-else' });

    const page = (await actingAs(user).get(`${workspace.url()}/settings/appearance`)).assertOk();
    const rail = page.inertiaProps('rail') as { more: number; machines: { name: string; state: string }[] };

    expect(rail.more).toBe(0);
    expect(rail.machines.map((machine) => [machine.name, machine.state])).toEqual([
        ['a-online', 'online'],
        ['b-offline', 'offline'],
        ['c-restart', 'restart'],
        ['d-waiting', 'waiting'],
    ]);
});

test('the side bar draws 40 machines and counts the rest', async () => {
    const user = await UserFactory.new().create({ dashboard_design: 'new' });
    const workspace = await WorkspaceFactory.new().create({ machine_limit_override: -1 });
    await workspace.members().attach(user, { role: 'owner' });
    for (let i = 0; i < 42; i++) await MachineFactory.new().for(workspace).create({ name: `m-${String(i).padStart(2, '0')}` });

    const rail = (await actingAs(user).get(`${workspace.url()}/settings/appearance`)).inertiaProps('rail') as { more: number; machines: unknown[] };

    expect(rail.machines).toHaveLength(40);
    expect(rail.more).toBe(2);
});

test('the classic dashboard doesn’t load the side bar', async () => {
    const user = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'owner' });
    await MachineFactory.new().for(workspace).create();

    (await actingAs(user).get(`${workspace.url()}/settings/appearance`)).assertOk().assertInertia((page) => page.where('rail', null));
});
