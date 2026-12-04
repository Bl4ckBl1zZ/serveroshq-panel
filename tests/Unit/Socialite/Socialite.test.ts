/**
 * The Socialite port (google, github) against laravel/socialite. Fixtures in
 * tests/fixtures/socialite were made by port/oracle/probes/SocialiteProbeTest.php
 * (PHP's Guzzle calls captured with a MockHandler; here they go through Http::fake).
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { Request } from '@/server/http/Request';
import { Http } from '@/server/httpClient';
import { SocialAccount } from '@/server/models/SocialAccount';
import { User } from '@/server/models/User';
import { GithubProvider, GoogleProvider } from '@/server/socialite';
import { assertAuthenticatedAs, assertGuest, config, get, route, testSession, withSession } from '@tests/harness';
import { Exceptions } from '@tests/Support/Socialite';

const fixture = (file: string) => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../fixtures/socialite', file), 'utf8'));
const redirects = fixture('socialite-redirects.json');
const users = fixture('socialite-users.json');

type Sent = { method: string; url: string; body: string; accept: string; authorization: string; content_type: string };

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    for (const provider of ['google', 'github']) {
        config({ [`services.${provider}.client_id`]: 'id', [`services.${provider}.client_secret`]: 'sec ret~' });
    }
});

function fakeProviders(): void {
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'gh-token', scope: 'user:email', token_type: 'bearer' }),
        'api.github.com/user': Http.response({ id: 42, node_id: 'N42', login: 'ada', name: 'Ada', email: null, avatar_url: 'https://avatars.githubusercontent.com/u/42' }),
        'api.github.com/user/emails': Http.response([
            { email: 'other@example.com', primary: false, verified: true },
            { email: 'ada@example.com', primary: true, verified: true },
        ]),
        'www.googleapis.com/oauth2/v4/token': Http.response({ access_token: 'g-token', refresh_token: 'g-refresh', expires_in: 3599, scope: 'openid email profile' }),
        'www.googleapis.com/oauth2/v3/userinfo*': Http.response({
            sub: '777',
            name: 'Ada L',
            email: 'ada@gmail.com',
            email_verified: true,
            picture: 'https://lh3.googleusercontent.com/a/x=s96-c',
            hd: 'gmail.com',
        }),
        '*': Http.response('', 404),
    });
}

function sent(): Sent[] {
    return Http.recorded()
        .filter(([request]) => !request.url().includes('googleusercontent.com') && !request.url().includes('githubusercontent.com'))
        .map(([request]) => ({
            method: request.method(),
            url: request.url(),
            body: request.body(),
            accept: request.header('Accept').join(', '),
            authorization: request.header('Authorization').join(', '),
            content_type: request.header('Content-Type').join(', '),
        }));
}

function withState(location: string, state: string): string {
    return location.replace(/state=[A-Za-z0-9]{40}/, `state=${state}`);
}

test('the auth URLs and the state in the session match Socialite', async () => {
    let response = await get('/auth/github/redirect');
    let state = testSession().get<string>('state');
    expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(response.headers.get('location')).toBe(withState(redirects.github.location, state));

    response = await withSession({ 'oauth.google_hd_hint': 'acme.com' }).get('/auth/google/redirect');
    state = testSession().get<string>('state');
    expect(response.headers.get('location')).toBe(withState(redirects.google_hd.location, state));
    expect(testSession().has('oauth.google_hd_hint')).toBe(false);

    // PHP's manager kept the first request's driver (and its `hd`) for the whole test; a new request has none.
    response = await get('/auth/google/redirect');
    state = testSession().get<string>('state');
    expect(response.headers.get('location')).toBe(withState(redirects.google_hd.location, state).replace('&hd=acme.com', ''));
});

test('a GitHub callback exchanges the code, fetches the user and their primary verified email', async () => {
    fakeProviders();
    await get('/auth/github/redirect');
    const state = testSession().get<string>('state');

    (await get(`/auth/github/callback?code=${encodeURIComponent('the code')}&state=${state}`)).assertRedirect();

    const user = await User.query().where('email', 'ada@example.com').sole();
    await assertAuthenticatedAs(user);
    expect(await SocialAccount.query().where('provider', 'github').value('provider_id')).toBe('42');
    expect(sent()).toEqual(users.requests.slice(0, 3));
});

test('a Google callback exchanges the code and fetches the user', async () => {
    fakeProviders();
    await get('/auth/google/redirect');
    const state = testSession().get<string>('state');

    (await get(`/auth/google/callback?code=${encodeURIComponent('the code')}&state=${state}`)).assertRedirect();

    const user = await User.query().where('email', 'ada@gmail.com').sole();
    await assertAuthenticatedAs(user);
    expect(user.name).toBe('Ada L');
    expect(await SocialAccount.query().where('provider', 'google').value('provider_id')).toBe('777');
    expect(sent()).toEqual(users.requests.slice(3));
});

test('a callback whose state doesn’t match is refused without a request or a report', async () => {
    fakeProviders();
    Exceptions.fake();
    await get('/auth/github/redirect');

    (await get('/auth/github/callback?code=abc&state=wrong')).assertRedirect(route('login')).assertSessionHas('oauth_error');

    await assertGuest();
    Http.assertNothingSent();
    Exceptions.assertNothingReported();
    expect(testSession().has('state')).toBe(false);
});

test('the providers map users like Socialite, statelessly and from a token', async () => {
    fakeProviders();
    const request = (provider: string) => new Request(`https://serveros.test/auth/${provider}/callback?code=the+code`);

    const github = await new GithubProvider(request('github'), 'id', 'sec ret~', 'https://serveros.test/auth/github/callback').stateless().user();
    const google = await new GoogleProvider(request('google'), 'id', 'sec ret~', 'https://serveros.test/auth/google/callback').stateless().user();

    for (const [user, expected] of [
        [github, users.github],
        [google, users.google],
    ] as const) {
        expect({
            id: user.getId(),
            nickname: user.getNickname(),
            name: user.getName(),
            email: user.getEmail(),
            avatar: user.getAvatar(),
            raw: user.getRaw(),
            attributes: user.attributes,
            token: user.token,
            refreshToken: user.refreshToken,
            expiresIn: user.expiresIn,
            approvedScopes: user.approvedScopes,
        }).toEqual(expected);
    }

    const fromToken = await new GithubProvider(request('github'), 'id', 'sec ret~', '').userFromToken('gh-token');
    expect(fromToken.getEmail()).toBe('ada@example.com');
    expect(fromToken.token).toBe('gh-token');
});
