/**
 * tests/Feature/Auth/SocialLoginTest.php
 */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db, toDbDateTime } from '@/server/db';
import { Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { SocialAccount } from '@/server/models/SocialAccount';
import { User } from '@/server/models/User';
import { User as ProviderUser } from '@/server/socialite';
import { encrypt } from '@/server/laravel/encrypter';
import { UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { assertAuthenticated, assertAuthenticatedAs, assertGuest, config, get, pestTest, post, route, Storage } from '@tests/harness';
import { Exceptions, logout, signJwt, socialiteDriver, socialiteReturns as returnsFrom } from '@tests/Support/Socialite';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    for (const provider of ['google', 'github']) {
        config({ [`services.${provider}.client_id`]: 'id', [`services.${provider}.client_secret`]: 'secret' });
    }
    config({ 'services.google.identity_button': true });
});

function providerUser(email: string, id = '123', verified = true, avatar: string | null = null): ProviderUser {
    return new ProviderUser().setRaw({ email_verified: verified }).map({ id, name: 'Ada Lovelace', nickname: 'ada', email, avatar });
}

const timestamp = (offsetSeconds = 0) => Math.floor(now().getTime() / 1000) + offsetSeconds;

test('the buttons only show for providers with keys', async () => {
    config({ 'services.github.client_id': null });

    (await get(route('login'))).assertInertia((page) => page.where('oauthProviders', ['google']));
});

test('a provider without keys is turned away', async () => {
    config({ 'services.github.client_id': null });

    (await get('/auth/github/redirect')).assertRedirect(route('login'));
});

test('a new person gets an account and a workspace', async () => {
    returnsFrom('google', providerUser('ada@example.com'));

    (await get('/auth/google/callback')).assertRedirect();

    const user = await User.query().where('email', 'ada@example.com').firstOrFail();
    await assertAuthenticatedAs(user);
    expect(user.email_verified_at).not.toBeNull();
    expect(user.name).toBe('Ada Lovelace');
    expect(await user.ownedWorkspaces().count()).toBe(1);
    expect(await user.socialAccounts().where('provider', 'google').value('provider_id')).toBe('123');
    expect(user.dashboard_design).toBe('new');
});

test('an existing account with the same email is linked, then found by the link', async () => {
    const user = await UserFactory.new().create({ email: 'Ada@Example.com' });
    returnsFrom('github', providerUser('ada@example.com', '42'));

    await get('/auth/github/callback');
    await assertAuthenticatedAs(user);
    expect(await SocialAccount.query().count()).toBe(1);
    expect((await user.refresh()).dashboard_design).toBeNull();

    await logout();
    returnsFrom('github', providerUser('new@example.com', '42'));
    await get('/auth/github/callback');

    await assertAuthenticatedAs(user);
    expect(await User.query().count()).toBe(1);
});

test('an unverified Google email is refused', async () => {
    returnsFrom('google', providerUser('ada@example.com', '123', false));

    (await get('/auth/google/callback')).assertRedirect(route('login')).assertSessionHas('oauth_error');

    await assertGuest();
    expect(await User.query().count()).toBe(0);
});

test('two-factor accounts still get the code prompt', async () => {
    const user = await UserFactory.new().create({ email: 'ada@example.com' });
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    returnsFrom('google', providerUser('ada@example.com'));

    (await get('/auth/google/callback')).assertRedirect(route('two-factor.login')).assertSessionHas('login.id', user.id);

    await assertGuest();
});

test('suspended accounts are turned away', async () => {
    await (await UserFactory.new().create({ email: 'ada@example.com' })).forceFill({ suspended_at: now() }).save();
    returnsFrom('google', providerUser('ada@example.com'));

    (await get('/auth/google/callback')).assertRedirect(route('login')).assertSessionHas('oauth_error');
    await assertGuest();
});

test('their Google or GitHub picture becomes their profile picture', async () => {
    Storage.fake('public');
    Http.fake({ 'lh3.googleusercontent.com/*': Http.response('png-bytes', 200, { 'Content-Type': 'image/png' }) });
    returnsFrom('google', providerUser('ada@example.com', '123', true, 'https://lh3.googleusercontent.com/a/abc=s96-c'));

    await get('/auth/google/callback');

    const user = await User.query().where('email', 'ada@example.com').firstOrFail();
    expect(user.avatar_path).toMatch(/\.png$/);
    Storage.disk('public').assertExists(user.avatar_path!);
    Http.assertSent((request) => request.url() === 'https://lh3.googleusercontent.com/a/abc=s256-c');
});

