/** tests/Feature/Scim/ScimTest.php */
import crypto from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { ScimGroup } from '@/server/scim/Models/ScimGroup';
import { ScimUser } from '@/server/scim/Models/ScimUser';
import { WorkspaceScimToken } from '@/server/scim/Models/WorkspaceScimToken';
import { Scim } from '@/server/scim/Scim';
import { ScimRoles } from '@/server/scim/ScimRoles';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { googleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, call, config, matchArray, mcpKey, patch, post, testSession, type TestResponse } from '@tests/harness';

type Json = Record<string, unknown>;

afterEach(() => {
    ScimRoles.fake(null);
});

async function scimWorkspace(plan: Plan = Plan.Business, domain = 'acme.com'): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create();
    await ((await workspace.emailDomains().create({ domain })) as WorkspaceEmailDomain).forceFill({ verified_at: now() }).save();

    return workspace;
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function scimSecret(workspace: Workspace, name = 'Okta'): Promise<string> {
    return (await WorkspaceScimToken.issue(workspace, await ownerOf(workspace), name))[1];
}

function scimCall(method: string, url: string, secret: string | null, body: Json | null = null): Promise<TestResponse> {
    const server: Record<string, string> = { CONTENT_TYPE: 'application/scim+json', HTTP_ACCEPT: 'application/scim+json' };
    if (secret !== null) {
        server.HTTP_AUTHORIZATION = `Bearer ${secret}`;
    }

    return call(method, url, {}, {}, {}, server, body === null ? null : JSON.stringify(body));
}

function scimUrl(workspace: Workspace, path = ''): string {
    return Scim.baseUrl(workspace) + path;
}

function oktaUser(email = 'ada@acme.com', given = 'Ada', family = 'Example'): Json {
    return {
        schemas: [Scim.USER],
        userName: email,
        name: { givenName: given, familyName: family },
        emails: [{ primary: true, value: email, type: 'work' }],
        displayName: `${given} ${family}`,
        locale: 'en-US',
        externalId: '00u' + Str.random(10),
        groups: [],
        password: 'never-kept',
        active: true,
    };
}

function scimPatch(...operations: Json[]): Json {
    return { schemas: [Scim.PATCH], Operations: operations };
}

async function scimProvision(workspace: Workspace, secret: string, body: Json): Promise<string> {
    return (await scimCall('POST', scimUrl(workspace, '/Users'), secret, body)).assertCreated().json('id') as string;
}

/** DB::table('sessions')->insert([...]) with last_activity time(). */
async function storeSession(id: string, user: User): Promise<void> {
    await db().insertInto('sessions').values({ id, user_id: user.id, payload: '', last_activity: now().getTimestamp() }).execute();
}

async function hasSessions(user: User): Promise<boolean> {
    return (await db().selectFrom('sessions').select('id').where('user_id', '=', user.id).executeTakeFirst()) !== undefined;
}

/** RoleChoice::parse(), which the fake resolver returns as a ?RoleChoice. */
async function roleChoice(workspace: Workspace, value: string): Promise<RoleChoice> {
    const choice = await RoleChoice.parse(workspace, value);
    if (typeof choice === 'string') throw new Error(choice);

    return choice;
}

function canonical(values: unknown[]): unknown[] {
    return [...values].map(String).sort();
}

test('without a token, SCIM answers 401 as a SCIM error', async () => {
    const workspace = await scimWorkspace();

    const response = (await scimCall('GET', scimUrl(workspace, '/Users'), null)).assertUnauthorized();

    expect(response.headers.get('Content-Type')?.startsWith('application/scim+json')).toBe(true);
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer');
    expect(response.json('schemas')).toStrictEqual([Scim.ERROR]);
    expect(response.json('status')).toBe('401');
});

test('a wrong, revoked or other workspace’s token is refused', async () => {
    const workspace = await scimWorkspace();
    const other = await scimWorkspace(Plan.Business, 'other.com');
    const [revoked, revokedSecret] = await WorkspaceScimToken.issue(workspace, await ownerOf(workspace), 'Old');
    await revoked.revoke();

    (await scimCall('GET', scimUrl(workspace, '/Users'), 'scim_nope')).assertUnauthorized();
    (await scimCall('GET', scimUrl(workspace, '/Users'), revokedSecret)).assertUnauthorized();
    (await scimCall('GET', scimUrl(workspace, '/Users'), await scimSecret(other))).assertUnauthorized();
    (await scimCall('GET', scimUrl(workspace, '/Users'), await mcpKey(workspace))).assertUnauthorized();
});

test('SCIM is on every plan, and stops when the workspace has none', async () => {
    const workspace = await scimWorkspace(Plan.Essential);
    const secret = await scimSecret(workspace);

    (await scimCall('GET', scimUrl(workspace, '/Users'), secret)).assertOk();

    await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();
    (await scimCall('GET', scimUrl(workspace, '/Users'), secret))
        .assertForbidden()
        .assertJsonPath('detail', (detail: string) => detail.includes('needs a plan'));
});

test('a token notes when it was last used', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);

    (await scimCall('GET', scimUrl(workspace, '/Users'), secret)).assertOk();

    expect((await WorkspaceScimToken.query().sole()).last_used_at).not.toBeNull();
});

test('an address sending wrong tokens is slowed down', async () => {
    const workspace = await scimWorkspace();
    for (let i = 1; i <= 30; i++) {
        (await scimCall('GET', scimUrl(workspace, '/Users'), 'scim_wrong')).assertUnauthorized();
    }

    (await scimCall('GET', scimUrl(workspace, '/Users'), await scimSecret(workspace))).assertStatus(429);
});

test('SCIM lives on the main domain only', async () => {
    const workspace = await scimWorkspace();

    (await scimCall('GET', 'https://' + workspace.host() + '/scim/v2/' + workspace.id + '/Users', await scimSecret(workspace))).assertNotFound();
});

test('the service provider config says what’s supported', async () => {
    const workspace = await scimWorkspace();

    (await scimCall('GET', scimUrl(workspace, '/ServiceProviderConfig'), await scimSecret(workspace)))
        .assertOk()
        .assertJsonPath('schemas', [Scim.SERVICE_PROVIDER_CONFIG])
        .assertJsonPath('patch.supported', true)
        .assertJsonPath('bulk.supported', false)
        .assertJsonPath('filter.supported', true)
        .assertJsonPath('filter.maxResults', 200)
        .assertJsonPath('changePassword.supported', false)
        .assertJsonPath('sort.supported', false)
        .assertJsonPath('authenticationSchemes.0.type', 'oauthbearertoken');
});

