/** tests/Feature/Sso/SsoLogoutTest.php */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { CacheBasedSessionHandler, flushSessionHandlers, sessionHandler } from '@/server/http/sessionHandlers';
import { phpJsonEncode } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import { TrackedSsoSession } from '@/server/sso/models/TrackedSsoSession';
import type { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { OidcClient } from '@/server/sso/OidcClient';
import { SessionKiller } from '@/server/sso/SessionKiller';
import { SsoSession } from '@/server/sso/SsoSession';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticated, assertGuest, call, config, get, matchArray, pestTest, post, testSession } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    SSO_IDP_ENTITY,
    SSO_ISSUER,
    type SsoLogoutRequestOptions,
    XMLSecurityDSig,
    XMLSecurityKey,
    gzinflate,
    ssoConnection,
    ssoDeflate,
    ssoFakeOidc,
    ssoLogoutRequestUrl,
    ssoLogoutRequestXml,
    ssoLogoutToken,
    ssoMake,
    ssoOidcSignIn,
    ssoQueryOf,
    ssoRoot,
    ssoSamlKeys,
    ssoSamlPost,
    ssoSamlResponse,
    ssoSamlStart,
    ssoSignQuery,
    ssoSignXml,
    ssoWorkspace,
    time,
    urlencode,
} from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
});

const session = <T = unknown>(key: string): T => testSession().get<T>(key, null as T);

const noMeta = { userId: null, ipAddress: null, userAgent: null };

/** gmdate('Y-m-d\TH:i:s\Z'). */
const gmnow = (): string => new Date(time() * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const base64url = (value: string): string => Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

test('the session killer deletes a session row with the database driver', async () => {
    config({ 'session.driver': 'database' });
    flushSessionHandlers();
    // base64_encode(serialize([]))
    await db()
        .insertInto('sessions')
        .values({ id: 'victim-session', user_id: null, ip_address: null, user_agent: null, payload: Buffer.from('a:0:{}').toString('base64'), last_activity: time() } as never)
        .execute();
    await db()
        .insertInto('sessions')
        .values({ id: 'bystander', user_id: null, ip_address: null, user_agent: null, payload: Buffer.from('a:0:{}').toString('base64'), last_activity: time() } as never)
        .execute();

    expect(await ssoMake(SessionKiller).destroy('victim-session')).toBe(true);
    expect((await db().selectFrom('sessions').select('id').execute()).map((row) => row.id)).toEqual(['bystander']);
});

test('the session killer deletes the session file with the file driver', async () => {
    const dir = path.join(os.tmpdir(), `sso-sessions-${Str.random(8)}`);
    fs.mkdirSync(dir);
    config({ 'session.driver': 'file', 'session.files': dir });
    flushSessionHandlers();
    fs.writeFileSync(`${dir}/victim-session`, 'payload');
    fs.writeFileSync(`${dir}/bystander`, 'payload');

    expect(await ssoMake(SessionKiller).destroy('victim-session')).toBe(true);
    expect(fs.existsSync(`${dir}/victim-session`)).toBe(false);
    expect(fs.existsSync(`${dir}/bystander`)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the session killer forgets the key with a cache-backed driver (redis, memcached)', async () => {
    // The PHP test registers a 'cachey' driver over Cache::store('array') with
    // app('session')->extend(); the port has no extend, so it is the memcached driver with
    // SESSION_STORE=array, which is the same CacheBasedSessionHandler over the array store.
    config({ 'session.driver': 'memcached', 'session.store': 'array' });
    flushSessionHandlers();
    const store = (sessionHandler() as CacheBasedSessionHandler).cache;
    await store.put('victim-session', 'payload', 600);
    await store.put('bystander', 'payload', 600);

    expect(await ssoMake(SessionKiller).destroy('victim-session')).toBe(true);
    expect(await store.has('victim-session')).toBe(false);
    expect(await store.has('bystander')).toBe(true);
});

test('the session killer says it can’t with the cookie driver', async () => {
    config({ 'session.driver': 'cookie' });
    flushSessionHandlers();

    expect(await ssoMake(SessionKiller).destroy('anything')).toBe(false);
});

test('a SAML sign-in remembers its NameID and SessionIndex against the session', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sessionIndex: '_idp-session-9' }), relay);

    const tracked = await TrackedSsoSession.query().sole();
    expect(tracked.only(['connection_id', 'user_id', 'saml_name_id', 'saml_name_id_format', 'saml_session_index'])).toEqual({
        connection_id: connection.id,
        user_id: await User.query().where('email', 'ada@acme.com').value('id'),
        saml_name_id: 'ada@acme.com',
        saml_name_id_format: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        saml_session_index: '_idp-session-9',
    });
    expect(tracked.session_id).toBe(testSession().getId());
    expect(session(SsoSession.TRACKED)).toBe(tracked.id);
});

