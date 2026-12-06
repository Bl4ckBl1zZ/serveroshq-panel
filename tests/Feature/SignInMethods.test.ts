/** tests/Feature/SignInMethodsTest.php */
import { expect, test } from 'vitest';
import { ResetUserPassword } from '@/server/actions/Fortify/ResetUserPassword';
import { Auth } from '@/server/auth';
import { Password } from '@/server/auth/passwords';
import { route } from '@/server/http/router';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { AccountEvent } from '@/server/models/AccountEvent';
import { McpToken } from '@/server/models/McpToken';
import { Scopes } from '@/server/mcp/Scopes';
import type { User } from '@/server/models/User';
import { User as ProviderUser } from '@/server/socialite';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SessionCutoff } from '@/server/support/Auth/SessionCutoff';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, authenticatedUser, config, flushSession, get, post, testSession, withHeaders } from '@tests/harness';
import { logout, socialiteDriver } from '@tests/Support/Socialite';

test('adding a passkey or two-factor needs a confirmed email', async () => {
    const user = await UserFactory.new().unverified().create();
    const confirmed = { 'auth.password_confirmed_at': now().getTimestamp() };

    (await actingAs(user).withSession(confirmed).getJson('/user/passkeys/options')).assertForbidden();
    (await actingAs(user).withSession(confirmed).postJson('/user/passkeys')).assertForbidden();
    (await actingAs(user).withSession(confirmed).postJson('/user/two-factor-authentication')).assertForbidden();

    expect((await user.fresh())!.two_factor_secret).toBeNull();
});

test('a confirmed account can still add a passkey', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': now().getTimestamp() }).getJson('/user/passkeys/options')).assertOk();
});

test('resetting the password of an unconfirmed account drops its passkeys and two-factor', async () => {
    const user = await UserFactory.new()
        .unverified()
        .create({
            two_factor_secret: encrypt('secret'),
            two_factor_recovery_codes: encrypt('[]'),
            two_factor_confirmed_at: now(),
        });
    await user.passkeys().create({ name: 'Key', credential_id: 'cred', credential: { publicKey: 'key' } });

    await new ResetUserPassword().reset((await user.fresh())!, {
        password: 'New-Password-1!',
        password_confirmation: 'New-Password-1!',
    });

    await user.refresh();
    expect(await user.passkeys().count()).toBe(0);
    expect(user.two_factor_secret).toBeNull();
    expect(user.two_factor_confirmed_at).toBeNull();
});

test('resetting the password of a confirmed account keeps its passkeys and two-factor', async () => {
    const user = await UserFactory.new().create({
        two_factor_secret: encrypt('secret'),
        two_factor_confirmed_at: now(),
    });
    await user.passkeys().create({ name: 'Key', credential_id: 'cred', credential: { publicKey: 'key' } });

    await new ResetUserPassword().reset((await user.fresh())!, {
        password: 'New-Password-1!',
        password_confirmation: 'New-Password-1!',
    });

    await user.refresh();
    expect(await user.passkeys().count()).toBe(1);
    expect(user.two_factor_secret).not.toBeNull();
});

/** signInMethodsGitHubReturns(): GitHub's callback says it is this account. */
function signInMethodsGitHubReturns(id: string, email: string): void {
    config({ 'services.github.client_id': 'id', 'services.github.client_secret': 'secret' });
    const account = new ProviderUser().setRaw({}).map({ id, name: 'Mallory', nickname: 'mallory', email, avatar: null });
    socialiteDriver('github', { user: () => account });
}

/** An account set up on someone's own confirmed address, then moved to an address they don't own. */
async function signInMethodsMoved(): Promise<User> {
    const account = await UserFactory.new().create({ email: 'mallory@evil.example', password: 'correct horse battery staple' });
    await account.socialAccounts().create({ provider: 'github', provider_id: 'gh-mallory', email: 'mallory@evil.example' });
    (
        await actingAs(account).patch('/settings/profile', {
            name: 'New Hire',
            email: 'newhire@acme.com',
            current_password: 'correct horse battery staple',
        })
    ).assertSessionHasNoErrors();
    await logout();
    flushSession();

    return (await account.fresh())!;
}

async function signInMethodsOwnerResets(account: User): Promise<void> {
    (
        await post('/reset-password', {
            token: await Password.broker().createToken(account),
            email: account.email,
            password: 'the-owners-own-password-1',
            password_confirmation: 'the-owners-own-password-1',
        })
    ).assertSessionHasNoErrors();
    await logout();
    flushSession();
}

