/** tests/Feature/PricesTest.php */
import { expect, test } from 'vitest';
import { BillingInterval } from '@/server/enums/BillingInterval';
import { Plan } from '@/server/enums/Plan';
import { app } from '@/server/laravel/container';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { NoPrices, type Prices } from '@/server/support/Extensions/Prices';
import { McpUsage } from '@/server/support/Mcp/McpUsage';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia } from '@tests/harness';

function pricesWelcomeUrl(workspace: Workspace): string {
    return `${workspace.url()}/welcome`;
}

test('without prices the panel shows plans and usage with no price', async () => {
    app.instance<Prices>('prices', new NoPrices());
    setExtensions(new Extensions());
    const workspace = await WorkspaceFactory.new().welcoming().create();

    expect(await Plan.toPageProps(Plan.Pro)).toMatchObject({ monthlyPrice: null, annualPrice: null });
    expect((await McpUsage.summary(workspace)).packPrice).toBeNull();

    (await actingAs((await workspace.owner()) as User).get(pricesWelcomeUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.component('welcome/Welcome').where('plans.1.key', 'pro').where('plans.1.monthly', null).where('plans.1.annual', null).missing('pricing'),
    );
});

test('prices come from whatever is bound to Prices', async () => {
    app.instance<Prices>('prices', {
        plan: (_plan, interval) => (interval === BillingInterval.Annual ? 12300 : 1230),
        mcpPack: () => 450,
    });
    const workspace = await WorkspaceFactory.new().welcoming().create();

    expect(await Plan.toPageProps(Plan.Pro)).toMatchObject({ monthlyPrice: 1230, annualPrice: 12300 });
    expect((await McpUsage.summary(workspace)).packPrice).toBe(450);

    (await actingAs((await workspace.owner()) as User).get(pricesWelcomeUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.where('plans.1.monthly', 1230).where('plans.1.annual', 12300),
    );
});