test('resource types and schemas are listed', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);

    (await scimCall('GET', scimUrl(workspace, '/ResourceTypes'), secret))
        .assertOk()
        .assertJsonPath('schemas', [Scim.LIST])
        .assertJsonPath('totalResults', 2)
        .assertJsonPath('Resources.0.id', 'User')
        .assertJsonPath('Resources.0.endpoint', '/Users')
        .assertJsonPath('Resources.0.schemaExtensions.0.schema', Scim.ENTERPRISE_USER)
        .assertJsonPath('Resources.1.id', 'Group');
    (await scimCall('GET', scimUrl(workspace, '/ResourceTypes/Group'), secret)).assertOk().assertJsonPath('schema', Scim.GROUP);
    (await scimCall('GET', scimUrl(workspace, '/ResourceTypes/Device'), secret)).assertNotFound().assertJsonPath('schemas', [Scim.ERROR]);

    const schemas = (await scimCall('GET', scimUrl(workspace, '/Schemas'), secret)).assertOk();
    expect((schemas.json('Resources') as Json[]).map((r) => r.id)).toStrictEqual([Scim.USER, Scim.GROUP, Scim.ENTERPRISE_USER]);
    matchArray((schemas.json('Resources.0.attributes') as Json[]).find((a) => a.name === 'userName'), { required: true, uniqueness: 'server' });
    (await scimCall('GET', scimUrl(workspace, '/Schemas/' + Scim.GROUP), secret)).assertOk().assertJsonPath('name', 'Group');
});

test('an unknown SCIM endpoint answers with a SCIM error, not a page', async () => {
    const workspace = await scimWorkspace();

    (await scimCall('GET', scimUrl(workspace, '/Devices'), await scimSecret(workspace)))
        .assertNotFound()
        .assertJsonPath('schemas', [Scim.ERROR]);
});

test('Okta’s flow: look up, create, deactivate, reactivate', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('userName eq "ada@acme.com"') + '&startIndex=1&count=100'), secret))
        .assertOk()
        .assertJsonPath('totalResults', 0)
        .assertJsonPath('Resources', []);

    const created = (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser()))
        .assertCreated()
        .assertJsonPath('userName', 'ada@acme.com')
        .assertJsonPath('active', true)
        .assertJsonPath('name.givenName', 'Ada')
        .assertJsonPath('meta.resourceType', 'User');
    const id = created.json('id') as string;
    expect(Str.isUuid(id)).toBe(true);
    expect(created.headers.get('Location')).toBe(scimUrl(workspace, `/Users/${id}`));
    expect(created.json('meta.location')).toBe(scimUrl(workspace, `/Users/${id}`));
    expect(created.json()).not.toHaveProperty(['password']);

    const ada = await User.query().where('email', 'ada@acme.com').sole();
    expect(ada.dashboard_design).toBe('new');
    expect(ada.name).toBe('Ada Example');
    expect(ada.email_verified_at).not.toBeNull();
    expect(ada.password_set_at).toBeNull();
    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Member);
    expect(await ada.workspaces().count()).toBe(1);
    expect((await ScimUser.query().sole()).created_user).toBe(true);
    expect(JSON.stringify((await ScimUser.query().sole()).resource)).not.toContain('never-kept');

    const join = await Activity.query().where('action', 'member.join').sole();
    matchArray(join.meta, { via: 'scim', client: 'Okta', role: 'Member' });
    expect(join.source).toBe('api');
    expect(await ActivityLine.sentence(join)).toBe('Okta (SCIM) added Ada Example to the workspace as Member');

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('userName eq "ADA@acme.com"')), secret))
        .assertJsonPath('totalResults', 1)
        .assertJsonPath('Resources.0.id', id);
    (await scimCall('GET', scimUrl(workspace, `/Users/${id}`), secret)).assertOk().assertJsonPath('id', id);

    await storeSession('ada-session', ada);

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'replace', value: { active: false } })))
        .assertOk()
        .assertJsonPath('active', false);

    expect(await workspace.hasMember(ada)).toBe(false);
    expect(await hasSessions(ada)).toBe(false);
    expect((await ada.fresh())!.suspended_at).toBeNull();
    expect(await WorkspaceJoinRequest.query().where('user_id', ada.id).where('state', WorkspaceJoinRequest.DENIED).exists()).toBe(true);
    const removed = await Activity.query().where('action', 'member.remove').sole();
    matchArray(removed.meta, { via: 'scim', reason: 'deactivated', signed_out: true });
    expect(await ActivityLine.sentence(removed)).toBe('Okta (SCIM) removed Ada Example from the workspace, deactivated in the identity provider, and signed them out');

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'replace', value: { active: true } })))
        .assertOk()
        .assertJsonPath('active', true);
    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Member);
});

test('Google sign-in on the domain doesn’t bring back someone deprovisioned', async () => {
    const workspace = await scimWorkspace();
    await workspace.forceFill({ domain_join: 'auto' }).save();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    const ada = await User.query().where('email', 'ada@acme.com').sole();

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'replace', value: { active: false } }))).assertOk();

    expect(await googleTeamAccess().join(ada, 'acme.com')).toBeNull();
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('deactivating someone who’s in other workspaces leaves their sessions alone', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const grace = await UserFactory.new().create({ email: 'Grace@Acme.com', name: 'Grace Tester' });
    await WorkspaceFactory.new().create({ owner_id: grace.id });
    await storeSession('grace-session', grace);

    const id = await scimProvision(workspace, secret, oktaUser('grace@acme.com', 'Grace', 'Tester'));
    const scim = await ScimUser.query().sole();
    expect(scim.user_id).toBe(grace.id);
    expect(scim.created_user).toBe(false);
    expect(await User.query().count()).toBe(2);

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'replace', value: { active: false } }))).assertOk();

    expect(await workspace.hasMember(grace)).toBe(false);
    expect(await hasSessions(grace)).toBe(true);
});

test('a pending invite for someone deprovisioned is cancelled', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    await WorkspaceInvitation.query().forceCreate({
        workspace_id: workspace.id,
        email: 'ada@acme.com',
        role: 'member',
        token: Str.random(40),
        invited_by: workspace.owner_id,
        expires_at: now().addWeek(),
    });

    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertNoContent();

    expect(await workspace.invitations().count()).toBe(0);
});