test('an OIDC sign-in remembers its sid, sub and ID token, the token encrypted', async () => {
    const workspace = await ssoWorkspace();

    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });

    const tracked = await TrackedSsoSession.query().sole();
    expect(tracked.oidc_sid).toBe('kc-session-1');
    expect(tracked.oidc_sub).toBe('idp-user-1');
    expect(String(tracked.id_token).startsWith('eyJ')).toBe(true);
    const stored = (await db().selectFrom('sso_sessions').select('id_token').executeTakeFirst())?.id_token;
    expect(stored).not.toBe(tracked.id_token);
    expect(stored).not.toContain('.');
});

test('logging out of a SAML session sends a signed LogoutRequest to the IdP', async () => {
    const workspace = await ssoWorkspace('saml', { idp_slo_url: 'https://idp.example.com/saml/slo' });
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);
    await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sessionIndex: '_idp-session-9' }), relay);

    const response = await post(ssoRoot('/logout'), {}, { 'X-Inertia': 'true' });

    response.assertStatus(409);
    const location = String(response.headers.get('X-Inertia-Location') ?? '');
    expect(location.startsWith('https://idp.example.com/saml/slo?SAMLRequest=')).toBe(true);
    const params = ssoQueryOf(location);
    const xml = gzinflate(params.SAMLRequest);
    expect(xml).toContain('<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">ada@acme.com</saml:NameID>');
    expect(xml).toContain('<samlp:SessionIndex>_idp-session-9</samlp:SessionIndex>');
    expect(xml).toContain('Destination="https://idp.example.com/saml/slo"');
    expect(params.SigAlg).toBe(XMLSecurityKey.RSA_SHA256);

    await connection.refresh();
    const signed = `SAMLRequest=${urlencode(params.SAMLRequest)}&RelayState=${urlencode(params.RelayState)}&SigAlg=${urlencode(params.SigAlg)}`;
    expect(crypto.verify('sha256', Buffer.from(signed), new crypto.X509Certificate(String(connection.sp_certificate ?? '')).publicKey, Buffer.from(params.Signature, 'base64'))).toBe(true);

    await assertGuest();
    expect(await TrackedSsoSession.query().count()).toBe(0);
});

test('logging out of an OIDC session goes to the provider’s end_session_endpoint with the ID token', async () => {
    const workspace = await ssoWorkspace();
    const connection = await ssoConnection(workspace);
    await connection.forceFill({ discovery: { ...(await ssoMake(OidcClient).fetchDiscovery(SSO_ISSUER)), end_session_endpoint: `${SSO_ISSUER}/logout` }, discovery_fetched_at: now() }).save();
    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });
    const idToken = (await TrackedSsoSession.query().sole()).id_token;

    const location = String((await post(ssoRoot('/logout'), {}, { 'X-Inertia': 'true' })).headers.get('X-Inertia-Location') ?? '');

    expect(location.startsWith(`${SSO_ISSUER}/logout?`)).toBe(true);
    const params = ssoQueryOf(location);
    expect(params.id_token_hint).toBe(idToken);
    expect(params.client_id).toBe('serveros-client');
    expect(params.post_logout_redirect_uri).toBe(ssoRoot('/login'));
    await assertGuest();
});