test('a picture they chose is kept, and other hosts are never fetched', async () => {
    Storage.fake('public');
    Http.fake();
    const user = await UserFactory.new().create({ email: 'ada@example.com' });
    await user.forceFill({ avatar_path: 'avatars/mine.png' }).save();
    returnsFrom('github', providerUser('ada@example.com', '123', true, 'https://avatars.githubusercontent.com/u/1?v=4'));

    await get('/auth/github/callback');
    expect((await user.fresh())!.avatar_path).toBe('avatars/mine.png');

    const other = await UserFactory.new().create({ email: 'eve@example.com' });
    returnsFrom('github', providerUser('eve@example.com', '9', true, 'https://169.254.169.254/latest'));
    await logout();
    await get('/auth/github/callback');

    expect((await other.fresh())!.avatar_path).toBeNull();
    Http.assertNothingSent();
});

test("a picture that fails to download doesn't stop the sign-in", async () => {
    Storage.fake('public');
    Http.fake({ '*': Http.response('nope', 500) });
    returnsFrom('github', providerUser('ada@example.com', '123', true, 'https://avatars.githubusercontent.com/u/1?v=4'));

    await get('/auth/github/callback');

    await assertAuthenticated();
    expect((await User.query().firstOrFail()).avatar_path).toBeNull();
});

test('a callback without a code is a retry, and only a failed exchange with one is reported', async () => {
    class RuntimeException extends Error {}
    socialiteDriver('google', {
        user: () => {
            throw new RuntimeException('token exchange failed');
        },
    });
    Exceptions.fake();

    (await get('/auth/google/callback?error=access_denied')).assertRedirect(route('login')).assertSessionHas('oauth_error');
    Exceptions.assertNothingReported();

    (await get('/auth/google/callback?code=abc')).assertRedirect(route('login'));
    Exceptions.assertReported(RuntimeException);
    await assertGuest();
});

test('an account whose email was never confirmed isn’t linked or confirmed by a social sign-in', async () => {
    const squatter = await UserFactory.new().unverified().create({ email: 'Ada@Example.com' });
    returnsFrom('google', providerUser('ada@example.com'));

    (await get('/auth/google/callback')).assertRedirect(route('login')).assertSessionHas('oauth_error');

    await assertGuest();
    expect((await squatter.fresh())!.email_verified_at).toBeNull();
    expect(await SocialAccount.query().count()).toBe(0);
    expect(await User.query().count()).toBe(1);
});

test('on an invite-only self-hosted panel, a social sign-in only makes an account for someone invited', async () => {
    config({ 'serveros.edition': 'self-hosted', 'serveros.sign_ups': 'closed' });
    await db().updateTable('install_identity').set({ set_up_at: toDbDateTime(new Date()) }).where('id', '=', 1).execute();
    const workspace = await WorkspaceFactory.new().create();

    returnsFrom('github', providerUser('stranger@example.com', '7'));
    (await get('/auth/github/callback')).assertRedirect(route('login')).assertSessionHas('oauth_error');
    await assertGuest();
    expect(await User.query().where('email', 'stranger@example.com').exists()).toBe(false);

    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'grace@example.com', role: 'admin' });
    returnsFrom('github', providerUser('grace@example.com', '8'));
    await get('/auth/github/callback');
    await assertAuthenticatedAs(await User.query().where('email', 'grace@example.com').sole());
});

test('on an invite-only self-hosted panel, Google sign-in still lets in people from a domain a workspace lets join', async () => {
    config({ 'serveros.edition': 'self-hosted', 'serveros.sign_ups': 'closed' });
    await db().updateTable('install_identity').set({ set_up_at: toDbDateTime(new Date()) }).where('id', '=', 1).execute();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.forceFill({ domain_join: 'auto' }).save();
    await (await workspace.emailDomains().create({ domain: 'acme.com' })).forceFill({ verified_at: now() }).save();
    const teammate = (email: string, id: string) =>
        new ProviderUser().setRaw({ email_verified: true, hd: 'acme.com' }).map({ id, name: 'Grace Hopper', nickname: 'grace', email, avatar: null });

    returnsFrom('google', teammate('grace@acme.com', 'g-1'));
    await get('/auth/google/callback');
    const grace = await User.query().where('email', 'grace@acme.com').sole();
    await assertAuthenticatedAs(grace);
    expect(await workspace.hasMember(grace)).toBe(true);

    await logout();
    await workspace.forceFill({ domain_join: 'off' }).save();
    returnsFrom('google', teammate('alan@acme.com', 'g-2'));
    (await get('/auth/google/callback')).assertRedirect(route('login')).assertSessionHas('oauth_error');
    await assertGuest();
});

let pair: { private: crypto.KeyObject; jwk: Record<string, unknown> } | null = null;
function googleKeys(): { private: crypto.KeyObject; jwk: Record<string, unknown> } {
    if (pair === null) {
        const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const { n, e } = publicKey.export({ format: 'jwk' });
        pair = { private: privateKey, jwk: { kty: 'RSA', alg: 'RS256', use: 'sig', kid: 'test-key', n, e } };
    }
    return pair;
}