test('Entra’s flow: look up by externalId, create, patch with paths and value objects, delete', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace, 'Entra ID');

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('externalId eq "58342554-38d6-4ec8-948c-50044d0a33fd"')), secret))
        .assertOk()
        .assertJsonPath('totalResults', 0);

    const created = (
        await scimCall('POST', scimUrl(workspace, '/Users'), secret, {
            schemas: [Scim.USER, Scim.ENTERPRISE_USER],
            externalId: '58342554-38d6-4ec8-948c-50044d0a33fd',
            userName: 'Ada.Example@acme.com',
            active: true,
            displayName: 'Ada Example',
            emails: [{ primary: true, type: 'work', value: 'Ada.Example@acme.com' }],
            meta: { resourceType: 'User' },
            name: { formatted: 'Ada Example', familyName: 'Example', givenName: 'Ada' },
            title: 'Analyst',
            [Scim.ENTERPRISE_USER]: { department: 'Engines', employeeNumber: '1815' },
        })
    )
        .assertCreated()
        .assertJsonPath('schemas', [Scim.USER, Scim.ENTERPRISE_USER]);
    expect((created.json() as Json)[Scim.ENTERPRISE_USER]).toStrictEqual({ department: 'Engines', employeeNumber: '1815' });
    const id = created.json('id') as string;

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('externalId eq "58342554-38d6-4ec8-948c-50044d0a33fd"')), secret))
        .assertJsonPath('totalResults', 1)
        .assertJsonPath('Resources.0.id', id);
    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('externalId eq "58342554-38D6-4EC8-948C-50044D0A33FD"')), secret)).assertJsonPath('totalResults', 0);

    const ada = await User.query().where('email', 'ada.example@acme.com').sole();

    const patched = (
        await scimCall(
            'PATCH',
            scimUrl(workspace, `/Users/${id}`),
            secret,
            scimPatch(
                { op: 'Replace', path: 'name.givenName', value: 'Jordan' },
                { op: 'Replace', path: 'displayName', value: 'Jordan Example' },
                { op: 'Replace', path: 'emails[type eq "work"].value', value: 'jordan@acme.com' },
                { op: 'Replace', path: 'externalId', value: 'new-external-id' },
                { op: 'Add', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:costCenter', value: 'R&D' },
                { op: 'Replace', path: 'title', value: 'Countess' },
            ),
        )
    )
        .assertOk()
        .assertJsonPath('name.givenName', 'Jordan')
        .assertJsonPath('displayName', 'Jordan Example')
        .assertJsonPath('emails.0.value', 'jordan@acme.com')
        .assertJsonPath('externalId', 'new-external-id')
        .assertJsonPath('title', 'Countess');
    matchArray((patched.json() as Json)[Scim.ENTERPRISE_USER], { costCenter: 'R&D', department: 'Engines' });

    await ada.refresh();
    expect(ada.name).toBe('Jordan Example');
    expect(ada.email).toBe('ada.example@acme.com');
    matchArray((await Activity.query().where('action', 'scim.email_kept').sole()).meta, { email: 'ada.example@acme.com', sent: 'jordan@acme.com' });

    (
        await scimCall(
            'PATCH',
            scimUrl(workspace, `/Users/${id}`),
            secret,
            scimPatch({ op: 'Add', value: { 'name.familyName': 'Stone', nickName: 'Ada' } }, { op: 'Remove', path: 'title' }),
        )
    )
        .assertOk()
        .assertJsonPath('name.familyName', 'Stone')
        .assertJsonPath('nickName', 'Ada')
        .assertJsonMissingPath('title');

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'Replace', path: 'active', value: 'False' })))
        .assertOk()
        .assertJsonPath('active', false);
    expect(await workspace.hasMember(ada)).toBe(false);

    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertNoContent();
    (await scimCall('GET', scimUrl(workspace, `/Users/${id}`), secret)).assertNotFound().assertJsonPath('schemas', [Scim.ERROR]);
    expect(await ScimUser.query().count()).toBe(0);
    expect(await User.query().whereKey(ada.id).exists()).toBe(true);
    expect(await Activity.query().where('action', 'scim.user_delete').exists()).toBe(true);
});

test('deleting an active user removes them from the workspace', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());

    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertNoContent();

    expect(await workspace.members().where('email', 'ada@acme.com').exists()).toBe(false);
    expect((await Activity.query().where('action', 'member.remove').sole()).meta!.reason).toBe('deleted');
});

test('deprovisioning someone revokes their keys and app connections here', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    const ada = await User.query().where('email', 'ada@acme.com').sole();
    const [key] = await McpToken.issueKey(workspace, ada, 'Laptop', ['read'], McpToken.API);

    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertNoContent();

    expect((await key.fresh())!.revoked_at).not.toBeNull();
});

test('a PUT replaces the user', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());

    (
        await scimCall('PUT', scimUrl(workspace, `/Users/${id}`), secret, {
            schemas: [Scim.USER],
            id,
            userName: 'ada@acme.com',
            name: { givenName: 'Ada', familyName: 'Rivers' },
            emails: [{ value: 'ada@acme.com', type: 'work', primary: true }],
            active: true,
        })
    )
        .assertOk()
        .assertJsonPath('name.familyName', 'Rivers')
        .assertJsonMissingPath('locale');

    expect((await User.query().where('email', 'ada@acme.com').sole()).name).toBe('Ada Rivers');
});