test('with nowhere to log out at the IdP, it’s just ServerOS', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);
    await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay);

    (await post(ssoRoot('/logout'), {}, { 'X-Inertia': 'true' })).assertHeader('X-Inertia-Location', ssoRoot(''));
    await assertGuest();
});

test('a password session logs out as it always did', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).post(ssoRoot('/logout'), {}, { 'X-Inertia': 'true' })).assertHeader('X-Inertia-Location', ssoRoot(''));
    await assertGuest();
});

async function ssoSamlSignedIn(connection: Record<string, unknown> = {}): Promise<WorkspaceSsoConnection> {
    const workspace = await ssoWorkspace('saml', { idp_slo_url: 'https://idp.example.com/saml/slo', ...connection });
    const model = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);
    (await ssoSamlPost(model, ssoSamlResponse(model, { inResponseTo: requestId, sessionIndex: '_idp-session-9' }), relay)).assertRedirect(workspace.url());

    return (await model.fresh())!;
}

test('a signed LogoutRequest from the IdP ends the session and is answered with a signed LogoutResponse', async () => {
    const connection = await ssoSamlSignedIn();
    const tracked = await TrackedSsoSession.query().sole();
    const handler = sessionHandler();
    await handler.write(tracked.session_id, 'payload', noMeta);

    const response = await get(ssoLogoutRequestUrl(connection));

    const location = String(response.assertRedirect().headers.get('Location') ?? '');
    expect(location.startsWith('https://idp.example.com/saml/slo?SAMLResponse=')).toBe(true);
    const params = ssoQueryOf(location);
    const xml = gzinflate(params.SAMLResponse);
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:status:Success');
    expect(params.RelayState).toBe('relay-1');
    expect(params.Signature).not.toBe('');

    expect(await handler.read(tracked.session_id)).toBe('');
    expect(await TrackedSsoSession.query().count()).toBe(0);
    (await get(ssoRoot('/settings/profile'))).assertRedirect(ssoRoot('/login'));
    await assertGuest();

    const line = await Activity.query().where('action', 'sso.logout_by_idp').sole();
    expect(line.subject).toBe('Okta');
    matchArray(line.meta, { via: 'saml', sessions: 1 });
    expect(line.user_id).toBe(await User.query().where('email', 'ada@acme.com').value('id'));
});

test('a LogoutRequest for another SessionIndex leaves the session alone', async () => {
    const connection = await ssoSamlSignedIn();

    (await get(ssoLogoutRequestUrl(connection, { sessionIndexes: ['_some-other-session'] }))).assertRedirect();

    expect(await TrackedSsoSession.query().count()).toBe(1);
    await assertAuthenticated();
});

pestTest(
    'LogoutRequests that don’t check out are refused',
    {
        unsigned: [{ sign: false }],
        'signed by someone else': [{ keys: ssoSamlKeys('mallory') }],
        'another issuer': [{ issuer: 'https://evil.example.com' }],
        'another destination': [{ destination: 'https://evil.example.com/sls' }],
        'too old': [{ issueInstant: time() - 3600 }],
    },
    async (o: SsoLogoutRequestOptions) => {
        const connection = await ssoSamlSignedIn();

        (await get(ssoLogoutRequestUrl(connection, o))).assertStatus(400);

        expect(await TrackedSsoSession.query().count()).toBe(1);
    },
);

test('the same LogoutRequest works once', async () => {
    const connection = await ssoSamlSignedIn();
    const url = ssoLogoutRequestUrl(connection, { id: '_replayed' });

    (await get(url)).assertRedirect();
    (await get(url)).assertStatus(400);
});

test('a LogoutRequest posted with an XML signature is answered with a form that posts back', async () => {
    const connection = await ssoSamlSignedIn();
    const signed = ssoSignXml(ssoLogoutRequestXml(connection), ssoSamlKeys());

    const response = await call('POST', connection.slsUrl(), { SAMLRequest: Buffer.from(signed).toString('base64'), RelayState: 'relay-2' });

    response.assertOk().assertHeader('Content-Type', 'text/html; charset=utf-8');
    expect(response.getContent()).toContain('action="https://idp.example.com/saml/slo"');
    expect(response.getContent()).toContain('name="SAMLResponse"');
    expect(response.getContent()).toContain('value="relay-2"');
    expect(await TrackedSsoSession.query().count()).toBe(0);
});

