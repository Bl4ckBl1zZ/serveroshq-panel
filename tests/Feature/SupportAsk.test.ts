/** tests/Feature/SupportAskTest.php */
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { PlanEntitlements } from '@/server/models/seams';
import { SupportAsk } from '@/server/support/Licensing/SupportAsk';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

beforeEach(() => {
    config({ 'serveros.coming_soon': false, 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
});

async function supportWorkspace(daysOld = 10): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().create({ onboarded_at: now() });
    await workspace.forceFill({ created_at: now().subDays(daysOld) }).save();
    await MachineFactory.new().for(workspace).create();

    return workspace;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a self-hosted workspace’s admins are asked to donate or get a license after a week', async () => {
    const workspace = await supportWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${workspace.url()}/`)).assertInertia((page) =>
        page.where('supportAsk', {
            donateUrl: 'https://serveros.com/donate',
            licenseUrl: 'https://serveros.com/pricing',
        }),
    );

    expect(await SupportAsk.for(workspace, owner, 0)).toBeNull();
    expect(await SupportAsk.for(await supportWorkspace(3), owner, 1)).toBeNull();
});

test('nobody is asked on serveros.com, in a licensed workspace, or without a say in it', async () => {
    const workspace = await supportWorkspace();
    const owner = await ownerOf(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'viewer' });
    expect(await SupportAsk.for(workspace, member, 1)).toBeNull();

    config({ 'serveros.support_ask.enabled': false });
    expect(await SupportAsk.for(workspace, owner, 1)).toBeNull();
    config({ 'serveros.support_ask.enabled': true });

    config({ 'serveros.edition': 'saas' });
    app.forgetInstance('entitlements');
    expect(await SupportAsk.for(workspace, owner, 1)).toBeNull();

    config({ 'serveros.edition': 'self-hosted' });
    // $this->mock(Entitlements::class, fn ($mock) => $mock->shouldReceive('has')->andReturn(true)).
    app.instance('entitlements', Object.assign(Object.create(PlanEntitlements.prototype) as PlanEntitlements, { has: () => true }));
    expect(await SupportAsk.for(workspace, owner, 1)).toBeNull();
});