test('a userName that’s taken here is a 409', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    await scimProvision(workspace, secret, oktaUser());

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser('ADA@ACME.COM')))
        .assertStatus(409)
        .assertJsonPath('scimType', 'uniqueness')
        .assertJsonPath('status', '409');

    const other = await scimProvision(workspace, secret, oktaUser('grace@acme.com', 'Grace', 'Tester'));
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${other}`), secret, scimPatch({ op: 'replace', path: 'userName', value: 'ada@acme.com' }))).assertStatus(409);
});

test('people on a domain the workspace hasn’t verified can’t be added', async () => {
    const workspace = await scimWorkspace();
    await workspace.emailDomains().create({ domain: 'pending.com' });

    (await scimCall('POST', scimUrl(workspace, '/Users'), await scimSecret(workspace), oktaUser('ada@pending.com')))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidValue')
        .assertJsonPath('detail', (detail: string) => detail.includes('ada@pending.com') && detail.includes('acme.com'));

    expect(await User.query().where('email', 'ada@pending.com').exists()).toBe(false);
    expect(await ScimUser.query().count()).toBe(0);
});

test('without a verified domain, SCIM says to verify one', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();

    (await scimCall('POST', scimUrl(workspace, '/Users'), await scimSecret(workspace), oktaUser()))
        .assertStatus(400)
        .assertJsonPath('detail', (detail: string) => detail.includes('verified an email domain yet'));
});

test('someone already a member can be provisioned from any domain, and keeps their role', async () => {
    const workspace = await scimWorkspace();
    const contractor = await UserFactory.new().create({ email: 'sam@contractor.io' });
    await workspace.members().attach(contractor.id, { role: 'admin' });

    await scimProvision(workspace, await scimSecret(workspace), oktaUser('sam@contractor.io', 'Sam', 'Carter'));

    expect(await workspace.roleOf(contractor)).toBe(WorkspaceRole.Admin);
    expect((await contractor.fresh())!.name).not.toBe('Sam Carter');
    expect(await Activity.query().where('action', 'scim.user_link').exists()).toBe(true);
    expect(await Activity.query().where('action', 'member.join').exists()).toBe(false);
});

test('a user needs a userName and an email', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, { schemas: [Scim.USER], name: { givenName: 'Ada' } }))
        .assertStatus(400)
        .assertJsonPath('detail', 'userName is required.');
    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, { schemas: [Scim.USER], userName: 'ada' }))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidValue');
});

test('the owner is never deprovisioned', async () => {
    const workspace = await scimWorkspace();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ email: 'boss@acme.com' }).save();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser('boss@acme.com', 'The', 'Boss'));

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'replace', value: { active: false } })))
        .assertForbidden()
        .assertJsonPath('schemas', [Scim.ERROR]);
    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertForbidden();

    expect(await workspace.roleOf(owner)).toBe(WorkspaceRole.Owner);
    expect((await ScimUser.query().sole()).active).toBe(true);
    expect(await Activity.query().where('action', 'scim.owner_kept').count()).toBe(2);
});

test('people join with the provisioning role picked in settings', async () => {
    const workspace = await scimWorkspace();
    const role = (await workspace.customRoles().create({ name: 'Deployers', permissions: [] })) as WorkspaceCustomRole;
    await workspace.forceFill({ scim_default_role: 'viewer', scim_default_custom_role_id: role.id }).save();

    await scimProvision(workspace, await scimSecret(workspace), oktaUser());

    const ada = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Viewer);
    expect((await workspace.customRoleOf(ada))?.id).toBe(role.id);
});

test('lists page from startIndex, by count', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    for (const letter of ['a', 'b', 'c', 'd', 'e']) {
        await scimProvision(workspace, secret, oktaUser(`${letter}@acme.com`, letter.toUpperCase(), 'Test'));
    }

    (await scimCall('GET', scimUrl(workspace, '/Users?startIndex=2&count=2'), secret))
        .assertOk()
        .assertJsonPath('totalResults', 5)
        .assertJsonPath('itemsPerPage', 2)
        .assertJsonPath('startIndex', 2)
        .assertJsonPath('Resources.0.userName', 'b@acme.com')
        .assertJsonPath('Resources.1.userName', 'c@acme.com');
    (await scimCall('GET', scimUrl(workspace, '/Users?count=0'), secret)).assertJsonPath('totalResults', 5).assertJsonPath('Resources', []);
    (await scimCall('GET', scimUrl(workspace, '/Users?startIndex=5&count=10'), secret)).assertJsonPath('itemsPerPage', 1);
    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('userName sw "a" or userName sw "b"') + '&startIndex=2&count=1'), secret))
        .assertJsonPath('totalResults', 2)
        .assertJsonPath('Resources.0.userName', 'b@acme.com');
});

test('users can be found by their work email, and only asked-for attributes come back', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    await scimProvision(workspace, secret, oktaUser('grace@acme.com', 'Grace', 'Tester'));

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('emails[type eq "work"].value eq "Ada@acme.com"')), secret))
        .assertJsonPath('totalResults', 1)
        .assertJsonPath('Resources.0.id', id);
    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('emails[type eq "work" and value co "grace"]')), secret)).assertJsonPath('totalResults', 1);

    const only = (await scimCall('GET', scimUrl(workspace, `/Users/${id}?attributes=userName,name.givenName`), secret)).assertOk();
    expect(canonical(Object.keys(only.json() as Json))).toStrictEqual(canonical(['schemas', 'id', 'userName', 'name']));
    const without = (await scimCall('GET', scimUrl(workspace, `/Users/${id}?excludedAttributes=groups,meta`), secret)).assertOk();
    expect(without.json()).not.toHaveProperty(['groups']);
    expect(without.json()).not.toHaveProperty(['meta']);
    expect(without.json()).toHaveProperty(['userName']);
});

test('bad filters and bodies are SCIM errors', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());

    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('userName equals "x"')), secret))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidFilter');
    (await scimCall('GET', scimUrl(workspace, '/Users?filter=' + encodeURIComponent('userName eq "x')), secret))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidFilter');

    (await call('POST', scimUrl(workspace, '/Users'), {}, {}, {}, { HTTP_AUTHORIZATION: `Bearer ${secret}`, CONTENT_TYPE: 'application/scim+json' }, 'not json'))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidSyntax');
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'move', path: 'active' })))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidSyntax');
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'remove' })))
        .assertStatus(400)
        .assertJsonPath('scimType', 'noTarget');
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, { schemas: [Scim.PATCH] })).assertStatus(400);
    (await scimCall('GET', scimUrl(workspace, '/Users/not-a-uuid'), secret)).assertNotFound();
    (await scimCall('GET', scimUrl(workspace, '/Users/' + Str.uuid()), secret)).assertNotFound().assertJsonPath('status', '404');
});

test('another workspace’s users are out of reach', async () => {
    const workspace = await scimWorkspace();
    const other = await scimWorkspace(Plan.Business, 'other.com');
    const id = await scimProvision(other, await scimSecret(other), oktaUser('ada@other.com'));

    (await scimCall('GET', scimUrl(workspace, `/Users/${id}`), await scimSecret(workspace))).assertNotFound();
    (await scimCall('GET', scimUrl(workspace, '/Users'), await scimSecret(workspace))).assertJsonPath('totalResults', 0);
});

test('groups are made, found, changed and deleted', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const ada = await scimProvision(workspace, secret, oktaUser());
    const grace = await scimProvision(workspace, secret, oktaUser('grace@acme.com', 'Grace', 'Tester'));
    const alan = await scimProvision(workspace, secret, oktaUser('alan@acme.com', 'Alan', 'Sample'));

    const created = (
        await scimCall('POST', scimUrl(workspace, '/Groups'), secret, {
            schemas: [Scim.GROUP],
            displayName: 'Engineering',
            externalId: 'grp-1',
            members: [{ value: ada, display: 'ada@acme.com' }],
        })
    )
        .assertCreated()
        .assertJsonPath('displayName', 'Engineering')
        .assertJsonPath('members.0.value', ada)
        .assertJsonPath('meta.resourceType', 'Group');
    const id = created.json('id') as string;

    (await scimCall('GET', scimUrl(workspace, '/Groups?filter=' + encodeURIComponent('displayName eq "engineering"')), secret))
        .assertJsonPath('totalResults', 1)
        .assertJsonPath('Resources.0.id', id);
    (await scimCall('GET', scimUrl(workspace, '/Groups?excludedAttributes=members'), secret)).assertJsonPath('totalResults', 1).assertJsonMissingPath('Resources.0.members');
    (await scimCall('GET', scimUrl(workspace, `/Users/${ada}`), secret)).assertJsonPath('groups.0.display', 'Engineering');

    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${id}`), secret, scimPatch({ op: 'add', path: 'members', value: [{ value: grace }, { value: alan }] }))).assertOk();
    expect(await (await ScimGroup.query().sole()).members().count()).toBe(3);

    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${id}`), secret, scimPatch({ op: 'remove', path: `members[value eq "${grace}"]` }))).assertOk();
    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${id}`), secret, scimPatch({ op: 'Remove', path: 'members', value: [{ value: alan }] }))).assertOk();
    expect(await (await ScimGroup.query().sole()).members().pluck('uuid')).toStrictEqual([ada]);

    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${id}`), secret, scimPatch({ op: 'replace', value: { id, displayName: 'Platform' } })))
        .assertOk()
        .assertJsonPath('displayName', 'Platform')
        .assertJsonPath('id', id);

    (await scimCall('PUT', scimUrl(workspace, `/Groups/${id}`), secret, { schemas: [Scim.GROUP], displayName: 'Platform' })).assertOk().assertJsonCount(1, 'members');
    (await scimCall('PUT', scimUrl(workspace, `/Groups/${id}`), secret, { schemas: [Scim.GROUP], displayName: 'Platform', members: [{ value: grace }] }))
        .assertOk()
        .assertJsonPath('members.0.value', grace)
        .assertJsonCount(1, 'members');

    (await scimCall('GET', scimUrl(workspace, '/Groups?filter=' + encodeURIComponent(`id eq "${id}" and members[value eq "${grace}"]`) + '&excludedAttributes=members'), secret))
        .assertJsonPath('totalResults', 1)
        .assertJsonMissingPath('Resources.0.members');

    (await scimCall('DELETE', scimUrl(workspace, `/Groups/${id}`), secret)).assertNoContent();
    (await scimCall('GET', scimUrl(workspace, `/Groups/${id}`), secret)).assertNotFound();

    const actions = [...new Set(await Activity.query().where('action', 'like', 'scim.group_%').pluck<string>('action'))];
    expect(canonical(actions)).toStrictEqual(canonical(['scim.group_create', 'scim.group_members', 'scim.group_rename', 'scim.group_delete']));
});

test('group names are unique, and members have to be provisioned', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Admins' })).assertCreated();

    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'ADMINS' }))
        .assertStatus(409)
        .assertJsonPath('scimType', 'uniqueness');
    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Ops', members: [{ value: String(Str.uuid()) }] }))
        .assertStatus(400)
        .assertJsonPath('scimType', 'invalidValue');
    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP] })).assertStatus(400);
});

test('groups decide roles through the mappings, never the owner’s', async () => {
    const workspace = await scimWorkspace();
    await (await ownerOf(workspace)).forceFill({ email: 'boss@acme.com' }).save();
    const secret = await scimSecret(workspace);
    const seen: string[][] = [];
    ScimRoles.fake(async (w, names) => {
        seen.push(names);

        if (names.includes('Admins')) return roleChoice(w, 'admin');
        if (names.includes('Auditors')) return roleChoice(w, 'viewer');
        return null;
    });

    const ada = await scimProvision(workspace, secret, oktaUser());
    const boss = await scimProvision(workspace, secret, oktaUser('boss@acme.com', 'The', 'Boss'));
    const adaUser = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Member);

    const admins = (
        await scimCall('POST', scimUrl(workspace, '/Groups'), secret, {
            schemas: [Scim.GROUP],
            displayName: 'Admins',
            members: [{ value: ada }, { value: boss }],
        })
    )
        .assertCreated()
        .json('id') as string;

    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Admin);
    expect(await workspace.roleOf(await ownerOf(workspace))).toBe(WorkspaceRole.Owner);
    expect(seen).toContainEqual(['Admins']);
    const change = await Activity.query().where('action', 'member.role').sole();
    matchArray(change.meta, { via: 'scim', role: 'Admin', groups: ['Admins'] });
    expect(await ActivityLine.sentence(change)).toBe('Okta (SCIM) gave Ada Example the Admin role');

    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Auditors', members: [{ value: ada }] })).assertCreated();
    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${admins}`), secret, scimPatch({ op: 'remove', path: `members[value eq "${ada}"]` }))).assertOk();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Viewer);

    const auditors = (await ScimGroup.query().where('display_name', 'Auditors').sole()).uuid;
    (await scimCall('DELETE', scimUrl(workspace, `/Groups/${auditors}`), secret)).assertNoContent();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Viewer);

    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${admins}`), secret, scimPatch({ op: 'add', path: 'members', value: [{ value: ada }] }))).assertOk();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${ada}`), secret, scimPatch({ op: 'replace', path: 'active', value: false }))).assertOk();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${ada}`), secret, scimPatch({ op: 'replace', path: 'active', value: true }))).assertOk();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Admin);
});

test('groups pushed over SCIM take the roles mapped in single sign-on settings, with no fakes', async () => {
    ScimRoles.fake(null);
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'Platform admins', role: 'admin', custom_role_id: null });

    expect(await ScimRoles.for(workspace, ['Nobody mapped'])).toBeNull();

    const ada = await scimProvision(workspace, secret, oktaUser());
    const adaUser = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Member);

    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Platform admins', members: [{ value: ada }] })).assertCreated();
    expect(await workspace.roleOf(adaUser)).toBe(WorkspaceRole.Admin);
});

function scimSettings(workspace: Workspace, path: string): string {
    return workspace.url(path);
}

test('managers make a token, shown once, and revoke it', async () => {
    const workspace = await scimWorkspace();

    const response = (await actingAs(await ownerOf(workspace)).postJson(scimSettings(workspace, '/settings/scim/tokens'), { name: 'Okta' })).assertCreated();
    const secret = response.json('secret') as string;
    const token = await WorkspaceScimToken.query().sole();

    expect(secret.startsWith('scim_')).toBe(true);
    expect(token.token_hash).toBe(crypto.createHash('sha256').update(secret).digest('hex'));
    expect(token.created_by).toBe(workspace.owner_id);
    expect(response.json('baseUrl')).toBe(Scim.baseUrl(workspace));
    expect((await Activity.query().where('action', 'scim.token_create').sole()).subject).toBe('Okta');
    (await scimCall('GET', scimUrl(workspace, '/Users'), secret)).assertOk();

    (await actingAs(await ownerOf(workspace)).delete(scimSettings(workspace, `/settings/scim/tokens/${token.id}`))).assertRedirect();

    expect((await token.fresh())!.revoked_at).not.toBeNull();
    expect(await Activity.query().where('action', 'scim.token_revoke').exists()).toBe(true);
    (await scimCall('GET', scimUrl(workspace, '/Users'), secret)).assertUnauthorized();
});

test('tokens are on every plan, and for people who manage members', async () => {
    const essential = await scimWorkspace(Plan.Essential, 'essential.com');
    (await actingAs(await ownerOf(essential)).postJson(scimSettings(essential, '/settings/scim/tokens'), { name: 'Okta' })).assertCreated();

    const workspace = await scimWorkspace(Plan.Business, 'business.com');
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });
    (await actingAs(member).postJson(scimSettings(workspace, '/settings/scim/tokens'), { name: 'Okta' })).assertForbidden();
    const [token] = await WorkspaceScimToken.issue(workspace, await ownerOf(workspace), 'Okta');
    (await actingAs(member).delete(scimSettings(workspace, `/settings/scim/tokens/${token.id}`))).assertForbidden();

    const other = await scimWorkspace(Plan.Business, 'other.com');
    (await actingAs(await ownerOf(other)).delete(scimSettings(other, `/settings/scim/tokens/${token.id}`))).assertNotFound();

    expect(await WorkspaceScimToken.query().scope('active').count()).toBe(2);
});

test('the provisioning role is set with the same choices as invites', async () => {
    const workspace = await scimWorkspace();

    (await actingAs(await ownerOf(workspace)).put(scimSettings(workspace, '/settings/scim/role'), { role: 'viewer' })).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.scim_default_role).toBe('viewer');
    expect((await Activity.query().where('action', 'scim.default_role').sole()).meta!.role).toBe('Viewer');

    (await actingAs(await ownerOf(workspace)).put(scimSettings(workspace, '/settings/scim/role'), { role: 'owner' })).assertSessionHasErrors('role');
    (await actingAs(await ownerOf(workspace)).put(scimSettings(workspace, '/settings/scim/role'), { role: 'custom:999' })).assertSessionHasErrors('role');
});

test('the provisioning role can’t have more access than whoever sets it', async () => {
    const workspace = await scimWorkspace();
    const people = (await workspace.customRoles().create({ name: 'People', permissions: ['manage-members'] })) as WorkspaceCustomRole;
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam.id, { role: WorkspaceRole.Viewer, custom_role_id: people.id });

    (await actingAs(sam).put(scimSettings(workspace, '/settings/scim/role'), { role: 'admin' })).assertSessionHasErrors('role');
    (await actingAs(sam).put(scimSettings(workspace, '/settings/scim/role'), { role: 'viewer' })).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.scim_default_role).toBe('viewer');
});

test('the Members page shows provisioning and who it manages', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    await scimProvision(workspace, secret, oktaUser());

    (await actingAs(await ownerOf(workspace)).get(scimSettings(workspace, '/settings/members')))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('scim.available', true)
                .where('scim.baseUrl', Scim.baseUrl(workspace))
                .where('scim.defaultRole', 'member')
                .where('scim.verifiedDomains', ['acme.com'])
                .where('scim.users', 1)
                .has('scim.tokens', 1)
                .where('scim.tokens.0.name', 'Okta')
                .where('scim.events.0.text', 'Okta (SCIM) added Ada Example to the workspace as Member')
                .where(
                    'members',
                    (members: Json[]) => members.find((m) => m.email === 'ada@acme.com')?.scim === true && members.find((m) => m.role === 'owner')?.scim === false,
                ),
        );

    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });
    (await actingAs(member).get(scimSettings(workspace, '/settings/members'))).assertInertia((page) => page.where('scim', null));
});

test('required attributes can’t be removed', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    const group = (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Ops' })).json('id') as string;

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'remove', path: 'userName' })))
        .assertStatus(400)
        .assertJsonPath('scimType', 'mutability');
    (await scimCall('PATCH', scimUrl(workspace, `/Groups/${group}`), secret, scimPatch({ op: 'remove', path: 'displayName' })))
        .assertStatus(400)
        .assertJsonPath('scimType', 'mutability');
});

test('searches can be POSTed to .search', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, oktaUser());
    await scimProvision(workspace, secret, oktaUser('grace@acme.com', 'Grace', 'Tester'));

    const found = (
        await scimCall('POST', scimUrl(workspace, '/Users/.search'), secret, {
            schemas: ['urn:ietf:params:scim:api:messages:2.0:SearchRequest'],
            filter: 'userName eq "ada@acme.com"',
            attributes: ['userName'],
        })
    )
        .assertOk()
        .assertJsonPath('totalResults', 1)
        .assertJsonPath('Resources.0.id', id);
    expect(canonical(Object.keys(found.json('Resources.0') as Json))).toStrictEqual(canonical(['schemas', 'id', 'userName']));
    (await scimCall('POST', scimUrl(workspace, '/Groups/.search'), secret, { startIndex: 1, count: 10 })).assertOk().assertJsonPath('totalResults', 0);
});

test('extension attributes are selected, excluded and removed one by one or whole', async () => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const id = await scimProvision(workspace, secret, { ...oktaUser(), [Scim.ENTERPRISE_USER]: { department: 'Engines', division: 'R&D' } });
    const url = (query: string) => scimUrl(workspace, `/Users/${id}?` + query);

    expect(((await scimCall('GET', url('excludedAttributes=' + encodeURIComponent(Scim.ENTERPRISE_USER + ':division')), secret)).json() as Json)[Scim.ENTERPRISE_USER]).toStrictEqual({
        department: 'Engines',
    });
    expect(((await scimCall('GET', url('attributes=' + encodeURIComponent(Scim.ENTERPRISE_USER + ':division')), secret)).json() as Json)[Scim.ENTERPRISE_USER]).toStrictEqual({
        division: 'R&D',
    });
    expect((await scimCall('GET', url('attributes=name.givenName'), secret)).json('name')).toStrictEqual({ givenName: 'Ada' });

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'remove', path: Scim.ENTERPRISE_USER }))).assertOk().assertJsonMissingPath('schemas.1');
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimPatch({ op: 'remove', path: 'emails' }))).assertOk().assertJsonMissingPath('emails');
});

/**
 * Hal holds a custom role that manages members and nothing else. Ada is an Admin.
 *
 * Upstream makes this workspace on Essential, since every plan has SCIM and custom roles there.
 * Here only Business has them until the plans change is ported, and the plan is not what these
 * tests are about.
 */
async function scimPeopleWorkspace(): Promise<[Workspace, User, User]> {
    const workspace = await scimWorkspace(Plan.Business);
    const people = (await workspace.customRoles().create({ name: 'People', permissions: ['manage-members'] })) as WorkspaceCustomRole;
    const hal = await UserFactory.new().create({ email: 'hal@contractor.io' });
    await workspace.members().attach(hal.id, { role: 'viewer', custom_role_id: people.id });
    const ada = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(ada.id, { role: 'admin' });
    await workspace.refresh();

    return [workspace, hal, ada];
}

function scimActive(active: boolean): Json {
    return scimPatch({ op: 'replace', path: 'active', value: active });
}

test('a token can’t be made by someone who couldn’t give the provisioning role themselves', async () => {
    const [workspace, hal] = await scimPeopleWorkspace();
    expect(workspace.scim_default_role).toBe('member');

    (await actingAs(hal).postJson(scimSettings(workspace, '/settings/scim/tokens'), { name: 'Directory' }))
        .assertStatus(422)
        .assertJsonPath(
            'errors.name.0',
            'People provisioned with SCIM join as Member, which has more access than your role. Pick a lower provisioning role first, or ask someone with that access to make the token.',
        );
    expect(await WorkspaceScimToken.forWorkspace(workspace).exists()).toBe(false);

    await workspace.forceFill({ scim_default_role: 'viewer' }).save();
    (await actingAs(hal).postJson(scimSettings(workspace, '/settings/scim/tokens'), { name: 'Directory' })).assertCreated();
    expect(((await WorkspaceScimToken.forWorkspace(workspace).sole()) as WorkspaceScimToken).ceiling).toStrictEqual(['manage-members']);
});

test('a token never brings anyone in with more access than its maker has', async () => {
    const [workspace, hal] = await scimPeopleWorkspace();
    await workspace.forceFill({ scim_default_role: 'viewer' }).save();
    const secret = (await WorkspaceScimToken.issue(workspace, hal, 'Directory'))[1];
    // Someone with more access raises the provisioning role after the token was made.
    await workspace.forceFill({ scim_default_role: 'member' }).save();

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser('new@acme.com', 'New', 'Person')))
        .assertStatus(403)
        .assertJsonPath('detail', 'This SCIM token can’t add people as Member: whoever made it has less access than that. Ask someone with that access to make a new token.');
    expect(await User.query().where('email', 'new@acme.com').exists()).toBe(false);
    expect(await ScimUser.forWorkspace(workspace).exists()).toBe(false);

    // Hal leaves through the token and comes back: never as more than the role Hal could give.
    const id = await scimProvision(workspace, secret, oktaUser(hal.email, 'Hal', 'Nine'));
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(false))).assertOk();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(true))).assertStatus(403);
    expect(await workspace.hasMember(hal)).toBe(false);

    await workspace.forceFill({ scim_default_role: 'viewer' }).save();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(true))).assertOk();
    expect(await workspace.roleOf(hal)).toBe(WorkspaceRole.Viewer);
    expect(await workspace.customRoleOf(hal)).toBeNull();
});

test('a token can’t remove or demote someone with access its maker lacks', async () => {
    const [workspace, hal, ada] = await scimPeopleWorkspace();
    await workspace.forceFill({ scim_default_role: 'viewer' }).save();
    const secret = (await WorkspaceScimToken.issue(workspace, hal, 'Directory'))[1];
    // Upstream maps the groups in single sign-on's role mappings, which are not ported yet.
    ScimRoles.fake(async (w, names) => {
        if (names.includes('Admins')) return roleChoice(w, 'admin');
        if (names.includes('Auditors')) return roleChoice(w, 'viewer');

        return null;
    });

    const id = await scimProvision(workspace, secret, oktaUser(ada.email));
    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Admin);

    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(false)))
        .assertStatus(403)
        .assertJsonPath('detail', 'This SCIM token can’t remove ada@acme.com: whoever made it has less access than that. Ask someone with that access to make a new token.');
    (await scimCall('DELETE', scimUrl(workspace, `/Users/${id}`), secret)).assertStatus(403);
    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Auditors', members: [{ value: id }] })).assertStatus(403);

    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Admin);
    expect(((await ScimUser.forWorkspace(workspace).sole()) as ScimUser).active).toBe(true);
    expect(await ScimGroup.forWorkspace(workspace).exists()).toBe(false);

    // Nor can it lift anyone to a role its maker couldn't give.
    const added = await scimProvision(workspace, secret, oktaUser('new@acme.com', 'New', 'Person'));
    const newUser = (await User.query().where('email', 'new@acme.com').sole()) as User;
    (await scimCall('POST', scimUrl(workspace, '/Groups'), secret, { schemas: [Scim.GROUP], displayName: 'Admins', members: [{ value: added }] })).assertStatus(403);
    expect(await workspace.roleOf(newUser)).toBe(WorkspaceRole.Viewer);

    // The owner's token does all of it.
    const owners = await scimSecret(workspace);
    (await scimCall('POST', scimUrl(workspace, '/Groups'), owners, { schemas: [Scim.GROUP], displayName: 'Admins', members: [{ value: added }] })).assertCreated();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), owners, scimActive(false))).assertOk();
    expect(await workspace.roleOf(newUser)).toBe(WorkspaceRole.Admin);
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('a token follows its maker down, and outlives them only if they made it as an Admin', async () => {
    const [workspace, hal, ada] = await scimPeopleWorkspace();
    await workspace.forceFill({ scim_default_role: 'viewer' }).save();
    const adas = (await WorkspaceScimToken.issue(workspace, ada, 'Okta'))[1];
    const hals = (await WorkspaceScimToken.issue(workspace, hal, 'Directory'))[1];
    const zed = await UserFactory.new().create({ email: 'zed@acme.com' });
    await workspace.members().attach(zed.id, { role: 'admin' });
    const id = await scimProvision(workspace, adas, oktaUser(zed.email, 'Zed', 'Zed'));

    // Ada is made a Viewer: her token can no longer touch an Admin.
    await workspace.members().updateExistingPivot(ada.id, { role: 'viewer' });
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), adas, scimActive(false))).assertStatus(403);

    // Ada is an Admin again and then leaves: the token she made as an Admin keeps the directory in step.
    await workspace.members().updateExistingPivot(ada.id, { role: 'admin' });
    await workspace.members().detach(ada.id);
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), adas, scimActive(false))).assertOk();
    expect(await workspace.hasMember(zed)).toBe(false);

    // Hal leaves: the token Hal made with less than that stops changing who is here.
    const people = (await workspace.customRoles().sole()) as WorkspaceCustomRole;
    const kim = await UserFactory.new().create({ email: 'kim@acme.com' });
    await workspace.members().attach(kim.id, { role: 'viewer', custom_role_id: people.id });
    const kimId = await scimProvision(workspace, hals, oktaUser(kim.email, 'Kim', 'Kim'));
    await workspace.members().detach(hal.id);
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${kimId}`), hals, scimActive(false))).assertStatus(403);
    expect(await workspace.hasMember(kim)).toBe(true);
});

