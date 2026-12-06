/** tests/Feature/Sso/SsoLinkTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Google2FA } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { SsoSession } from '@/server/sso/SsoSession';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AccountEventLine } from '@/server/support/Audit/AccountEventLine';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, getJson, matchArray, pestTest, post, postJson, put, testSession, travel, type TestResponse } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    SSO_ISSUER,
    type SsoKeyPair,
    ssoConnection,
    ssoFakeOidc,
    ssoHost,
    ssoOidcSignIn,
    ssoRoot,
    ssoSamlKeys,
    ssoSamlPost,
    ssoSamlResponse,
    ssoSamlStart,
    ssoWorkspace,
    time,
} from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

const session = <T = unknown>(key: string): T => testSession().get<T>(key, null as T);

async function linkOwner(workspace: Workspace): Promise<User> {
    const owner = await ownerOf(workspace);
    await owner.forceFill({ email: 'boss@acme.com' }).save();

    return owner.refresh();
}

function linkOwnerSignIn(workspace: Workspace, claims: Record<string, unknown> = {}): Promise<TestResponse> {
    return ssoOidcSignIn(workspace, { sub: 'idp-boss', email: 'boss@acme.com', ...claims });
}

test('an IdP asserting the owner’s email doesn’t sign in as the owner: it asks for the account first', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);

    (await linkOwnerSignIn(workspace)).assertRedirect(ssoRoot('/sso/link'));

    await assertGuest();
    expect(await SsoIdentity.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'sso.identity_link').exists()).toBe(false);

    (await get(ssoRoot('/sso/link')))
        .assertOk()
        .assertInertia((page) =>
            page.component('auth/SsoLink').where('email', 'boss@acme.com').where('workspace', workspace.name).where('connection', 'Acme IdP').where('stage', 'password'),
        );
    expect((await owner.fresh())!.two_factor_confirmed_at).toBeNull();
});

pestTest(
    'any way in of its own means the account is proved first',
    {
        'a password': [(user: User) => user.forceFill({ password_set_at: now() }).save()],
        'two-factor': [(user: User) => user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save()],
        'a passkey': [(user: User) => user.passkeys().forceCreate({ name: 'Laptop', credential_id: 'abc', credential: { x: 1 } })],
        Google: [(user: User) => user.socialAccounts().create({ provider: 'google', provider_id: 'g-1', email: 'ada@acme.com' })],
        'SSO through another connection': [
            async (user: User, other: Workspace) => (await ssoConnection(other)).identities().create({ user_id: user.id, subject: 'elsewhere', email: 'ada@acme.com' }),
        ],
        'a workspace of its own': [(user: User) => WorkspaceFactory.new().create({ owner_id: user.id })],
    },
    async (give: (user: User, other: Workspace) => unknown) => {
        const workspace = await ssoWorkspace();
        const other = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
        const ada = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });
        await give(ada, other);

        (await ssoOidcSignIn(workspace)).assertRedirect(ssoRoot('/sso/link'));

        await assertGuest();
        expect(await SsoIdentity.query().where('connection_id', (await ssoConnection(workspace)).id).count()).toBe(0);
    },
);

test('an account SSO or SCIM made, with no other way in, links straight away', async () => {
    const workspace = await ssoWorkspace();
    const ada = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());

    await assertAuthenticatedAs(ada);
    expect((await SsoIdentity.query().sole()).user_id).toBe(ada.id);
});

test('proving the account with its password links it, signs in through SSO, and is recorded', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    (await linkOwnerSignIn(workspace)).assertRedirect(ssoRoot('/sso/link'));

    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertRedirect(workspace.url());

    await assertAuthenticatedAs(owner);
    const identity = await SsoIdentity.query().sole();
    expect(identity.user_id).toBe(owner.id);
    expect(identity.subject).toBe('idp-boss');
    expect(session(GoogleTeamAccess.VIA)).toBe(SsoSession.VIA);
    expect(session(SsoSession.CONNECTION)).toBe((await ssoConnection(workspace)).id);

    const line = await Activity.query().where('action', 'sso.identity_link').sole();
    expect(line.user_id).toBe(owner.id);
    expect(line.subject).toBe('Acme IdP');
    matchArray(line.meta, { email: 'boss@acme.com', proof: 'password' });
    expect(ActivityLine.describe(line, true).verb).toBe('linked their ServerOS account to');
    const event = await AccountEvent.query().where('user_id', owner.id).where('event', 'sso.linked').sole();
    expect(AccountEventLine.text(event)).toBe(`Linked your account to Acme IdP at ${workspace.name}`);
    await logout();

    (await linkOwnerSignIn(workspace)).assertRedirect(workspace.url());
    await assertAuthenticatedAs(owner);
});

test('a wrong password links nothing, and tries run out', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    await linkOwnerSignIn(workspace);

    for (let attempt = 1; attempt <= 5; attempt++) {
        (await post(ssoRoot('/sso/link'), { password: `guess-${attempt}` })).assertSessionHasErrors({ password: 'That password isn’t right.' });
    }
    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertSessionHasErrors({ password: 'Too many tries. Wait 10 minutes and try again.' });

    await assertGuest();
    expect(await SsoIdentity.query().count()).toBe(0);
    expect(await AccountEvent.query().where('user_id', owner.id).where('event', 'signin.failed').count()).toBe(5);
    await RateLimiter.clear(`sso-link|${owner.id}`);
});

test('with two-factor on, the code comes after the password', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    const google2fa = new Google2FA();
    const secret = google2fa.generateSecretKey();
    await owner.forceFill({ two_factor_secret: encrypt(secret), two_factor_recovery_codes: encrypt(JSON.stringify(['recovery-1'])), two_factor_confirmed_at: now() }).save();
    await linkOwnerSignIn(workspace);

    (await post(ssoRoot('/sso/link/code'), { code: google2fa.getCurrentOtp(secret) })).assertRedirect(ssoRoot('/sso/link'));
    await assertGuest();

    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertRedirect(ssoRoot('/sso/link'));
    await assertGuest();
    (await get(ssoRoot('/sso/link'))).assertInertia((page) => page.where('stage', 'code'));

    (await post(ssoRoot('/sso/link/code'), { code: '000000' })).assertSessionHasErrors('code');
    await assertGuest();

    (await post(ssoRoot('/sso/link/code'), { code: google2fa.getCurrentOtp(secret) })).assertRedirect(workspace.url());
    await assertAuthenticatedAs(owner);
    expect(((await Activity.query().where('action', 'sso.identity_link').sole()).meta as Record<string, unknown>).proof).toBe('password_and_code');
});

test('a recovery code works for the second step, once', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_recovery_codes: encrypt(JSON.stringify(['recovery-1', 'recovery-2'])), two_factor_confirmed_at: now() }).save();
    await linkOwnerSignIn(workspace);
    await post(ssoRoot('/sso/link'), { password: 'password' });

    (await post(ssoRoot('/sso/link/code'), { recovery_code: 'recovery-1' })).assertRedirect(workspace.url());

    await assertAuthenticatedAs(owner);
    expect((await owner.fresh())!.recoveryCodes()).not.toContain('recovery-1');
});

test('a passkey from the link page gets options, and one that doesn’t check out links nothing', async () => {
    const workspace = await ssoWorkspace();
    await linkOwner(workspace);
    await linkOwnerSignIn(workspace);

    (await getJson(ssoRoot('/sso/link/passkey/options'))).assertOk().assertJsonStructure({ options: ['challenge'] });
    expect(typeof session('passkey.verification_options')).toBe('string');

    (
        await postJson(ssoRoot('/sso/link/passkey'), {
            credential: { id: 'x', rawId: 'eA', type: 'public-key', response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } },
        })
    ).assertStatus(422);

    await assertGuest();
    expect(await SsoIdentity.query().count()).toBe(0);
});

test('without a sign-in waiting, the link page sends you to sign in', async () => {
    (await get(ssoRoot('/sso/link'))).assertRedirect(ssoRoot('/login'));
    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertRedirect(ssoRoot('/login'));
    (await getJson(ssoRoot('/sso/link/passkey/options'))).assertStatus(419);

    const workspace = await ssoWorkspace();
    await linkOwner(workspace);
    await linkOwnerSignIn(workspace);
    travel(11).minutes();
    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertRedirect(ssoRoot('/login'));
    await assertGuest();
});

test('SAML sign-ins ask for the account too', async () => {
    const workspace = await ssoWorkspace('saml');
    const owner = await linkOwner(workspace);
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, nameId: 'boss@acme.com', email: 'boss@acme.com' }), relay)).assertRedirect(ssoRoot('/sso/link'));
    await assertGuest();

    (await post(ssoRoot('/sso/link'), { password: 'password' })).assertRedirect(workspace.url());
    await assertAuthenticatedAs(owner);
    expect((await SsoIdentity.query().sole()).subject).toBe('boss@acme.com');
});

test('only the owner can unlink the owner’s SSO sign-in; admins can unlink everyone else', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    const ownerIdentity = await (await ssoConnection(workspace)).identities().create({ user_id: owner.id, subject: 'idp-boss', email: 'boss@acme.com' });
    const ada = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });
    const adaIdentity = await (await ssoConnection(workspace)).identities().create({ user_id: ada.id, subject: 'idp-user-1', email: 'ada@acme.com' });

    (await actingAs(admin).delete(ssoHost(workspace, `/settings/sso/identities/${ownerIdentity.id}`))).assertForbidden();
    expect(await ownerIdentity.fresh()).not.toBeNull();

    (await actingAs(admin).delete(ssoHost(workspace, `/settings/sso/identities/${adaIdentity.id}`))).assertSessionHasNoErrors();
    expect(await adaIdentity.fresh()).toBeNull();

    (await actingAs(owner).delete(ssoHost(workspace, `/settings/sso/identities/${ownerIdentity.id}`))).assertSessionHasNoErrors();
    expect(await ownerIdentity.fresh()).toBeNull();
});

test('the settings page lists linked people by email and last use, never the IdP’s subject', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    await (await ssoConnection(workspace)).identities().create({ user_id: owner.id, subject: 'secret-subject-1', email: 'boss@acme.com', last_login_at: now() });

    const page = (await actingAs(admin).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).inertiaPage();
    const identity = (page.props as { sso: { connections: { identities: Record<string, unknown>[] }[] } }).sso.connections[0].identities[0];

    expect(JSON.stringify(page)).not.toContain('secret-subject-1');
    expect(Object.keys(identity).sort()).toEqual(['id', 'name', 'email', 'lastLoginAt', 'canUnlink'].sort());
    expect(identity.canUnlink).toBe(false);
});

test('trusting a new IdP certificate unlinks the accounts that have their own way in, so they prove them again', async () => {
    const workspace = await ssoWorkspace('saml');
    const owner = await linkOwner(workspace);
    const connection = await ssoConnection(workspace);
    await connection.identities().create({ user_id: owner.id, subject: 'boss@acme.com', email: 'boss@acme.com' });
    const made = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });
    await connection.identities().create({ user_id: made.id, subject: 'ada@acme.com', email: 'ada@acme.com' });

    const pem = (pairs: SsoKeyPair[]): string => pairs.map((pair) => pair.cert).join('\n');
    (await actingAs(owner).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { idp_certificates: pem([ssoSamlKeys()]) })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(2);

    (await actingAs(owner).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { idp_certificates: pem([ssoSamlKeys(), ssoSamlKeys('mallory')]) })).assertSessionHasNoErrors();

    expect(await connection.identities().pluck('user_id')).toEqual([made.id]);
    expect((await Activity.query().where('action', 'sso.identities_reset').sole()).meta).toEqual({ count: 1 });
});

test('another OIDC issuer unlinks them too', async () => {
    const workspace = await ssoWorkspace();
    const owner = await linkOwner(workspace);
    const connection = await ssoConnection(workspace);
    await connection.identities().create({ user_id: owner.id, subject: 'idp-boss', email: 'boss@acme.com' });
    await connection.forceFill({ issuer: 'https://old-idp.example.com' }).save();

    (await actingAs(owner).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { issuer: SSO_ISSUER })).assertSessionHasNoErrors();

    expect(await connection.identities().count()).toBe(0);
});

test('emptying the certificates first and adding one later still unlinks, and the new key doesn’t sign in as the owner', async () => {
    const workspace = await ssoWorkspace('saml');
    const owner = await linkOwner(workspace);
    const admin = await UserFactory.new().create({ email: 'admin@acme.com' });
    await workspace.members().attach(admin.id, { role: 'admin' });
    const connection = await ssoConnection(workspace);
    await connection.identities().create({ user_id: owner.id, subject: 'boss@acme.com', email: 'boss@acme.com' });
    const made = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });
    await connection.identities().create({ user_id: made.id, subject: 'ada@acme.com', email: 'ada@acme.com' });
    const url = ssoHost(workspace, `/settings/sso/${connection.uid}`);

    (await actingAs(admin).put(url, { idp_certificates: '' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(2);
    expect((await connection.refresh()).proved_trust).toHaveLength(2);

    (await actingAs(admin).put(url, { idp_certificates: ssoSamlKeys('mallory').cert })).assertSessionHasNoErrors();
    expect(await connection.identities().pluck('user_id')).toEqual([made.id]);
    expect((await Activity.query().where('action', 'sso.identities_reset').sole()).meta).toEqual({ count: 1 });

    await logout();
    testSession().flush();
    const [requestId, relay] = await ssoSamlStart(workspace);
    await ssoSamlPost(
        await connection.refresh(),
        ssoSamlResponse(connection, {
            inResponseTo: requestId,
            keys: ssoSamlKeys('mallory'),
            nameId: 'boss@acme.com',
            email: 'boss@acme.com',
        }),
        relay,
    );
    await assertGuest();
});

test('a certificate taken out and put back later is new trust again', async () => {
    const workspace = await ssoWorkspace('saml');
    const owner = await linkOwner(workspace);
    const connection = await ssoConnection(workspace);
    const url = ssoHost(workspace, `/settings/sso/${connection.uid}`);
    const pem = (...names: string[]): string => names.map((name) => ssoSamlKeys(name).cert).join('\n');
    actingAs(owner);

    (await put(url, { idp_certificates: pem('idp', 'old') })).assertSessionHasNoErrors();
    (await put(url, { idp_certificates: pem('idp') })).assertSessionHasNoErrors();
    await connection.identities().create({ user_id: owner.id, subject: 'boss@acme.com', email: 'boss@acme.com' });

    (await put(url, { idp_certificates: pem('idp', 'old') })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(0);
});

test('emptying the entity ID or the issuer first is no way round either, and another client unlinks too', async () => {
    let workspace = await ssoWorkspace('saml');
    let owner = await linkOwner(workspace);
    let connection = await ssoConnection(workspace);
    await connection.identities().create({ user_id: owner.id, subject: 'boss@acme.com', email: 'boss@acme.com' });
    let url = ssoHost(workspace, `/settings/sso/${connection.uid}`);
    actingAs(owner);

    (await put(url, { idp_entity_id: '' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(1);
    (await put(url, { idp_entity_id: 'https://other-idp.example.com/metadata' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(0);

    workspace = await ssoWorkspace('oidc', {}, undefined, 'beta.com');
    owner = await ownerOf(workspace);
    connection = await ssoConnection(workspace);
    await connection.forceFill({ issuer: 'https://old-idp.example.com' }).save();
    await connection.identities().create({ user_id: owner.id, subject: 'idp-boss', email: owner.email });
    url = ssoHost(workspace, `/settings/sso/${connection.uid}`);
    actingAs(owner);

    (await put(url, { issuer: '' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(1);
    (await put(url, { issuer: SSO_ISSUER })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(0);

    await connection.identities().create({ user_id: owner.id, subject: 'idp-boss', email: owner.email });
    (await put(url, { client_secret: 'a-new-secret' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(1);
    (await put(url, { client_id: 'another-client' })).assertSessionHasNoErrors();
    expect(await connection.identities().count()).toBe(0);
});
