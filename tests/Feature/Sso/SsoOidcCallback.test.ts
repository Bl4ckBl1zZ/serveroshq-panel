/** tests/Feature/Sso/SsoOidcCallbackTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, httpBuildQuery, type Request as HttpRequest } from '@/server/httpClient';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, pestTest, type TestResponse } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import { SSO_ISSUER, ssoConnection, ssoFakeDns, ssoHost, ssoIdToken, ssoOidcKeys, ssoQueryOf, ssoRoot, ssoWorkspace } from '@tests/Support/SsoHelpers';

const SSO_OTHER_ISSUER = 'https://login.other.example';

const globals: { tokenCalls: [string, Record<string, unknown>][]; issSupported: boolean; nonce: string | null } = { tokenCalls: [], issSupported: false, nonce: null };

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeDns();
    globals.tokenCalls = [];
    globals.issSupported = false;
    globals.nonce = null;
    Http.fake((request: HttpRequest) => {
        for (const issuer of [SSO_ISSUER, SSO_OTHER_ISSUER]) {
            if (request.url() === `${issuer}/.well-known/openid-configuration`) {
                return Http.response({
                    issuer,
                    authorization_endpoint: `${issuer}/authorize`,
                    token_endpoint: `${issuer}/token`,
                    jwks_uri: `${issuer}/jwks`,
                    authorization_response_iss_parameter_supported: globals.issSupported,
                });
            }
            if (request.url() === `${issuer}/jwks`) {
                return Http.response({ keys: [ssoOidcKeys().jwk] });
            }
            if (request.url() === `${issuer}/token`) {
                globals.tokenCalls.push([issuer, request.data() as Record<string, unknown>]);

                return Http.response({ access_token: 'at', token_type: 'Bearer', id_token: ssoIdToken({ iss: issuer, nonce: globals.nonce ?? 'none' }) });
            }
        }

        return Http.response('not found', 404);
    });
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

/** A second workspace whose connection points at another provider. */
function ssoCallbackOther(connection: Record<string, unknown> = {}): Promise<Workspace> {
    return ssoWorkspace('oidc', { issuer: SSO_OTHER_ISSUER, client_id: 'other-client', ...connection }, Plan.Business, 'other.example');
}

async function ssoCallbackStart(workspace: Workspace, query = ''): Promise<Record<string, string>> {
    const start = await get(ssoRoot(`/sso/${workspace.slug}${query}`));
    start.assertRedirect();
    const params = ssoQueryOf(start.headers.get('location')) as Record<string, string>;
    globals.nonce = params.nonce;

    return params;
}

async function ssoCallbackRefused(response: TestResponse): Promise<void> {
    response.assertRedirect(ssoRoot('/login')).assertSessionHas('oauth_error');
    expect(globals.tokenCalls).toEqual([]);
    await assertGuest();
}

