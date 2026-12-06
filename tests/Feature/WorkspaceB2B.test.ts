/** tests/Feature/WorkspaceB2BTest.php */
import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, route } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';

function onHost(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('a Scale workspace can make a role and give it to someone', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'viewer' });

    (await actingAs(await owner(workspace)).post(onHost(workspace, '/settings/roles'), { name: 'Billing manager', permissions: ['manage-billing'] })).assertRedirect();

    const role = await WorkspaceCustomRole.query().sole();

    (await actingAs(await owner(workspace)).patch(onHost(workspace, `/settings/members/${sam.id}`), { role: `custom:${role.id}` })).assertRedirect();

    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageBilling)).toBe(true);
    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageMachines)).toBe(false);
});

test('custom roles need a plan, and fall back to the base role without one', async () => {
    config({ 'serveros.hard_paywall': false });
    const workspace = await WorkspaceFactory.new().trialExpired().create();

    (await actingAs(await owner(workspace)).post(onHost(workspace, '/settings/roles'), { name: 'Ops', permissions: ['manage-machines'] })).assertForbidden();

    const role = await workspace.customRoles().create({ name: 'Ops', permissions: ['manage-machines'] });
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'viewer', custom_role_id: role.id });

    expect(await workspace.allows(sam, WorkspacePermission.ManageMachines)).toBe(false);
});

test('a role from another workspace cannot be given out', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const other = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const role = await other.customRoles().create({ name: 'Ops', permissions: ['manage-machines'] });
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'viewer' });

    (await actingAs(await owner(workspace)).patch(onHost(workspace, `/settings/members/${sam.id}`), { role: `custom:${role.id}` })).assertSessionHasErrors('role');
});

test('requiring two-factor sends members without it to the security tab', async () => {
    const boss = await UserFactory.new().withTwoFactor().create();
    const workspace = await WorkspaceFactory.new().for(boss, 'owner').create();
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'admin' });

    (await actingAs(boss).put(onHost(workspace, '/settings/two-factor'), { require: true })).assertRedirect();
    expect((await workspace.fresh())!.require_two_factor).toBe(true);

    (await actingAs(sam).get(onHost(workspace, '/machines'))).assertRedirect(route('workspace.settings.security', { workspace: workspace.slug }));
    (await actingAs(boss).get(onHost(workspace, '/machines'))).assertOk();
});

test('you cannot require two-factor without having it yourself', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).put(onHost(workspace, '/settings/two-factor'), { require: true })).assertSessionHasErrors('require');

    expect((await workspace.fresh())!.require_two_factor).toBe(false);
});

test('admins can export the activity log as CSV, viewers cannot', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const sam = await owner(workspace);
    await Activity.record(workspace, 'member.invite', 'new@example.com', null, sam, { role: 'admin' });
    await sam.forceFill({ name: '=SUM(1)' }).save();
    await Activity.record(workspace, 'console.command', 'umami', null, sam, { command: '+cmd|calc' });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    const response = (await actingAs(sam).get(onHost(workspace, '/activity/export'))).assertOk();
    // $response->streamedContent(): the harness reads the whole stream into the body.
    const content = response.getContent();
    expect(content).toContain('"Time (UTC)",Who,Email,"By ServerOS Support",Source,"MCP client",Action,"What happened",Machine,Details,"IP address","User agent","Request ID"');
    expect(content).toContain('member.invite');
    expect(content).toContain(",'=SUM(1),");
    expect(content).toContain(",'+cmd|calc,");
    expect(content).not.toContain(',=SUM(1),');
    expect(content).not.toContain(',+cmd|calc,');

    (await actingAs(viewer).get(onHost(workspace, '/activity/export'))).assertForbidden();
});
