/** tests/Feature/Sso/SsoRoleCeilingTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Notification } from '@/server/notifications';
import { WorkspaceScimToken } from '@/server/scim/Models/WorkspaceScimToken';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, del, flushSession, post, put } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import { SSO_ISSUER, ssoConnection, ssoFakeOidc, ssoHost, ssoOidcSignIn, ssoRoot } from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    Notification.fake();
    ssoFakeOidc();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

/** Sam holds a custom role that edits settings and nothing else. */
async function ceilingWorkspace(): Promise<[Workspace, User]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const domain = await workspace.emailDomains().create({ domain: 'acme.com' });
    await domain.forceFill({ verified_at: now() }).save();
    const settings = (await workspace.customRoles().create({ name: 'Settings', permissions: ['manage-settings'] })) as WorkspaceCustomRole;
    const sam = await UserFactory.new().create({ email: 'sam@acme.com' });
    await workspace.members().attach(sam.id, { role: 'viewer', custom_role_id: settings.id });

    return [await workspace.refresh(), sam];
}

/** Make, fill in and turn on a connection in the dashboard, without ever naming a role. */
async function ceilingConnect(workspace: Workspace, as: User): Promise<void> {
    actingAs(as);
    (await post(ssoHost(workspace, '/settings/sso'), { type: 'oidc', name: 'IdP' })).assertSessionHasNoErrors();
    const uid = (await ssoConnection(workspace)).uid;
    (await put(ssoHost(workspace, `/settings/sso/${uid}`), { issuer: SSO_ISSUER, client_id: 'serveros-client', client_secret: 'shh-secret' })).assertSessionHasNoErrors();
    (await put(ssoHost(workspace, `/settings/sso/${uid}/enabled`), { enabled: true })).assertSessionHasNoErrors();
    await ceilingSignOut();
}

async function ceilingSignOut(): Promise<void> {
    await logout();
    flushSession();
}

test('a connection made by someone who couldn’t give Member brings people in as Viewer', async () => {
    const [workspace, sam] = await ceilingWorkspace();
    await ceilingConnect(workspace, sam);

    const connection = await ssoConnection(workspace);
    expect(connection.enabled).toBe(true);
    expect(connection.default_role).toBe('viewer');
    expect(connection.ceiling).toEqual(['manage-settings']);

    (await ssoOidcSignIn(workspace, { sub: 'new-1', email: 'new@acme.com' })).assertRedirect(workspace.url());
    const added = await User.query().where('email', 'new@acme.com').sole();
    expect(await workspace.roleOf(added)).toBe(WorkspaceRole.Viewer);
    expect(await workspace.allows(added, WorkspacePermission.ManageMachines)).toBe(false);
});

test('an owner’s new connection still brings people in as Member', async () => {
    const [workspace] = await ceilingWorkspace();
    await ceilingConnect(workspace, await ownerOf(workspace));

    expect((await ssoConnection(workspace)).default_role).toBe('member');
    (await ssoOidcSignIn(workspace, { sub: 'new-1', email: 'new@acme.com' })).assertRedirect(workspace.url());
    expect(await workspace.roleOf(await User.query().where('email', 'new@acme.com').sole())).toBe(WorkspaceRole.Member);
});

test('a connection is only saved or turned on by someone who could give the role people join with', async () => {
    const [workspace, sam] = await ceilingWorkspace();
    (await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, '/settings/sso'), { type: 'oidc', name: 'IdP' })).assertSessionHasNoErrors();
    (await put(ssoHost(workspace, '/settings/sso/' + (await ssoConnection(workspace)).uid), { issuer: SSO_ISSUER, client_id: 'serveros-client', client_secret: 'shh-secret' })).assertSessionHasNoErrors();
    const uid = (await ssoConnection(workspace)).uid;
    const message = 'People who sign in with IdP join as Member, which has more access than your role. Pick a lower default role, or ask someone with that access to make this change.';

    actingAs(sam);
    (await put(ssoHost(workspace, `/settings/sso/${uid}`), { client_id: 'sams-client' })).assertSessionHasErrors({ default_role: message });
    (await put(ssoHost(workspace, `/settings/sso/${uid}`), { sync_roles: true })).assertSessionHasErrors({ default_role: message });
    (await put(ssoHost(workspace, `/settings/sso/${uid}/enabled`), { enabled: true })).assertSessionHasErrors({ enabled: message });
    const connection = await ssoConnection(workspace);
    expect(connection.client_id).toBe('serveros-client');
    expect(connection.sync_roles).toBe(false);
    expect(connection.enabled).toBe(false);

    // A new name changes nothing about who gets in, and lowering the role is Sam's to do.
    (await put(ssoHost(workspace, `/settings/sso/${uid}`), { name: 'Company IdP' })).assertSessionHasNoErrors();
    expect((await ssoConnection(workspace)).ceiling).toContain('manage-machines');
    (await put(ssoHost(workspace, `/settings/sso/${uid}`), { default_role: 'viewer', sync_roles: true })).assertSessionHasNoErrors();
    (await put(ssoHost(workspace, `/settings/sso/${uid}/enabled`), { enabled: true })).assertSessionHasNoErrors();
    expect((await ssoConnection(workspace)).ceiling).toEqual(['manage-settings']);
});