test('a token made before ceilings were stored goes by what its maker has now', async () => {
    const [workspace, hal, ada] = await scimPeopleWorkspace();
    let [token, secret] = await WorkspaceScimToken.issue(workspace, hal, 'Old');
    await token.forceFill({ ceiling: null }).save();

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser('new@acme.com', 'New', 'Person'))).assertStatus(403);
    const id = await scimProvision(workspace, secret, oktaUser(ada.email));
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(false))).assertStatus(403);
    expect(await workspace.roleOf(ada)).toBe(WorkspaceRole.Admin);

    [token, secret] = await WorkspaceScimToken.issue(workspace, await ownerOf(workspace), 'Old');
    await token.forceFill({ ceiling: null }).save();
    (await scimCall('PATCH', scimUrl(workspace, `/Users/${id}`), secret, scimActive(false))).assertOk();
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('provisioning an address whose account never confirmed it removes every way in to that account first', async () => {
    config({ 'serveros.coming_soon': false });
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const elsewhere = await WorkspaceFactory.new().create();
    const early = await UserFactory.new().unverified().create({ email: 'newhire@acme.com', password: 'correct horse battery staple' });
    await early.socialAccounts().create({ provider: 'github', provider_id: 'gh-mallory', email: 'mallory@evil.example' });
    await elsewhere.members().attach(early, { role: 'admin' });
    const [key] = await McpToken.issueKey(elsewhere, early, 'Planted', ['read']);

    // Whoever made it is signed in when the directory provisions the address.
    await post('/login', { email: 'newhire@acme.com', password: 'correct horse battery staple' });
    await assertAuthenticatedAs(early);
    const browser = { ...testSession().all() };
    Auth.guard('web').forgetUser();
    testSession().flush();

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser('newhire@acme.com', 'New', 'Hire'))).assertCreated();

    await early.refresh();
    expect(await workspace.hasMember(early)).toBe(true);
    expect(early.email_verified_at).not.toBeNull();
    expect(early.password_set_at).toBeNull();
    expect(await early.socialAccounts().count()).toBe(0);
    expect((await key.fresh())!.revoked_at).not.toBeNull();
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'scim.account_reclaimed').exists()).toBe(true);
    expect(ActivityLine.describe(new Activity({ action: 'scim.account_reclaimed', meta: {} }), true).verb).toBe('removed every sign-in method from');

    // The password no longer works, and the session from before can't move the account to another address.
    await post('/login', { email: 'newhire@acme.com', password: 'correct horse battery staple' });
    await assertGuest();
    for (const [name, value] of Object.entries(browser)) testSession().put(name, value);
    Auth.guard('web').forgetUser();
    (await patch('/settings/profile', { name: 'x', email: 'someone@elsewhere.example', current_password: 'correct horse battery staple' })).assertRedirect();
    await assertGuest();
    expect((await early.fresh())!.email).toBe('newhire@acme.com');
});

