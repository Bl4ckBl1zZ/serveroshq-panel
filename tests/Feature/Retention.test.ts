/** tests/Feature/RetentionTest.php */
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { SetupGuide } from '@/server/support/SetupGuide';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('opening a workspace page counts one day of use, not one per page', async () => {
    const user = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new().for(user, 'owner').create();

    (await actingAs(user).get(`${workspace.url()}/`)).assertOk();
    (await actingAs(user).get(`${workspace.url()}/machines`)).assertOk();

    const row = await db().selectFrom('workspace_visits').select((eb) => eb.fn.countAll<number>().as('n')).where('workspace_id', '=', workspace.id).executeTakeFirst();
    expect(Number(row?.n)).toBe(1);
});

test('the setup guide only ticks off services once one is adopted or deployed', async () => {
    const user = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new().for(user, 'owner').create();
    const machine = await MachineFactory.new().for(workspace).create({ inventory: { services: [{ name: 'nginx', details: {} }] } });
    const step = async () => (((await SetupGuide.for(workspace, user))!.groups[0].steps as { key: string; done: boolean }[]).find((s) => s.key === 'service')!.done);

    expect(await step()).toBe(false);

    await machine.forceFill({ inventory: { services: [{ name: 'nginx', details: { managed: 'true' } }] } }).save();
    expect(await step()).toBe(true);
});