test('a connection gives nobody more than whoever set it up has, whatever groups it sends', async () => {
    const [workspace, sam] = await ceilingWorkspace();
    await ceilingConnect(workspace, sam);
    const connection = await ssoConnection(workspace);
    await connection.forceFill({ sync_roles: true }).save();
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'Admins', role: 'admin', custom_role_id: null });
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'Auditors', role: 'viewer', custom_role_id: null });

    // Sam's provider says a new person is in Admins.
    (await ssoOidcSignIn(workspace, { sub: 'new-1', email: 'new@acme.com', groups: ['Admins'] })).assertRedirect();
    await assertGuest();
    expect(await workspace.members().where('email', 'new@acme.com').exists()).toBe(false);

    // Role sync lifts nobody above that, and moves nobody down who has more.
    const kim = await UserFactory.new().create({ email: 'kim@acme.com' });
    await workspace.members().attach(kim.id, { role: 'viewer' });
    await connection.identities().create({ user_id: kim.id, subject: 'kim-1', email: kim.email });
    (await ssoOidcSignIn(workspace, { sub: 'kim-1', email: kim.email, groups: ['Admins'] })).assertRedirect(workspace.url());
    expect(await workspace.roleOf(kim)).toBe(WorkspaceRole.Viewer);
    await ceilingSignOut();

    await workspace.members().updateExistingPivot(kim.id, { role: 'member' });
    (await ssoOidcSignIn(workspace, { sub: 'kim-1', email: kim.email, groups: ['Auditors'] })).assertRedirect(workspace.url());
    expect(await workspace.roleOf(kim)).toBe(WorkspaceRole.Member);
    await ceilingSignOut();

    // The owner turns the connection off and on, and answers for it from then on.
    actingAs(await ownerOf(workspace));
    (await put(ssoHost(workspace, `/settings/sso/${connection.uid}/enabled`), { enabled: false })).assertSessionHasNoErrors();
    (await put(ssoHost(workspace, `/settings/sso/${connection.uid}/enabled`), { enabled: true })).assertSessionHasNoErrors();
    await ceilingSignOut();
    (await ssoOidcSignIn(workspace, { sub: 'kim-1', email: kim.email, groups: ['Admins'] })).assertRedirect(workspace.url());
    expect(await workspace.roleOf(kim)).toBe(WorkspaceRole.Admin);
});

test('a connection’s word alone doesn’t hand over someone with more access than it may give', async () => {
    const [workspace, sam] = await ceilingWorkspace();
    await ceilingConnect(workspace, sam);
    const ada = await UserFactory.new().create({ email: 'ada@acme.com' });
    await ada.forceFill({ password_set_at: null }).save();
    await workspace.members().attach(ada.id, { role: 'admin' });
    const viv = await UserFactory.new().create({ email: 'viv@acme.com' });
    await viv.forceFill({ password_set_at: null }).save();
    await workspace.members().attach(viv.id, { role: 'viewer' });

    (await ssoOidcSignIn(workspace, { sub: 'ada-1', email: ada.email })).assertRedirect(ssoRoot('/sso/link'));
    await assertGuest();
    expect(await (await ssoConnection(workspace)).identities().where('user_id', ada.id).exists()).toBe(false);
    flushSession();

    (await ssoOidcSignIn(workspace, { sub: 'viv-1', email: viv.email })).assertRedirect(workspace.url());
    await assertAuthenticatedAs(viv);
});

test('group roles are changed only by someone who could give the roles involved', async () => {
    const [workspace, sam] = await ceilingWorkspace();
    const admins = (await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'Admins', role: 'admin', custom_role_id: null })) as WorkspaceSsoRoleMapping;
    actingAs(sam);

    (await put(ssoHost(workspace, `/settings/sso/role-mappings/${admins.id}`), { role: 'viewer' })).assertSessionHasErrors({
        role: 'This group gets a role with access you don’t have, so you can’t change it.',
    });
    (await del(ssoHost(workspace, `/settings/sso/role-mappings/${admins.id}`))).assertSessionHasErrors({
        role: 'This group gets a role with access you don’t have, so you can’t remove it.',
    });
    expect((await admins.fresh())!.role).toBe('admin');

    // With nothing bringing people in as more than Sam could give, Sam maps a group.
    (await post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'Auditors', role: 'viewer' })).assertSessionHasNoErrors();
    const auditors = await WorkspaceSsoRoleMapping.forWorkspace(workspace).where('group', 'Auditors').sole();

    // A mapping moves people off the role they join with, so once that role is above Sam's, mappings are too.
    await ceilingConnect(workspace, await ownerOf(workspace));
    actingAs(sam);
    const message = 'People with no mapped group join as Member, which has more access than your role, so you can’t change which groups get which roles.';
    (await post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'Everyone', role: 'viewer' })).assertSessionHasErrors({ group: message });
    (await del(ssoHost(workspace, `/settings/sso/role-mappings/${auditors.id}`))).assertSessionHasErrors({ role: message });
    expect(await WorkspaceSsoRoleMapping.forWorkspace(workspace).count()).toBe(2);

    // The same goes for the role SCIM brings people in with.
    await (await ssoConnection(workspace)).forceFill({ default_role: 'viewer' }).save();
    (await del(ssoHost(workspace, `/settings/sso/role-mappings/${auditors.id}`))).assertSessionHasNoErrors();
    await WorkspaceScimToken.issue(workspace, await ownerOf(workspace), 'Okta');
    (await post(ssoHost(workspace, '/settings/sso/role-mappings'), { group: 'Everyone', role: 'viewer' })).assertSessionHasErrors({ group: message });
});