test.each(['outside the verified domains', 'an install admin'])('an unconfirmed account that SCIM can’t speak for is a conflict, not a member (%s)', async (scenario) => {
    const workspace = await scimWorkspace();
    const secret = await scimSecret(workspace);
    const email = scenario === 'outside the verified domains' ? 'contractor@elsewhere.example' : 'boss@acme.com';
    const existing = await UserFactory.new().unverified().create({ email });
    if (scenario === 'an install admin') {
        await existing.forceFill({ is_admin: true }).save();
    } else {
        // Already a member, so the domain rule alone would let the address through.
        await workspace.members().attach(existing, { role: 'viewer' });
    }

    (await scimCall('POST', scimUrl(workspace, '/Users'), secret, oktaUser(email))).assertStatus(409).assertJsonPath('scimType', 'uniqueness');

    const fresh = (await existing.fresh())!;
    expect(await ScimUser.forWorkspace(workspace).count()).toBe(0);
    expect(fresh.email_verified_at).toBeNull();
    expect(fresh.sessions_ended_at).toBeNull();
    expect((await workspace.roleOf(existing)) ?? null).toBe(scenario === 'an install admin' ? null : WorkspaceRole.Viewer);
});

test('provisioning a confirmed account leaves its sign-in methods alone', async () => {
    const workspace = await scimWorkspace();
    const existing = await UserFactory.new().create({ email: 'ada@acme.com' });
    await existing.socialAccounts().create({ provider: 'github', provider_id: 'gh-ada', email: 'ada@acme.com' });

    (await scimCall('POST', scimUrl(workspace, '/Users'), await scimSecret(workspace), oktaUser())).assertCreated();

    const fresh = (await existing.fresh())!;
    expect(await workspace.hasMember(existing)).toBe(true);
    expect(fresh.password_set_at).not.toBeNull();
    expect(await existing.socialAccounts().count()).toBe(1);
    expect(fresh.sessions_ended_at).toBeNull();
});
