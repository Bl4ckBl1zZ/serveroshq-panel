/** tests/Feature/Sso/SsoUnconfirmedAccountTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Scopes } from '@/server/mcp/Scopes';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, patch, post, put, testSession } from '@tests/harness';
import { ssoConnection, ssoFakeOidc, ssoHost, ssoOidcSignIn, ssoRoot, ssoWorkspace } from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

/** The test client is one browser. Save it, so another can be used and this one resumed. */
function ssoUnconfirmedSaveBrowser(): Record<string, unknown> {
    return { ...testSession().all() };
}

async function ssoUnconfirmedUseBrowser(saved: Record<string, unknown> = {}): Promise<void> {
    testSession().flush();
    await testSession().regenerate(true);
    for (const [key, value] of Object.entries(saved)) {
        testSession().put(key, value);
    }
    Auth.guard('web').forgetUser();
}

test('an account moved to an address it never confirmed is taken over by that address’s first SSO sign-in, and whoever set it up is signed out for good', async () => {
    // Someone's own workspace and identity provider: one SSO sign-in makes an account with no password.
    const own = await ssoWorkspace('oidc', {}, undefined, 'attacker.example');
    (await ssoOidcSignIn(own, { sub: 'mallory-1', email: 'mallory@attacker.example', name: 'New Hire' })).assertRedirect(own.url());
    const planted = await User.query().where('email', 'mallory@attacker.example').sole();
    let earlier = ssoUnconfirmedSaveBrowser();

    // They unlink it, so the account has no way in, and move it to a new hire's address from the browser still signed in.
    await ssoUnconfirmedUseBrowser();
    const identity = await SsoIdentity.query().where('user_id', planted.id).sole();
    (await actingAs(await ownerOf(own)).delete(ssoHost(own, '/settings/sso/identities/' + identity.id))).assertSessionHasNoErrors();
    await ssoUnconfirmedUseBrowser(earlier);
    (await patch('/settings/profile', { name: 'New Hire', email: 'newhire@acme.com' })).assertSessionHasNoErrors();
    expect((await planted.refresh()).email_verified_at).toBeNull();
    earlier = ssoUnconfirmedSaveBrowser();

    // The real new hire signs in through the company's identity provider.
    await ssoUnconfirmedUseBrowser();
    const company = await ssoWorkspace('oidc');
    (await ssoOidcSignIn(company, { sub: 'corp-newhire', email: 'newhire@acme.com' })).assertRedirect(company.url());
    await assertAuthenticatedAs(planted);
    (await get(company.url())).assertOk();
    await planted.refresh();
    expect(planted.email_verified_at).not.toBeNull();
    expect(planted.password_set_at).toBeNull();
    expect(await company.roleOf(planted)).toBe('member');
    expect(await Activity.query().where('workspace_id', company.id).where('action', 'sso.account_reclaimed').exists()).toBe(true);
    expect(await AccountEvent.query().where('user_id', planted.id).where('event', 'sign_in_methods.cleared').exists()).toBe(true);

    // The browser from before is signed out: it can't set a password or open the company's workspace.
    await ssoUnconfirmedUseBrowser(earlier);
    (await put('/settings/password', { password: 'Attackers-Own-Passw0rd!', password_confirmation: 'Attackers-Own-Passw0rd!' })).assertRedirect();
    await assertGuest();
    (await get(company.url())).assertRedirect();
    expect((await planted.refresh()).password_set_at).toBeNull();
});

test('an unconfirmed account with a password, a connected account and a key is taken over too, and none of them work afterwards', async () => {
    const company = await ssoWorkspace('oidc');
    const elsewhere = await ssoWorkspace('oidc', {}, undefined, 'attacker.example');
    const squatter = await UserFactory.new().unverified().create({ email: 'newhire@acme.com', password: 'the-squatters-password-1' });
    await squatter.forceFill({ two_factor_secret: encrypt('planted'), two_factor_confirmed_at: now() }).save();
    await squatter.socialAccounts().create({ provider: 'github', provider_id: 'gh-mallory', email: 'mallory@attacker.example' });
    await squatter.passkeys().create({ name: 'Key', credential_id: 'cred', credential: { publicKey: 'key' } });
    await (await ssoConnection(elsewhere)).identities().create({ user_id: squatter.id, subject: 'mallory-1', email: 'mallory@attacker.example' });
    await elsewhere.members().attach(squatter, { role: 'admin' });
    const [key] = await McpToken.issueKey(elsewhere, squatter, 'Planted', [...Scopes.ALL], McpToken.API);

    (await ssoOidcSignIn(company, { sub: 'corp-newhire', email: 'newhire@acme.com' })).assertRedirect(company.url());

    await assertAuthenticatedAs(squatter);
    await squatter.refresh();
    expect(squatter.email_verified_at).not.toBeNull();
    expect(squatter.password_set_at).toBeNull();
    expect(squatter.two_factor_secret).toBeNull();
    expect(await squatter.passkeys().count()).toBe(0);
    expect(await squatter.socialAccounts().count()).toBe(0);
    expect(await SsoIdentity.query().where('user_id', squatter.id).pluck('subject')).toEqual(['corp-newhire']);
    expect((await key.fresh())!.revoked_at).not.toBeNull();

    await post('/logout');
    await post('/login', { email: 'newhire@acme.com', password: 'the-squatters-password-1' });
    await assertGuest();
});

test('a confirmed account with a password still has to prove itself before SSO links to it', async () => {
    const company = await ssoWorkspace('oidc');
    const existing = await UserFactory.new().create({ email: 'newhire@acme.com' });

    (await ssoOidcSignIn(company, { sub: 'corp-newhire', email: 'newhire@acme.com' })).assertRedirect(ssoRoot('/sso/link'));

    await assertGuest();
    expect(await SsoIdentity.query().count()).toBe(0);
    expect((await existing.fresh())!.sessions_ended_at).toBeNull();
});

test('a confirmed account with no way in of its own is linked, and anything still signed in to it is signed out', async () => {
    const company = await ssoWorkspace('oidc');
    const existing = await UserFactory.new().create({ email: 'newhire@acme.com' });
    await existing.forceFill({ password_set_at: null }).save();
    (await actingAs(existing).get('/settings/profile')).assertOk();
    const earlier = ssoUnconfirmedSaveBrowser();

    await ssoUnconfirmedUseBrowser();
    (await ssoOidcSignIn(company, { sub: 'corp-newhire', email: 'newhire@acme.com' })).assertRedirect(company.url());
    await assertAuthenticatedAs(existing);
    (await get('/settings/profile')).assertOk();

    await ssoUnconfirmedUseBrowser(earlier);
    (await get('/settings/profile')).assertRedirect();
    await assertGuest();
});

test('an unconfirmed install admin is never taken over by SSO', async () => {
    const company = await ssoWorkspace('oidc');
    const admin = await UserFactory.new().unverified().create({ email: 'newhire@acme.com' });
    await admin.forceFill({ is_admin: true }).save();

    (await ssoOidcSignIn(company, { sub: 'corp-newhire', email: 'newhire@acme.com' }))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (m: string) => m.includes('never confirmed'));

    await assertGuest();
    expect(await SsoIdentity.query().count()).toBe(0);
    expect((await admin.fresh())!.email_verified_at).toBeNull();
});

test('taking over an unconfirmed account reads as a sentence in the activity log', () => {
    const line = ActivityLine.describe(new Activity({ action: 'sso.account_reclaimed', meta: {} }), true);

    expect(line.verb).toContain('took over an account');
});