async function googleCredential(claims: Record<string, unknown> = {}, kid: string | null = 'test-key'): Promise<string> {
    await Cache.forget('google.id_token.keys');
    Http.fake({ 'www.googleapis.com/oauth2/v3/certs': Http.response({ keys: [googleKeys().jwk] }) });

    return signJwt(
        {
            iss: 'https://accounts.google.com',
            aud: 'id',
            sub: '123',
            email: 'ada@example.com',
            email_verified: true,
            name: 'Ada Lovelace',
            iat: timestamp(),
            exp: timestamp(3600),
            ...claims,
        },
        googleKeys().private,
        kid,
    );
}

test('the login page gets the Google client id only when Google and its button are set up', async () => {
    (await get(route('login'))).assertInertia((page) => page.where('googleClientId', 'id'));

    config({ 'services.google.identity_button': false });
    (await get(route('login'))).assertInertia((page) => page.where('googleClientId', null));

    config({ 'services.google.identity_button': true });
    config({ 'services.google.client_secret': null });
    (await get(route('login'))).assertInertia((page) => page.where('googleClientId', null));
});

test('the Google button stays off the sign-in page on a workspace address, which Google has no origin for', async () => {
    (await get(`https://acme.${String(readConfig('app.domain'))}/login`)).assertInertia((page) => page.where('googleClientId', null));
    (await get(`https://${String(readConfig('app.domain'))}/login`)).assertInertia((page) => page.where('googleClientId', 'id'));
});

test('a Google credential is refused while the button is off', async () => {
    config({ 'services.google.identity_button': false });

    (await post('/auth/google/credential', { credential: await googleCredential() })).assertRedirect(route('login')).assertSessionHas('oauth_error');

    await assertGuest();
    expect(await User.query().count()).toBe(0);
});

test('a Google credential signs a new person in and makes their account', async () => {
    (await post('/auth/google/credential', { credential: await googleCredential() })).assertRedirect();

    const user = await User.query().where('email', 'ada@example.com').firstOrFail();
    await assertAuthenticatedAs(user);
    expect(user.name).toBe('Ada Lovelace');
    expect(await user.ownedWorkspaces().count()).toBe(1);
    expect(await user.socialAccounts().where('provider', 'google').value('provider_id')).toBe('123');
});

test('a Google credential finds the account the redirect sign-in made', async () => {
    returnsFrom('google', providerUser('ada@example.com'));
    await get('/auth/google/callback');
    const user = await User.query().where('email', 'ada@example.com').firstOrFail();
    await post(route('logout'));

    (await post('/auth/google/credential', { credential: await googleCredential() })).assertRedirect();

    await assertAuthenticatedAs(user);
    expect(await User.query().count()).toBe(1);
    expect(await SocialAccount.query().count()).toBe(1);
});

test('a Google credential made for another app is refused', async () => {
    (await post('/auth/google/credential', { credential: await googleCredential({ aud: 'someone-else' }) })).assertRedirect(route('login')).assertSessionHas('oauth_error');

    await assertGuest();
    expect(await User.query().count()).toBe(0);
});

pestTest(
    'an expired, unsigned, wrongly issued or unverified Google credential is refused',
    {
        expired: [() => googleCredential({ exp: timestamp(-60) })],
        'wrong issuer': [() => googleCredential({ iss: 'https://example.com' })],
        'unknown key': [() => googleCredential({}, 'another-key')],
        'signed by someone else': [
            async () => {
                await googleCredential();
                const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

                return signJwt(
                    { iss: 'https://accounts.google.com', aud: 'id', sub: '123', email: 'ada@example.com', email_verified: true, exp: timestamp(3600) },
                    privateKey,
                    'test-key',
                );
            },
        ],
        unsigned: [
            async () => {
                await googleCredential();
                const encode = (part: Record<string, unknown>) => Buffer.from(JSON.stringify(part)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

                return (
                    encode({ alg: 'none', kid: 'test-key' }) +
                    '.' +
                    encode({ iss: 'https://accounts.google.com', aud: 'id', sub: '123', email: 'ada@example.com', email_verified: true, exp: timestamp(3600) }) +
                    '.'
                );
            },
        ],
        'unverified email': [() => googleCredential({ email_verified: false })],
        'not a token': [async () => 'nope'],
    } as Record<string, [() => Promise<string>]>,
    async (credential: () => Promise<string>) => {
        (await post('/auth/google/credential', { credential: await credential() })).assertRedirect(route('login')).assertSessionHas('oauth_error');

        await assertGuest();
        expect(await User.query().count()).toBe(0);
    },
);

test('a Google credential still gets the two-factor prompt', async () => {
    await UserFactory.new().withTwoFactor().create({ email: 'ada@example.com' });

    (await post('/auth/google/credential', { credential: await googleCredential() })).assertRedirect(route('two-factor.login'));

    await assertGuest();
});

test('GitHub has no credential sign-in', async () => {
    (await post('/auth/github/credential', { credential: 'x' })).assertNotFound();
});