test('each connection signs in on a redirect URI of its own', async () => {
    const workspace = await ssoWorkspace();
    const connection = await ssoConnection(workspace);

    const params = await ssoCallbackStart(workspace);

    expect(params.redirect_uri).toBe(ssoRoot('/sso/callback/' + connection.uid));
    expect(connection.ownRedirectUri()).toBe(params.redirect_uri);
    (await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1' }))).assertRedirect(workspace.url());
    expect(globals.tokenCalls).toHaveLength(1);
    expect(globals.tokenCalls[0][0]).toBe(SSO_ISSUER);
    expect(globals.tokenCalls[0][1].redirect_uri).toBe(params.redirect_uri);
});

test('a code that lands on one connection’s callback is never sent to another connection’s provider', async () => {
    const company = await ssoWorkspace();
    const other = await ssoCallbackOther();

    // The browser started a sign-in at the other connection, and its provider bounced it to the company's provider,
    // which answers on the only address registered for the company's client.
    const params = await ssoCallbackStart(other);
    const response = await get((await ssoConnection(company)).ownRedirectUri() + '?' + httpBuildQuery({ state: params.state, code: 'company-code' }));

    await ssoCallbackRefused(response);
    response.assertSessionHas('oauth_error', 'That sign-in came back to the wrong place. Start again.');
});

test('the shared callback takes nothing for a connection that has its own', async () => {
    const workspace = await ssoWorkspace();
    const params = await ssoCallbackStart(workspace);

    await ssoCallbackRefused(await get(ssoRoot('/sso/callback?' + httpBuildQuery({ state: params.state, code: 'c1' }))));
});

test('a connection made before this keeps signing in on the shared callback', async () => {
    const workspace = await ssoWorkspace('oidc', { shared_redirect_uri: true });
    const connection = await ssoConnection(workspace);

    let params = await ssoCallbackStart(workspace);
    expect(params.redirect_uri).toBe(ssoRoot('/sso/callback'));

    // Its own address is not in use yet, so an answer there is refused.
    await ssoCallbackRefused(await get(connection.ownRedirectUri() + '?' + httpBuildQuery({ state: params.state, code: 'c1' })));

    params = await ssoCallbackStart(workspace);
    (await get(ssoRoot('/sso/callback?' + httpBuildQuery({ state: params.state, code: 'c1' })))).assertRedirect(workspace.url());
    expect(globals.tokenCalls[0][1].redirect_uri).toBe(ssoRoot('/sso/callback'));
});

test('a sign-in started at a connection with its own callback is refused on the shared one, even when another connection still uses it', async () => {
    await ssoWorkspace('oidc', { shared_redirect_uri: true });
    const other = await ssoCallbackOther();

    const params = await ssoCallbackStart(other);

    await ssoCallbackRefused(await get(ssoRoot('/sso/callback?' + httpBuildQuery({ state: params.state, code: 'company-code' }))));
});

test('a test sign-in uses the connection’s own callback, and passing it retires the shared one', async () => {
    const workspace = await ssoWorkspace('oidc', { shared_redirect_uri: true });
    const connection = await ssoConnection(workspace);
    actingAs(await ownerOf(workspace));

    const params = await ssoCallbackStart(workspace, '?test=1&connection=' + connection.uid);
    expect(params.redirect_uri).toBe(connection.ownRedirectUri());
    (await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1' }))).assertRedirect();

    await connection.refresh();
    expect(connection.shared_redirect_uri).toBe(false);
    expect(connection.tested_at).not.toBeNull();
    await logout();
    expect((await ssoCallbackStart(workspace)).redirect_uri).toBe(connection.ownRedirectUri());
});

pestTest(
    'pointing a connection at another provider or client moves it to its own callback',
    {
        issuer: [{ issuer: SSO_OTHER_ISSUER }],
        client: [{ client_id: 'another-client' }],
    } as Record<string, [Record<string, string>]>,
    async (change) => {
        const workspace = await ssoWorkspace('oidc', { shared_redirect_uri: true });
        const connection = await ssoConnection(workspace);

        (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, '/settings/sso/' + connection.uid), change)).assertSessionHasNoErrors();

        expect((await connection.refresh()).shared_redirect_uri).toBe(false);
    },
);

test('a response that names another issuer is refused before the code is used', async () => {
    const workspace = await ssoWorkspace();
    const params = await ssoCallbackStart(workspace);

    await ssoCallbackRefused(await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1', iss: SSO_OTHER_ISSUER })));
});

test('a response that names the right issuer signs in', async () => {
    globals.issSupported = true;
    const workspace = await ssoWorkspace();
    const params = await ssoCallbackStart(workspace);

    (await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1', iss: SSO_ISSUER }))).assertRedirect(workspace.url());
    await assertAuthenticatedAs(await User.query().where('email', 'ada@acme.com').sole());
});

test('a provider that says it names itself must do so', async () => {
    globals.issSupported = true;
    const workspace = await ssoWorkspace();
    const params = await ssoCallbackStart(workspace);

    await ssoCallbackRefused(await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1' })));
});

test('a sign-in started before the connection was pointed elsewhere is refused', async () => {
    const workspace = await ssoWorkspace();
    const params = await ssoCallbackStart(workspace);
    await (await ssoConnection(workspace)).forceFill({ issuer: SSO_OTHER_ISSUER, discovery: null }).save();

    await ssoCallbackRefused(await get(params.redirect_uri + '?' + httpBuildQuery({ state: params.state, code: 'c1' })));
});

test('the settings page shows each connection its own redirect URI', async () => {
    const workspace = await ssoWorkspace('oidc', { shared_redirect_uri: true });
    const connection = await ssoConnection(workspace);

    expect(await connection.toPageProps()).toMatchObject({ redirectUri: ssoRoot('/sso/callback/' + connection.uid), sharedRedirectUri: true });
    expect(WorkspaceSsoConnection.redirectUri()).toBe(ssoRoot('/sso/callback'));
});