test('connecting GitHub or Google needs a confirmed email', async () => {
    config({ 'services.github.client_id': 'id', 'services.github.client_secret': 'secret' });
    const user = await UserFactory.new().unverified().create();

    (await actingAs(user).get('/settings/connections/github')).assertRedirect(route('verification.notice'));

    expect(testSession().get('oauth.connect') ?? null).toBeNull();
});

test('a GitHub sign-in connected before the address changed no longer gets in once the owner resets the password', async () => {
    const account = await signInMethodsMoved();
    expect(account.email_verified_at).toBeNull();
    expect(await account.socialAccounts().count()).toBe(1);

    await signInMethodsOwnerResets(account);

    expect(await account.socialAccounts().count()).toBe(0);
    expect(await AccountEvent.query().where('user_id', account.id).where('event', 'sign_in_methods.cleared').exists()).toBe(true);

    signInMethodsGitHubReturns('gh-mallory', 'mallory@evil.example');
    await get('/auth/github/callback');

    expect((await authenticatedUser())?.getKey() ?? null).not.toBe(account.id);
    await post('/logout');
    await post('/login', { email: 'newhire@acme.com', password: 'the-owners-own-password-1' });
    await assertAuthenticatedAs((await account.fresh())!);
});

test('resetting the password of an unconfirmed account drops every other way in', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const user = await UserFactory.new().unverified().create();
    await workspace.members().attach(user, { role: 'admin' });
    await user.socialAccounts().create({ provider: 'google', provider_id: 'g-1', email: user.email });
    await user.socialAccounts().create({ provider: 'github', provider_id: 'gh-1', email: user.email });
    const connection = (await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'oidc', name: 'IdP' })) as WorkspaceSsoConnection;
    await connection.identities().create({ user_id: user.id, subject: 'sub-1', email: user.email });
    const [key, secret] = await McpToken.issueKey(workspace, user, 'Planted', [...Scopes.ALL], McpToken.API);
    const [owners] = await McpToken.issueKey(workspace, (await workspace.owner()) as User, 'Owner', [...Scopes.ALL], McpToken.API);
    const rememberBefore = (await user.fresh())!.remember_token;

    await new ResetUserPassword().reset((await user.fresh())!, { password: 'New-Password-1!', password_confirmation: 'New-Password-1!' });

    await user.refresh();
    expect(await user.socialAccounts().count()).toBe(0);
    expect(await SsoIdentity.query().where('user_id', user.id).count()).toBe(0);
    expect((await key.fresh())!.revoked_at).not.toBeNull();
    expect((await owners.fresh())!.revoked_at).toBeNull();
    expect(user.remember_token).not.toBe(rememberBefore);
    expect(user.sessions_ended_at).not.toBeNull();
    (await withHeaders({ Authorization: `Bearer ${secret}` }).getJson('/api/v1/machines')).assertUnauthorized();
});

test('resetting the password of a confirmed account keeps its connected accounts, SSO links and keys', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const user = (await workspace.owner()) as User;
    await user.socialAccounts().create({ provider: 'github', provider_id: 'gh-1', email: user.email });
    const connection = (await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'oidc', name: 'IdP' })) as WorkspaceSsoConnection;
    await connection.identities().create({ user_id: user.id, subject: 'sub-1', email: user.email });
    const [key] = await McpToken.issueKey(workspace, user, 'Mine', [...Scopes.ALL], McpToken.API);

    await new ResetUserPassword().reset((await user.fresh())!, { password: 'New-Password-1!', password_confirmation: 'New-Password-1!' });

    expect(await user.socialAccounts().count()).toBe(1);
    expect(await SsoIdentity.query().where('user_id', user.id).count()).toBe(1);
    expect((await key.fresh())!.revoked_at).toBeNull();
});

test('a session from before a sign-out everywhere is turned away, whatever the session driver', async () => {
    const user = await UserFactory.new().create({ password: 'correct horse battery staple' });
    await post('/login', { email: user.email, password: 'correct horse battery staple' });
    await assertAuthenticatedAs(user);
    expect(Number.isInteger(testSession().get(SessionCutoff.SIGNED_IN_AT))).toBe(true);
    (await get('/settings/profile')).assertOk();

    await (await user.fresh())!.signOutEverywhere();
    // The next request reads the account again, as a real one does.
    Auth.guard('web').forgetUser();

    (await get('/settings/profile')).assertRedirect();
    await assertGuest();

    // A sign-in after it is a session like any other.
    await post('/login', { email: user.email, password: 'correct horse battery staple' });
    (await get('/settings/profile')).assertOk();
    await assertAuthenticatedAs(user);
});

test('an account that was never signed out everywhere is left alone', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).get('/settings/profile')).assertOk();
    await assertAuthenticatedAs(user);
});
