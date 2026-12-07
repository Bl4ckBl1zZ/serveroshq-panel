/** tests/Feature/Scim/ScimVerifiedDomainTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceScimToken } from '@/server/scim/Models/WorkspaceScimToken';
import { Scim } from '@/server/scim/Scim';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, txtRecords } from '@tests/harness';

beforeEach(() => {
    config({ 'serveros.coming_soon': false, 'services.google.client_id': null, 'services.google.client_secret': null });
});

/** tests/SsoHelpers.php ssoHost(). */
function ssoHost(workspace: Workspace, path: string): string {
    return workspace.url(path);
}

test('without Google sign-in, a domain verified here lets SCIM add people', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = (await workspace.related<User>('owner'))!;
    const secret = (await WorkspaceScimToken.issue(workspace, owner, 'Okta'))[1];
    const post = (email: string) =>
        call(
            'POST',
            Scim.baseUrl(workspace) + '/Users',
            {},
            {},
            {},
            { CONTENT_TYPE: 'application/scim+json', HTTP_ACCEPT: 'application/scim+json', HTTP_AUTHORIZATION: `Bearer ${secret}` },
            JSON.stringify({
                schemas: [Scim.USER],
                userName: email,
                name: { givenName: 'Ada', familyName: 'Example' },
                emails: [{ primary: true, value: email, type: 'work' }],
                active: true,
            }),
        );

    expect((await post('ada@acme.com')).status).toBeGreaterThanOrEqual(400);

    (await actingAs(owner).post(ssoHost(workspace, '/settings/email-domains'), { domain: 'acme.com' })).assertSessionHasNoErrors();
    const domain = (await workspace.emailDomains().where('domain', 'acme.com').sole()) as WorkspaceEmailDomain;
    txtRecords().records[domain.recordName()] = [domain.recordValue()];
    await actingAs(owner).post(ssoHost(workspace, `/settings/email-domains/${domain.id}/check`));

    (await post('ada@acme.com')).assertCreated();
    expect(await workspace.members().where('email', 'ada@acme.com').exists()).toBe(true);
});
