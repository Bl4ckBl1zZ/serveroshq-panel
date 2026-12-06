/** tests/Feature/Sso/SsoCustomDomainTest.php (f9655ab9) */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SsoSession } from '@/server/sso/SsoSession';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, testSession } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';

beforeEach(async () => {
    await CustomDomains.forget();
});

const session = <T = unknown>(key: string): T => testSession().get<T>(key, null as T);

test('the hand-off carries an SSO sign-in, so a workspace that requires SSO lets them in there', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create({ slug: 'acme' });
    await new WorkspaceDomain()
        .forceFill({
            workspace_id: workspace.id,
            purpose: WorkspaceDomain.DASHBOARD,
            hostname: 'ops.acme.test',
            state: 'active',
        })
        .save();
    await CustomDomains.forget();
    await workspace.forceFill({ require_sso: true }).save();
    await (await workspace.emailDomains().create({ domain: 'acme.com' })).forceFill({ verified_at: now() }).save();
    const connection = await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'oidc', name: 'Okta' });
    await connection.forceFill({ enabled: true, issuer: 'https://idp.example.com', client_id: 'x' }).save();
    const member = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(member, { role: 'member' });
    const sub = Dashboard.url(workspace.slug);

    const go = String(
        (
            await actingAs(member)
                .withSession({ [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: connection.id })
                .get(`${sub}/domains/go?to=/machines`)
        ).headers.get('Location') ?? '',
    );
    await logout();
    testSession().flush();

    (await get(go)).assertRedirect('/machines');
    expect(session(GoogleTeamAccess.VIA)).toBe('sso');
    expect(session(SsoSession.CONNECTION)).toBe(connection.id);
    (await get('https://ops.acme.test/machines')).assertOk().assertInertia((page) => page.component('workspace/Machines'));
});
