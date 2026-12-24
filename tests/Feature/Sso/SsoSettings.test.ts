/** tests/Feature/Sso/SsoSettingsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Factory, Http, httpBuildQuery } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Hash } from '@/server/laravel/hash';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { User as SocialiteUser } from '@/server/socialite';
import { GroupRoles } from '@/server/sso/GroupRoles';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { SsoSession } from '@/server/sso/SsoSession';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, matchArray, pestTest, post, testSession } from '@tests/harness';
import { logout, socialiteReturns } from '@tests/Support/Socialite';
import { SSO_ISSUER, ssoConnection, ssoFakeOidc, ssoHost, ssoOidcSignIn, ssoQueryOf, ssoQueryString, ssoRoot, ssoWorkspace, time } from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

const session = <T = unknown>(key: string): T => testSession().get<T>(key, null as T);

async function ssoActions(workspace: Workspace): Promise<string[]> {
    return Activity.query().where('workspace_id', workspace.id).orderBy('id').pluck<string>('action');
}

async function ssoAdmin(workspace: Workspace, email = 'boss@acme.com'): Promise<User> {
    const admin = await UserFactory.new().create({ email });
    await workspace.members().attach(admin, { role: 'admin' });

    return admin;
}

test('setting up a connection is on every plan', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();

    (await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, '/settings/sso'), { type: 'oidc' })).assertSessionHasNoErrors();

    expect(await WorkspaceSsoConnection.query().count()).toBe(1);
});

test('an OIDC connection is set up, its issuer checked against discovery, its secret kept hidden', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    actingAs(await ownerOf(workspace));

    (await post(ssoHost(workspace, '/settings/sso'), { type: 'oidc', name: 'Okta' })).assertSessionHasNoErrors();
    (
        await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), {
            issuer: `${SSO_ISSUER}/`,
            client_id: 'serveros-client',
            client_secret: 'shh-secret',
            scopes: 'openid email profile groups',
            group_attribute: 'groups',
            default_role: 'viewer',
        })
    ).assertSessionHasNoErrors();

    const connection = await ssoConnection(workspace);
    expect(connection.only(['type', 'name', 'issuer', 'client_id', 'client_secret', 'default_role', 'enabled'])).toEqual({
        type: 'oidc',
        name: 'Okta',
        issuer: SSO_ISSUER,
        client_id: 'serveros-client',
        client_secret: 'shh-secret',
        default_role: 'viewer',
        enabled: false,
    });
    expect((connection.discovery as Record<string, unknown>).token_endpoint).toBe(`${SSO_ISSUER}/token`);
    expect(String((await db().selectFrom('workspace_sso_connections').select('client_secret').executeTakeFirst())?.client_secret)).not.toContain('shh-secret');

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { client_secret: '' })).assertSessionHasNoErrors();
    expect((await ssoConnection(workspace)).client_secret).toBe('shh-secret');

    const connectionUid = (await ssoConnection(workspace)).uid;
    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).assertInertia((page) =>
        page
            .where('sso.connections.0.hasClientSecret', true)
            .where('sso.connections.0.clientId', 'serveros-client')
            .missing('sso.connections.0.clientSecret')
            .where('sso.connections.0.redirectUri', ssoRoot('/sso/callback/' + connectionUid))
            .where('sso.connections.0.sharedRedirectUri', false)
            .where('sso.startUrl', ssoRoot(`/sso/${workspace.slug}`)),
    );
    expect(JSON.stringify((await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).inertiaPage())).not.toContain('shh-secret');

    expect(await ssoActions(workspace)).toEqual(expect.arrayContaining(['sso.connection_create', 'sso.connection_update']));
});

test('an issuer whose discovery says otherwise is refused', async () => {
    const workspace = await ssoWorkspace();

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { issuer: 'https://other.example.com' })).assertSessionHasErrors('issuer');
});

pestTest('an issuer on a private address or plain http is refused', [['https://127.0.0.1'], ['https://169.254.169.254'], ['http://idp.example.com']], async (issuer: string) => {
    const workspace = await ssoWorkspace();

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { issuer })).assertSessionHasErrors('issuer');
    Http.assertNothingSent();
});

test('turning it on needs it filled in; off, it can’t be while SSO is required', async () => {
    let workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    actingAs(await ownerOf(workspace));
    await post(ssoHost(workspace, '/settings/sso'), { type: 'saml' });

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}/enabled`), { enabled: true })).assertSessionHasErrors('enabled');

    workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}/enabled`), { enabled: false })).assertSessionHasErrors('enabled');
    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`))).assertSessionHasErrors('connection');

    await workspace.forceFill({ require_sso: false }).save();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}/enabled`), { enabled: false })).assertSessionHasNoErrors();
    expect((await ssoConnection(workspace)).enabled).toBe(false);
    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`))).assertSessionHasNoErrors();
    expect(await WorkspaceSsoConnection.forWorkspace(workspace).exists()).toBe(false);
    expect(await ssoActions(workspace)).toEqual(expect.arrayContaining(['sso.connection_disable', 'sso.connection_delete']));
});

test('members can’t change SSO', async () => {
    const workspace = await ssoWorkspace();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(member).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}/enabled`), { enabled: false })).assertForbidden();
    (await actingAs(member).post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'x', role: 'admin' })).assertForbidden();
});

test('group mappings are added, changed and removed, one per group', async () => {
    const workspace = await ssoWorkspace();
    const role = await workspace.customRoles().create({ name: 'Deployer', permissions: ['manage_machines'] });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: ' Engineering ', role: 'member' })).assertSessionHasNoErrors();
    (await actingAs(owner).post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'engineering', role: 'admin' })).assertSessionHasErrors('group');
    (await actingAs(owner).post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'deploy', role: `custom:${role.id}` })).assertSessionHasNoErrors();
    (await actingAs(owner).post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'x', role: 'owner' })).assertSessionHasErrors('role');

    const mapping = await WorkspaceSsoRoleMapping.forWorkspace(workspace).where('group', 'Engineering').sole();
    (await actingAs(owner).put(ssoHost(workspace, `/settings/sso/role-mappings/${mapping.id}`), { role: 'admin' })).assertSessionHasNoErrors();
    expect((await mapping.fresh())!.role).toBe('admin');
    (await actingAs(owner).delete(ssoHost(workspace, `/settings/sso/role-mappings/${mapping.id}`))).assertSessionHasNoErrors();

    expect(await WorkspaceSsoRoleMapping.forWorkspace(workspace).pluck('group')).toEqual(['deploy']);
    expect(await ssoActions(workspace)).toEqual(expect.arrayContaining(['sso.role_mapping_add', 'sso.role_mapping_update', 'sso.role_mapping_remove']));

    const other = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
    const theirs = await WorkspaceSsoRoleMapping.forWorkspace(other).create({ group: 'g', role: 'viewer' });
    (await actingAs(owner).delete(ssoHost(workspace, `/settings/sso/role-mappings/${theirs.id}`))).assertNotFound();
});

test('the most powerful mapped role wins', async () => {
    const workspace = await ssoWorkspace();
    const deployer = await workspace.customRoles().create({ name: 'Deployer', permissions: ['manage_machines'] });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).createMany([
        { group: 'everyone', role: 'viewer' },
        { group: 'deployers', role: 'viewer', custom_role_id: deployer.id },
        { group: 'eng', role: 'member' },
        { group: 'ADMINS', role: 'admin' },
    ]);

    expect((await GroupRoles.resolve(workspace, ['everyone']))?.label()).toBe('Viewer');
    expect((await GroupRoles.resolve(workspace, ['everyone', 'deployers']))?.label()).toBe('Deployer');
    expect((await GroupRoles.resolve(workspace, ['deployers', 'eng']))?.label()).toBe('Member');
    expect((await GroupRoles.resolve(workspace, ['eng', ' admins ', 'everyone']))?.label()).toBe('Admin');
    expect(await GroupRoles.resolve(workspace, ['nobody'])).toBeNull();
    expect(await GroupRoles.resolve(workspace, [])).toBeNull();

    await workspace.forceFill({ plan: Plan.Essential }).save();
    expect((await GroupRoles.resolve((await workspace.fresh())!, ['deployers']))?.label()).toBe('Deployer');
});

test('with roles in sync, a member’s role follows their groups on each sign-in', async () => {
    const workspace = await ssoWorkspace(undefined, { sync_roles: true });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'admins', role: 'admin' });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'readers', role: 'viewer' });

    await ssoOidcSignIn(workspace, { groups: ['readers'] });
    const ada = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.roleOf(ada)).toBe('viewer');
    await logout();

    await ssoOidcSignIn(workspace, { groups: ['admins'] });
    expect(await workspace.roleOf(ada)).toBe('admin');
    const line = await Activity.query().where('action', 'member.role').sole();
    matchArray(line.meta, { via: 'sso_sync', role: 'Admin', from: 'Viewer' });
    expect(ActivityLine.describe(line, true).verb).toBe('got the Admin role from their SSO groups');
    await logout();

    await ssoOidcSignIn(workspace, { groups: [] });
    expect(await workspace.roleOf(ada)).toBe('member');
});

test('without sync, a member keeps the role they have', async () => {
    const workspace = await ssoWorkspace();
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'admins', role: 'admin' });

    await ssoOidcSignIn(workspace);
    const ada = await User.query().where('email', 'ada@acme.com').sole();
    await logout();
    await ssoOidcSignIn(workspace, { groups: ['admins'] });

    expect(await workspace.roleOf(ada)).toBe('member');
    expect(await Activity.query().where('action', 'member.role').exists()).toBe(false);
});

test('the owner is never demoted by their groups', async () => {
    const workspace = await ssoWorkspace(undefined, { sync_roles: true });
    await (await ownerOf(workspace)).forceFill({ email: 'ada@acme.com' }).save();
    await (await ssoConnection(workspace)).identities().create({ user_id: workspace.owner_id, subject: 'idp-user-1', email: 'ada@acme.com' });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'readers', role: 'viewer' });

    (await ssoOidcSignIn(workspace, { groups: ['readers'] })).assertRedirect(workspace.url());

    await assertAuthenticatedAs(await ownerOf(workspace));
    expect(await workspace.roleOf(await ownerOf(workspace))).toBe('owner');
});

test('a test sign-in shows what came back and changes nothing', async () => {
    const workspace = await ssoWorkspace(undefined, { tested_at: null, enabled: false });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'admins', role: 'admin' });
    const admin = await ssoAdmin(workspace);
    actingAs(admin);

    const result = await ssoOidcSignIn(workspace, { email: 'new.person@acme.com', sub: 'new-sub', groups: ['admins'] }, '?test=1');

    const location = String(result.headers.get('Location') ?? '');
    expect(location.startsWith(`${workspace.url()}/settings/security?sso_test=`)).toBe(true);
    await assertAuthenticatedAs(admin);
    expect(await User.query().where('email', 'new.person@acme.com').exists()).toBe(false);
    expect(await SsoIdentity.query().count()).toBe(0);
    expect((await ssoConnection(workspace)).tested_at).not.toBeNull();
    expect(await ssoActions(workspace)).toContain('sso.connection_test');

    (await actingAs(admin).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, `/settings/security?${ssoQueryString(location)}`))).assertInertia((page) =>
        page
            .where('sso.test.ok', true)
            .where('sso.test.email', 'new.person@acme.com')
            .where('sso.test.groups', ['admins'])
            .where('sso.test.role', 'Admin')
            .where('sso.test.domainVerified', true)
            .where('sso.test.linked', false),
    );

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, `/settings/security?${ssoQueryString(location)}`))).assertInertia((page) =>
        page.where('sso.test', null),
    );
});

test('a failed test sign-in says why', async () => {
    const workspace = await ssoWorkspace(undefined, { tested_at: null });
    actingAs(await ownerOf(workspace));

    const result = await ssoOidcSignIn(workspace, { aud: 'wrong' }, '?test=1');

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, `/settings/security?${ssoQueryString(result.headers.get('Location'))}`))).assertInertia(
        (page) => page.where('sso.test.ok', false).where('sso.test.detail', 'aud doesn’t include the client ID.'),
    );
    expect((await ssoConnection(workspace)).tested_at).toBeNull();
});

test('a test sign-in the token endpoint turns down shows its error code, not its description, which can repeat the client secret', async () => {
    const workspace = await ssoWorkspace(undefined, { tested_at: null, client_secret: 'fake-oidc-client-secret-for-tests' });
    actingAs(await ownerOf(workspace));
    const start = await get(ssoRoot(`/sso/${workspace.slug}?test=1`));
    const params = ssoQueryOf(start.headers.get('location'));
    Http.swap(new Factory());
    Http.fake({ [`${SSO_ISSUER}/token`]: Http.response({ error: 'invalid_client', error_description: 'client secret fake-oidc-client-secret-for-tests is wrong' }, 401) });

    const result = await get(`${params.redirect_uri}?${httpBuildQuery({ state: params.state, code: 'the-code' })}`);

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, `/settings/security?${ssoQueryString(result.headers.get('Location'))}`))).assertInertia(
        (page) => page.where('sso.test.ok', false).where('sso.test.detail', 'Token endpoint answered 401: invalid_client.'),
    );
});

test('only people who manage settings can run a test', async () => {
    const workspace = await ssoWorkspace();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(member).get(ssoRoot(`/sso/${workspace.slug}?test=1`))).assertForbidden();
});

test('requiring SSO needs a tested connection, and the person turning it on signed in with it or the owner', async () => {
    const workspace = await ssoWorkspace(undefined, { tested_at: null });
    const admin = await ssoAdmin(workspace);

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasErrors('require');
    await (await ssoConnection(workspace)).forceFill({ tested_at: now() }).save();

    (await actingAs(admin).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasErrors('require');

    (
        await actingAs(admin)
            .withSession({ [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: (await ssoConnection(workspace)).id })
            .put(ssoHost(workspace, '/settings/require-sso'), { require: true })
    ).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.require_sso).toBe(true);
    expect(await ssoActions(workspace)).toContain('sso.require_on');

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-sso'), { require: false })).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.require_sso).toBe(false);
});

test('requiring SSO can’t be on alongside Require Google sign-in', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_google_sign_in: true }).save();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasErrors('require');

    await workspace.forceFill({ require_google_sign_in: false, require_sso: true }).save();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/require-google'), { require: true })).assertSessionHasErrors('require');
});

test('when SSO is required, a password session is sent through SSO', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    const member = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(member, { role: 'member' });

    (
        await actingAs(member)
            .withSession({ [GoogleTeamAccess.VIA]: 'password' })
            .get(ssoHost(workspace, '/settings/members'))
    ).assertInertia((page) => page.component('auth/SsoRequired').where('workspace', workspace.name).where('provider', 'Acme IdP'));

    (
        await actingAs(member)
            .withSession({ [GoogleTeamAccess.VIA]: 'password' })
            .getJson(ssoHost(workspace, '/settings/members'))
    )
        .assertForbidden()
        .assertJsonPath('code', 'sso_required');

    const other = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
    (
        await actingAs(member)
            .withSession({ [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: (await ssoConnection(other)).id })
            .get(ssoHost(workspace, '/settings/members'))
    ).assertInertia((page) => page.component('auth/SsoRequired'));

    (
        await actingAs(member)
            .withSession({ [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: (await ssoConnection(workspace)).id })
            .get(ssoHost(workspace, '/settings/members'))
    )
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Members'));
});

test('the owner always gets in when SSO is required', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();

    (
        await actingAs(await ownerOf(workspace))
            .withSession({ [GoogleTeamAccess.VIA]: 'password' })
            .get(ssoHost(workspace, '/settings/members'))
    )
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Members'));
});

test('a real SSO sign-in passes the requirement', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());

    (await get(ssoHost(workspace, '/settings/members'))).assertOk().assertInertia((page) => page.component('workspace/settings/Members'));
});

test('“Continue with SSO” signs out and starts SSO for the workspace', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    const member = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(member, { role: 'member' });

    (
        await actingAs(member)
            .withSession({ [GoogleTeamAccess.VIA]: 'password' })
            .post(ssoHost(workspace, '/sign-in/sso'), {}, { 'X-Inertia': 'true' })
    )
        .assertStatus(409)
        .assertHeader('X-Inertia-Location', await (await ssoConnection(workspace)).connectionStartUrl());

    await assertGuest();
    expect(session('url.intended')).toBe(workspace.url());
});

test('a password sign-in on a domain that requires SSO is sent to SSO', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    await UserFactory.new().create({ email: 'ada@acme.com', password: 'secret-password-1' });

    (await post(ssoRoot('/login'), { email: 'ada@acme.com', password: 'secret-password-1' }))
        .assertSessionHasErrors({ email: `${workspace.name} signs in with SSO.` })
        .assertSessionHas('sso_steer', { workspace: workspace.name, url: await (await ssoConnection(workspace)).connectionStartUrl() });
    await assertGuest();

    (await post(ssoRoot('/login'), { email: 'ada@acme.com', password: 'wrong' })).assertSessionHasErrors({ email: __('auth.failed') }).assertSessionMissing('sso_steer');
});

test('the owner can still sign in with a password', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    await (await ownerOf(workspace)).forceFill({ email: 'founder@acme.com', password: Hash.makeSync('secret-password-1') }).save();

    (await post(ssoRoot('/login'), { email: 'founder@acme.com', password: 'secret-password-1' })).assertSessionHasNoErrors();
    await assertAuthenticatedAs(await ownerOf(workspace));
});

test('Google sign-in on a domain that requires SSO is sent to SSO too, and no account is made', async () => {
    config({ 'services.google.client_id': 'id' });
    config({ 'services.google.client_secret': 'secret' });
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: true }).save();
    const account = new SocialiteUser().setRaw({ email_verified: true, hd: 'acme.com' }).map({ id: 'g-1', name: 'Ada', nickname: 'ada', email: 'ada@acme.com', avatar: null });
    socialiteReturns('google', account);

    (await get(ssoRoot('/auth/google/callback')))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', `${workspace.name} signs in with SSO.`)
        .assertSessionHas('sso_steer');

    await assertGuest();
    expect(await User.query().where('email', 'ada@acme.com').exists()).toBe(false);
});

test('without the requirement, passwords work as before', async () => {
    await ssoWorkspace();
    const ada = await UserFactory.new().create({ email: 'ada@acme.com', password: 'secret-password-1' });

    (await post(ssoRoot('/login'), { email: 'ada@acme.com', password: 'secret-password-1' })).assertSessionHasNoErrors();
    await assertAuthenticatedAs(ada);
});

test('an email on a domain with SSO finds it', async () => {
    const workspace = await ssoWorkspace();

    (await post(ssoRoot('/sso/discover'), { email: 'Ada@Acme.com' }, { 'X-Inertia': 'true' }))
        .assertStatus(409)
        .assertHeader('X-Inertia-Location', `${await (await ssoConnection(workspace)).connectionStartUrl()}&email=ada%40acme.com`);
});

pestTest('an unknown domain, or one without SSO on, gets the same answer', [['ada@acme.com'], ['someone@nosso.com'], ['someone@unknown.com']], async (email: string) => {
    const workspace = await ssoWorkspace();
    await (await ssoConnection(workspace)).forceFill({ enabled: false }).save();
    const google = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await (await google.emailDomains().create({ domain: 'nosso.com' })).forceFill({ verified_at: now() }).save();

    (await post(ssoRoot('/sso/discover'), { email })).assertSessionHasErrors({ sso_email: 'We couldn’t find SSO for that email. Sign in another way, or ask your admin.' });
});

test('finding SSO by email is rate limited', async () => {
    for (let i = 1; i <= 10; i++) {
        (await post(ssoRoot('/sso/discover'), { email: `x${i}@unknown.com` })).assertRedirect();
    }

    (await post(ssoRoot('/sso/discover'), { email: 'x@unknown.com' })).assertStatus(429);
});

test('every SSO action reads as a sentence and sits under Security', () => {
    for (const action of [
        'sso.connection_create',
        'sso.connection_update',
        'sso.connection_delete',
        'sso.connection_enable',
        'sso.connection_disable',
        'sso.connection_test',
        'sso.require_on',
        'sso.require_off',
        'sso.role_mapping_add',
        'sso.role_mapping_update',
        'sso.role_mapping_remove',
        'sso.identity_link',
        'sso.identities_reset',
    ]) {
        const line = ActivityLine.describe(new Activity({ action, meta: { role: 'Admin', ok: true } }), true);
        expect(line.verb).not.toBe(action);
        expect(ActivityGroups.of(action)).toBe('security');
    }

    const join = ActivityLine.describe(new Activity({ action: 'member.join', meta: { role: 'Member', via: 'sso' } }), true);
    expect(join.after).toBe('as Member, signed in with SSO');
});