test('a posted LogoutRequest signed by someone else is refused', async () => {
    const connection = await ssoSamlSignedIn();

    (await call('POST', connection.slsUrl(), { SAMLRequest: Buffer.from(ssoSignXml(ssoLogoutRequestXml(connection), ssoSamlKeys('mallory'))).toString('base64') })).assertStatus(400);

    expect(await TrackedSsoSession.query().count()).toBe(1);
});

test('the IdP’s LogoutResponse to ours lands on the sign-in page', async () => {
    const connection = await ssoSamlSignedIn();
    const xml =
        `<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp1" Version="2.0" IssueInstant="${gmnow()}" Destination="${connection.slsUrl()}" InResponseTo="_ours">` +
        `<saml:Issuer>${SSO_IDP_ENTITY}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status></samlp:LogoutResponse>`;
    const query = `SAMLResponse=${urlencode(ssoDeflate(xml))}&SigAlg=${urlencode(XMLSecurityKey.RSA_SHA256)}`;
    const signature = ssoSignQuery(query, ssoSamlKeys().key);

    (await get(`${connection.slsUrl()}?${query}&Signature=${urlencode(signature)}`)).assertRedirect(ssoRoot('/login'));
});

test('the SLS address keeps no session and needs no CSRF token', async () => {
    const connection = await ssoSamlSignedIn();

    const response = await call('POST', connection.slsUrl(), { SAMLRequest: Buffer.from(ssoSignXml(ssoLogoutRequestXml(connection), ssoSamlKeys())).toString('base64') });

    response.assertOk();
    expect([...response.baseResponse.cookies]).toEqual([]);
});

test('a back-channel logout token ends the matching sessions', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });
    const tracked = await TrackedSsoSession.query().sole();

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: ssoLogoutToken() })).assertOk().assertHeader('Cache-Control', 'no-store, private');

    expect(await TrackedSsoSession.query().count()).toBe(0);
    (await get(ssoRoot('/settings/profile'))).assertRedirect(ssoRoot('/login'));
    await assertGuest();
    matchArray((await Activity.query().where('action', 'sso.logout_by_idp').sole()).meta, { via: 'oidc' });
    expect(Number.isInteger(tracked.id)).toBe(true);
});

test('a logout token with only sub ends every session of that person', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: ssoLogoutToken({ sid: null, sub: 'idp-user-1' }) })).assertOk();

    expect(await TrackedSsoSession.query().count()).toBe(0);
});

test('a logout token for another session answers 200 and ends nothing', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: ssoLogoutToken({ sid: 'someone-else' }) })).assertOk();

    expect(await TrackedSsoSession.query().count()).toBe(1);
});

pestTest(
    'logout tokens that don’t check out get a 400 and end nothing',
    {
        'signed with a key the provider doesn’t have': [() => ssoLogoutToken({}, 'stranger')],
        'another issuer': [() => ssoLogoutToken({ iss: 'https://evil.example.com' })],
        'another audience': [() => ssoLogoutToken({ aud: 'someone-else' })],
        'no logout event': [() => ssoLogoutToken({ events: { 'http://example.com/other': {} } })],
        'a nonce': [() => ssoLogoutToken({ nonce: 'n' })],
        'neither sid nor sub': [() => ssoLogoutToken({ sid: null })],
        'too old': [() => ssoLogoutToken({ iat: now().subHour().getTimestamp() })],
        'no jti': [() => ssoLogoutToken({ jti: null })],
        'not a JWT': [() => 'nope'],
        'alg none': [() => `${base64url('{"alg":"none"}')}.${base64url(phpJsonEncode({ iss: SSO_ISSUER, aud: 'serveros-client' }))}.`],
    },
    async (token: () => string) => {
        const workspace = await ssoWorkspace();
        await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });

        (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: token() })).assertStatus(400).assertJsonPath('error', 'invalid_request');

        expect(await TrackedSsoSession.query().count()).toBe(1);
    },
);

