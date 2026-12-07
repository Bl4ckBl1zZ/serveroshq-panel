/** tests/Feature/Sso/SsoVerifiedDomainTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, txtRecords } from '@tests/harness';
import { SSO_ISSUER, ssoHost, time } from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    config({ 'services.google.client_id': null });
    config({ 'services.google.client_secret': null });
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('without Google sign-in, a domain verified here lets SSO be required', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await (await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'oidc', name: 'Okta' }))
        .forceFill({
            issuer: SSO_ISSUER,
            client_id: 'serveros-client',
            client_secret: 'shh-secret',
            enabled: true,
            tested_at: now(),
        })
        .save();

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasErrors('require');

    (await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, '/settings/email-domains'), { domain: 'acme.com' })).assertSessionHasNoErrors();
    const domain = await workspace.emailDomains().where('domain', 'acme.com').sole();
    txtRecords().records[domain.recordName()] = [domain.recordValue()];
    await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, `/settings/email-domains/${domain.id}/check`));
    expect((await domain.fresh())!.isVerified()).toBe(true);

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.require_sso).toBe(true);

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).assertInertia((page) =>
        page.where('sso.verifiedDomains', ['acme.com']).where('sso.requireSso', true),
    );
});
