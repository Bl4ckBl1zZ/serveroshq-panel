/** tests/Feature/Sso/SsoOidcTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Request } from '@/server/http/Request';
import { ArraySessionHandler, Session } from '@/server/http/session';
import { Http, phpJsonEncode, type Request as HttpRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { OidcClient } from '@/server/sso/OidcClient';
import { SsoSession } from '@/server/sso/SsoSession';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, matchArray, pestTest, testSession, travel } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    SSO_ISSUER,
    ssoConnection,
    ssoFakeOidc,
    ssoGlobals,
    ssoHost,
    ssoIdToken,
    ssoJwt,
    ssoOidcKeys,
    ssoOidcSignIn,
    ssoQueryOf,
    ssoRoot,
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

test('starting sends the browser to the provider with PKCE, state and nonce', async () => {
    const workspace = await ssoWorkspace();

    const response = await get(ssoRoot(`/sso/${workspace.slug}`));

    const location = String(response.headers.get('location') ?? '');
    expect(location.startsWith(`${SSO_ISSUER}/authorize?`)).toBe(true);
    const params = ssoQueryOf(location);
    matchArray(params, {
        response_type: 'code',
        client_id: 'serveros-client',
        redirect_uri: ssoRoot('/sso/callback/' + (await ssoConnection(workspace)).uid),
        scope: 'openid email profile',
        code_challenge_method: 'S256',
    });
    expect(params.state).toHaveLength(48);
    expect(params.nonce).toHaveLength(48);

    const flow = session<Record<string, { nonce: string; verifier: string }>>(SsoSession.FLOWS)[params.state];
    expect(flow.nonce).toBe(params.nonce);
    expect(OidcClient.challenge(flow.verifier)).toBe(params.code_challenge);
});

test('signing in makes the account, links it and joins the workspace with the default role', async () => {
    const workspace = await ssoWorkspace();

    const response = await ssoOidcSignIn(workspace);

    response.assertRedirect(workspace.url());
    const user = await User.query().where('email', 'ada@acme.com').sole();
    expect(user.name).toBe('Ada Lovelace');
    expect(user.email_verified_at).not.toBeNull();
    expect(await workspace.roleOf(user)).toBe('member');
    expect(await user.workspaces().count()).toBe(1);
    expect((await SsoIdentity.query().sole()).only(['user_id', 'subject', 'email'])).toEqual({ user_id: user.id, subject: 'idp-user-1', email: 'ada@acme.com' });

    await assertAuthenticatedAs(user);
    expect(session(GoogleTeamAccess.VIA)).toBe('sso');
    expect(session(SsoSession.CONNECTION)).toBe((await ssoConnection(workspace)).id);
    expect(await AccountEvent.query().where('user_id', user.id).value('method')).toBe('sso');
    matchArray((await Activity.query().where('action', 'member.join').sole()).meta, { via: 'sso', role: 'Member' });
    expect((await ssoConnection(workspace)).last_used_at).not.toBeNull();
});

test('the code is swapped with the PKCE verifier and the client secret', async () => {
    const workspace = await ssoWorkspace();

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());

    const uid = (await ssoConnection(workspace)).uid;
    Http.assertSent((request: HttpRequest) => {
        if (request.url() !== `${SSO_ISSUER}/token`) {
            return false;
        }
        expect(request.get('grant_type')).toBe('authorization_code');
        expect(request.get('code')).toBe('the-code');
        expect(request.get('redirect_uri')).toBe(ssoRoot('/sso/callback/' + uid));
        expect(String(request.get('code_verifier'))).toHaveLength(64);
        expect(request.header('Authorization')[0]).toBe(`Basic ${Buffer.from('serveros-client:shh-secret').toString('base64')}`);

        return true;
    });
});

test('a group mapped to a role gives that role', async () => {
    const workspace = await ssoWorkspace();
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'Platform Admins', role: 'admin' });

    await ssoOidcSignIn(workspace, { groups: ['everyone', 'platform admins'] });

    expect(await workspace.roleOf(await User.query().where('email', 'ada@acme.com').sole())).toBe('admin');
});

test('a token the provider did not sign is turned down', async () => {
    const workspace = await ssoWorkspace();
    const forged = ssoJwt(
        {
            iss: SSO_ISSUER, aud: 'serveros-client', sub: 'idp-user-1', email: 'ada@acme.com',
            iat: time(), exp: time() + 300, nonce: 'x',
        },
        ssoOidcKeys('other').private,
        'RS256',
        'key-1',
    );

    (await ssoOidcSignIn(workspace, {}, '', 'key-1', forged))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error');

    await assertGuest();
    expect(await User.query().where('email', 'ada@acme.com').exists()).toBe(false);
});

pestTest(
    'tokens with the wrong issuer, audience, times or nonce are turned down',
    {
        issuer: [{ iss: 'https://evil.example.com' }],
        audience: [{ aud: 'someone-else' }],
        'several audiences, azp not us': [{ aud: ['serveros-client', 'other'], azp: 'other' }],
        expired: [{ exp: time() - 3600, iat: time() - 7200 }],
        'not yet valid': [{ nbf: time() + 3600 }],
        nonce: [{ nonce: 'not-the-one-we-sent' }],
        'no expiry': [{ exp: null }],
    },
    async (claims: Record<string, unknown>) => {
        const workspace = await ssoWorkspace();

        (await ssoOidcSignIn(workspace, claims)).assertRedirect(ssoRoot('/login')).assertSessionHas('oauth_error');

        await assertGuest();
        expect(await SsoIdentity.query().count()).toBe(0);
    },
);

pestTest('a shared-secret or unsigned token is refused', [['none'], ['HS256']], async (alg: string) => {
    const workspace = await ssoWorkspace();
    const b64 = (value: unknown) => Buffer.from(phpJsonEncode(value)).toString('base64url');
    const header = b64({ alg, typ: 'JWT', kid: 'key-1' });
    const body = b64({ iss: SSO_ISSUER, aud: 'serveros-client', sub: 'x', email: 'ada@acme.com', iat: time(), exp: time() + 60 });
    const token =
        alg === 'none'
            ? `${header}.${body}.`
            : ssoJwt({ iss: SSO_ISSUER, aud: 'serveros-client', sub: 'x', email: 'ada@acme.com', iat: time(), exp: time() + 60 }, 'shh-secret-shh-secret-shh-secret-32', 'HS256', 'key-1');

    (await ssoOidcSignIn(workspace, {}, '', 'key-1', token)).assertRedirect(ssoRoot('/login'));

    await assertGuest();
});

test('a callback with an unknown state goes nowhere', async () => {
    const workspace = await ssoWorkspace();
    await get(ssoRoot(`/sso/${workspace.slug}`));

    (await get(ssoRoot('/sso/callback/' + (await ssoConnection(workspace)).uid + '?state=forged&code=x')))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', 'That sign-in expired or was started in another browser. Start again.');
    Http.assertNotSent((request: HttpRequest) => request.url() === `${SSO_ISSUER}/token`);
});

test('a state works once', async () => {
    const workspace = await ssoWorkspace();
    const start = await get(ssoRoot(`/sso/${workspace.slug}`));
    const params = ssoQueryOf(start.headers.get('location'));
    ssoGlobals.ssoTokenAnswer = () => ({ id_token: ssoIdToken({ nonce: params.nonce }) });

    (await get(`${params.redirect_uri}?state=${params.state}&code=x`)).assertRedirect(workspace.url());
    await logout();
    (await get(`${params.redirect_uri}?state=${params.state}&code=x`)).assertRedirect(ssoRoot('/login'));
});

test('a new signing key is fetched when a token uses one we have not seen', async () => {
    const workspace = await ssoWorkspace();
    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());
    await logout();
    travel(2).minutes();

    ssoGlobals.ssoJwks = [ssoOidcKeys().jwk, ssoOidcKeys('key-2').jwk];
    (await ssoOidcSignIn(workspace, {}, '', 'key-2')).assertRedirect(workspace.url());

    expect((await ssoConnection(workspace)).jwks?.keys).toHaveLength(2);
});

test('the email comes from userinfo when the token has none', async () => {
    const workspace = await ssoWorkspace();

    (await ssoOidcSignIn(workspace, { email: null })).assertRedirect(workspace.url());

    expect(await User.query().where('email', 'ada@acme.com').exists()).toBe(true);
});

test('an email off the workspace’s verified domains is turned down', async () => {
    const workspace = await ssoWorkspace();

    (await ssoOidcSignIn(workspace, { email: 'mallory@evil.com' }))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (message: string) => message.includes('isn’t on a domain'));

    await assertGuest();
    expect(await User.query().where('email', 'mallory@evil.com').exists()).toBe(false);
});

test('a domain added but not verified does not count', async () => {
    const workspace = await ssoWorkspace();
    await workspace.emailDomains().create({ domain: 'unverified.com' });

    (await ssoOidcSignIn(workspace, { email: 'ada@unverified.com' })).assertRedirect(ssoRoot('/login'));
    await assertGuest();
});

test('an existing account with no other way in is linked the first time, then only the subject counts', async () => {
    const workspace = await ssoWorkspace();
    const ada = await UserFactory.new().withoutPassword().create({ email: 'Ada@Acme.com' });

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());
    await assertAuthenticatedAs(ada);
    expect((await SsoIdentity.query().sole()).user_id).toBe(ada.id);
    expect(await User.query().count()).toBe(2);
    await logout();

    (await ssoOidcSignIn(workspace, { email: 'ada.lovelace@acme.com' })).assertRedirect(workspace.url());
    await assertAuthenticatedAs(ada);
    await logout();

    (await ssoOidcSignIn(workspace, { sub: 'someone-else', email: 'ada@acme.com' }))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (message: string) => message.includes('already linked'));
    await assertGuest();
});

test('once linked, two-factor accounts skip the code prompt: the identity provider handles that', async () => {
    const workspace = await ssoWorkspace('oidc', {}, Plan.Business);
    await workspace.forceFill({ require_two_factor: true }).save();
    const ada = await UserFactory.new().create({ email: 'ada@acme.com' });
    await ada.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await (await ssoConnection(workspace)).identities().create({ user_id: ada.id, subject: 'idp-user-1', email: 'ada@acme.com' });

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());

    await assertAuthenticatedAs(ada);
});

test('a workspace that requires two-factor lets an SSO session in', async () => {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_two_factor: true }).save();

    await ssoOidcSignIn(workspace);
    const ada = await User.query().where('email', 'ada@acme.com').sole();

    (await get(ssoHost(workspace, '/machines'))).assertOk();
    const withSession = (connection: number): Request => {
        const store = new Session(Session.generateId(), 'test', new ArraySessionHandler(10));
        store.put({ [GoogleTeamAccess.VIA]: SsoSession.VIA, [SsoSession.CONNECTION]: connection });
        const request = new Request('http://localhost/');
        request.setSession(store);

        return request;
    };
    const id = (await ssoConnection(workspace)).id;
    expect(await workspace.satisfiesTwoFactor(ada)).toBe(false);
    expect(await workspace.satisfiesTwoFactor(ada, withSession(id))).toBe(true);
    expect(await workspace.satisfiesTwoFactor(ada, withSession(id + 1))).toBe(false);
});

test('someone removed from the workspace needs an invite to come back', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace);
    const ada = await User.query().where('email', 'ada@acme.com').sole();
    await logout();

    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/members/${ada.id}`))).assertSessionHasNoErrors();
    await logout();

    (await ssoOidcSignIn(workspace))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (message: string) => message.includes('invite you again'));
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('SSO works on every plan', async () => {
    const workspace = await ssoWorkspace('oidc', {}, Plan.Essential);

    expect(String((await get(ssoRoot(`/sso/${workspace.slug}`))).headers.get('location') ?? '').startsWith(`${SSO_ISSUER}/authorize?`)).toBe(true);
});

pestTest('SSO only works while the workspace has a plan and the connection is on', [['no plan'], ['off']], async (kase: string) => {
    const workspace = await ssoWorkspace();
    if (kase === 'no plan') {
        await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();
    }
    if (kase === 'off') {
        await (await ssoConnection(workspace)).forceFill({ enabled: false }).save();
    }

    (await get(ssoRoot(`/sso/${workspace.slug}`)))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error');
});

test('an unknown workspace has no SSO', async () => {
    (await get(ssoRoot('/sso/nope'))).assertRedirect(ssoRoot('/login')).assertSessionHas('oauth_error');
});

test('the provider saying no lands on the sign-in page', async () => {
    const workspace = await ssoWorkspace();
    const start = await get(ssoRoot(`/sso/${workspace.slug}`));
    const params = ssoQueryOf(start.headers.get('location'));

    (await get(`${params.redirect_uri}?state=${params.state}&error=access_denied`))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (m: string) => m.includes('didn’t let you in'));
});

test('signing in as someone else replaces the session', async () => {
    const workspace = await ssoWorkspace();
    const other = await UserFactory.new().create();
    actingAs(other);

    (await ssoOidcSignIn(workspace)).assertRedirect(workspace.url());

    await assertAuthenticatedAs(await User.query().where('email', 'ada@acme.com').sole());
});