test('the same logout token works once', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace, { sid: 'kc-session-1' });
    const token = ssoLogoutToken({ jti: 'once' });

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: token })).assertOk();
    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: token })).assertStatus(400);
});

test('the back-channel address needs no CSRF token or session', async () => {
    const response = await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: 'a.b.c' });

    response.assertStatus(400);
    expect([...response.baseResponse.cookies]).toEqual([]);
});

test('the logout token ends sessions on every connection it checks out for, not just the first', async () => {
    const first = await ssoWorkspace();
    const second = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
    await ssoOidcSignIn(first, { sid: 'kc-session-1' });
    await logout();
    await ssoOidcSignIn(second, { sid: 'kc-session-1', email: 'ada@other.com', sub: 'idp-user-2' });
    await logout();
    expect(await TrackedSsoSession.query().count()).toBe(2);

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: ssoLogoutToken() })).assertOk();

    expect(await TrackedSsoSession.query().count()).toBe(0);
    expect((await Activity.query().where('action', 'sso.logout_by_idp').pluck<number>('workspace_id')).sort((a, b) => a - b)).toEqual([first.id, second.id].sort((a, b) => a - b));
});

test('a logout token only counts for connections that are on, in workspaces with SSO', async () => {
    const first = await ssoWorkspace();
    const second = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
    await ssoOidcSignIn(first, { sid: 'kc-session-1' });
    await logout();
    await ssoOidcSignIn(second, { sid: 'kc-session-1', email: 'ada@other.com', sub: 'idp-user-2' });
    await logout();
    await (await ssoConnection(second)).forceFill({ enabled: false }).save();

    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: ssoLogoutToken() })).assertOk();

    expect((await TrackedSsoSession.query().sole()).connection_id).toBe((await ssoConnection(second)).id);
});

pestTest(
    'a logout query naming a field twice is refused, so the value checked is the value used',
    {
        twice: [(url: string, evil: string) => `${url}&SAMLRequest=${evil}`],
        'encoded name': [(url: string, evil: string) => `${url}&SAML%52equest=${evil}`],
        'as an array': [(url: string, evil: string) => `${url}&SAMLRequest[]=${evil}`],
        'relay state twice': [(url: string, _evil: string) => `${url}&RelayState=other`],
        'request and response': [(url: string, evil: string) => `${url}&SAMLResponse=${evil}`],
    },
    async (tamper: (url: string, evil: string) => string) => {
        const connection = await ssoSamlSignedIn();
        const url = ssoLogoutRequestUrl(connection, { sessionIndexes: ['_some-other-session'] });
        const evil = urlencode(ssoDeflate(ssoLogoutRequestXml(connection)));

        (await get(tamper(url, evil))).assertStatus(400);

        expect(await TrackedSsoSession.query().count()).toBe(1);
        await assertAuthenticated();
    },
);

test('a posted LogoutRequest signed with SHA-1 is refused', async () => {
    const connection = await ssoSamlSignedIn();

    (await call('POST', connection.slsUrl(), { SAMLRequest: Buffer.from(ssoSignXml(ssoLogoutRequestXml(connection), ssoSamlKeys(), XMLSecurityKey.RSA_SHA1)).toString('base64') })).assertStatus(400);
    (
        await call('POST', connection.slsUrl(), {
            SAMLRequest: Buffer.from(ssoSignXml(ssoLogoutRequestXml(connection), ssoSamlKeys(), XMLSecurityKey.RSA_SHA256, XMLSecurityDSig.SHA1)).toString('base64'),
        })
    ).assertStatus(400);

    expect(await TrackedSsoSession.query().count()).toBe(1);
});

test('logouts by the IdP read as a sentence and sit under Security', () => {
    const line = ActivityLine.describe(new Activity({ action: 'sso.logout_by_idp', subject: 'Okta', meta: { via: 'saml' } }), true);

    expect(line.verb).toBe('was signed out by');
    expect(ActivityGroups.of('sso.logout_by_idp')).toBe('security');
});
