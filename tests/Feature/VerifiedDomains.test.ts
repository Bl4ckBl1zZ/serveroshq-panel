/** tests/Feature/VerifiedDomainsTest.php */
import { beforeEach, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, labelled, pestTest, type TestResponse } from '@tests/harness';

beforeEach(() => {
    config({ 'serveros.coming_soon': false, 'services.google.client_id': null, 'services.google.client_secret': null });
});

function vdHost(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

async function vdSecurity(workspace: Workspace, user: User | null = null): Promise<TestResponse> {
    return actingAs(user ?? (await workspace.related<User>('owner'))!)
        .withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) })
        .get(vdHost(workspace, '/settings/security'));
}

pestTest(
    'verified domains show on Pro and Scale without Google sign-in set up',
    labelled<[Plan]>({
        "(App\\Enums\\Plan Enum (Pro, 'pro'))": [Plan.Pro],
        "(App\\Enums\\Plan Enum (Business, 'business'))": [Plan.Business],
    }),
    async (plan: Plan) => {
        const workspace = await WorkspaceFactory.new().onPlan(plan).create();
        await workspace.emailDomains().create({ domain: 'acme.com' });

        (await vdSecurity(workspace)).assertOk().assertInertia((page) =>
            page
                .component('workspace/settings/Security')
                .where('googleSignIn', null)
                .where('emailDomains.available', true)
                .has('emailDomains.domains', 1)
                .where('emailDomains.domains.0.domain', 'acme.com')
                .where('emailDomains.domains.0.verified', false)
                .where('emailDomains.domains.0.record.name', '_serveros-verify.acme.com'),
        );
    },
);

test('verified domains aren’t shown without a plan or to people who can’t manage settings', async () => {
    config({ 'serveros.hard_paywall': false });
    const essential = await WorkspaceFactory.new().trialExpired().create();
    (await vdSecurity(essential)).assertInertia((page) => page.where('emailDomains', null));

    const business = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const member = await UserFactory.new().create();
    await business.members().attach(member.id, { role: 'member' });
    (await vdSecurity(business, member)).assertInertia((page) => page.where('emailDomains', null));
});

test('with Google sign-in set up, its section has only the verified domains', async () => {
    config({ 'services.google.client_id': 'id', 'services.google.client_secret': 'secret' });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await ((await workspace.emailDomains().create({ domain: 'acme.com' })) as WorkspaceEmailDomain).forceFill({ verified_at: now() }).save();
    await workspace.emailDomains().create({ domain: 'acme-labs.com' });

    (await vdSecurity(workspace)).assertInertia((page) =>
        page.has('emailDomains.domains', 2).where('googleSignIn.verifiedDomains', ['acme.com']).missing('googleSignIn.domains'),
    );
});
