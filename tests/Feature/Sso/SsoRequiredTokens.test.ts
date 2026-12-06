/** tests/Feature/Sso/SsoRequiredTokensTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { httpBuildQuery } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Scopes } from '@/server/mcp/Scopes';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoSession } from '@/server/sso/SsoSession';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { MetricsTokens } from '@/server/support/Metrics/MetricsTokens';
import { UserFactory } from '@tests/factories';
import { actingAs, config, get, getJson, mcpRequest, post, postJson, type AssertableInertia, type TestResponse } from '@tests/harness';
import { ssoConnection, ssoFakeOidc, ssoHost, ssoWorkspace } from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function requiredSsoWorkspace(require = true): Promise<[Workspace, User]> {
    const workspace = await ssoWorkspace();
    await workspace.forceFill({ require_sso: require }).save();
    const member = await UserFactory.new().create({ email: 'sam@acme.com' });
    await workspace.members().attach(member.id, { role: 'admin' });

    return [workspace, member];
}

/** The client, its PKCE verifier and the authorize address. */
async function requiredSsoAuthorize(workspace: Workspace | null): Promise<[McpOAuthClient, string, string]> {
    const response = (await postJson('/oauth/register', { client_name: 'An app', redirect_uris: ['https://app.example/oauth/callback'] })).assertCreated();
    const client = await McpOAuthClient.query().where('client_id', response.json('client_id')).sole();
    const verifier = Str.random(64);
    const query: Record<string, unknown> = {
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        state: 'xyz',
    };
    if (workspace !== null) query.resource = OAuth.resource(workspace);

    return [client, verifier, '/oauth/authorize?' + httpBuildQuery(query)];
}

async function requiredSsoSession(workspace: Workspace): Promise<Record<string, unknown>> {
    return { [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: (await ssoConnection(workspace)).id };
}

test('a session the dashboard turns away can’t connect an app to a workspace that requires SSO', async () => {
    const [workspace, member] = await requiredSsoWorkspace();
    const password = { [GoogleTeamAccess.VIA]: 'password' };
    (await actingAs(member).withSession(password).get(workspace.url())).assertInertia((page: AssertableInertia) => page.component('auth/SsoRequired'));

    // Asked for by the app, or picked from the list: neither is offered.
    const problem = `${workspace.name} asks you to sign in with SSO. Sign out, sign in that way, then connect again.`;
    let [, , url] = await requiredSsoAuthorize(workspace);
    (await actingAs(member).withSession(password).get(url)).assertOk().assertInertia((page: AssertableInertia) => page.where('problem', problem).missing('request'));
    [, , url] = await requiredSsoAuthorize(null);
    (await actingAs(member).withSession(password).get(url)).assertOk().assertInertia((page: AssertableInertia) => page.where('problem', problem).missing('request'));
    expect(await McpOAuthCode.query().exists()).toBe(false);

    // Signed in with SSO, the same person connects it.
    [, , url] = await requiredSsoAuthorize(workspace);
    let nonce: unknown = null;
    (await actingAs(member).withSession(await requiredSsoSession(workspace)).get(url)).assertOk().assertInertia((page: AssertableInertia) => {
        nonce = page.get('request') ?? null;
    });
    const location = (
        await actingAs(member)
            .withSession(await requiredSsoSession(workspace))
            .post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id, write: true })
    )
        .assertSessionHasNoErrors()
        .headers.get('location');
    const params = new URL(String(location)).searchParams;
    expect(typeof params.get('code')).toBe('string');
});

test('a consent page opened before SSO was required can’t be approved after', async () => {
    const [workspace, member] = await requiredSsoWorkspace(false);
    const password = { [GoogleTeamAccess.VIA]: 'password' };
    const [, , url] = await requiredSsoAuthorize(workspace);
    let nonce: unknown = null;
    (await actingAs(member).withSession(password).get(url)).assertOk().assertInertia((page: AssertableInertia) => {
        nonce = page.get('request') ?? null;
    });
    expect(nonce).not.toBeNull();

    await workspace.forceFill({ require_sso: true }).save();
    (await actingAs(member).withSession(password).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id, write: true })).assertSessionHasErrors({
        workspace: `${workspace.name} asks you to sign in with SSO.`,
    });
    expect(await McpOAuthCode.query().exists()).toBe(false);
});

test('keys and tokens of someone who has never signed in with SSO stop when SSO is required', async () => {
    const [workspace, member] = await requiredSsoWorkspace(false);
    const [, mcp] = await McpToken.issueKey(workspace, member, 'Agent', [Scopes.READ]);
    const [, apiKey] = await McpToken.issueKey(workspace, member, 'CI', [Scopes.READ], McpToken.API);
    const [, metricsToken] = await MetricsTokens.issue(workspace, member, 'Grafana');
    const [, owners] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'Owner', [Scopes.READ]);
    const api = (): Promise<TestResponse> => getJson('/api/v1/machines', { Authorization: `Bearer ${apiKey}` });
    const metrics = (): Promise<TestResponse> => get('/api/metrics', { Authorization: `Bearer ${metricsToken}` });

    (await mcpRequest(workspace, mcp, 'tools/list')).assertOk();
    (await api()).assertOk();
    (await metrics()).assertOk();

    await workspace.forceFill({ require_sso: true }).save();
    const why = `${workspace.name} requires SSO, and this account hasn’t signed in with it there.`;
    (await mcpRequest(workspace, mcp, 'tools/list')).assertStatus(403).assertJsonPath('error.message', why);
    (await api()).assertStatus(403).assertJsonPath('error.message', why);
    (await metrics()).assertStatus(403);
    (await mcpRequest(workspace, owners, 'tools/list')).assertOk();

    // Once the identity provider has signed them in here, what they hold works again.
    const identity = await (await ssoConnection(workspace)).identities().create({ user_id: member.id, subject: 'sam-1', email: member.email });
    (await mcpRequest(workspace, mcp, 'tools/list')).assertOk();
    (await api()).assertOk();
    (await metrics()).assertOk();

    // A connection that is switched off signs nobody in, so it speaks for nobody.
    await (await ssoConnection(workspace)).forceFill({ enabled: false }).save();
    (await mcpRequest(workspace, mcp, 'tools/list')).assertStatus(403);
    await (await ssoConnection(workspace)).forceFill({ enabled: true }).save();
    await identity.delete();
    (await api()).assertStatus(403);
});

test('turning Require SSO on disconnects the apps other members connected, and a refresh token doesn’t bring one back', async () => {
    const [workspace, member] = await requiredSsoWorkspace(false);
    const owner = await ownerOf(workspace);
    const client = await McpOAuthClient.query().create({ client_id: 'app-1', name: 'An app', redirect_uris: ['https://app.example/cb'] });
    const connect = (user: User, refresh: string): Promise<McpToken> =>
        McpToken.query().create({
            workspace_id: workspace.id,
            user_id: user.id,
            mcp_oauth_client_id: client.id,
            kind: 'oauth',
            name: 'An app',
            scopes: [Scopes.READ],
            token_hash: McpToken.hash(Str.random(40)),
            token_prefix: 'soa_',
            refresh_hash: McpToken.hash(refresh),
            expires_at: now().addHour(),
            refresh_expires_at: now().addDays(30),
        });
    const theirs = await connect(member, 'sor_theirs');
    const owners = await connect(owner, 'sor_owners');
    const [key] = await McpToken.issueKey(workspace, member, 'CI', [Scopes.READ], McpToken.API);
    const refresh = (token: string): Promise<TestResponse> => post('/oauth/token', { grant_type: 'refresh_token', refresh_token: token, client_id: 'app-1' });

    // Required by hand, without the switch: the app's refresh token is turned down while its owner couldn't get in.
    await workspace.forceFill({ require_sso: true }).save();
    (await refresh('sor_theirs')).assertStatus(400).assertJsonPath('error', 'invalid_grant');
    expect((await theirs.fresh())!.revoked_at).toBeNull();
    await workspace.forceFill({ require_sso: false }).save();

    (await actingAs(owner).put(ssoHost(workspace, '/settings/require-sso'), { require: true })).assertSessionHasNoErrors();

    expect((await workspace.fresh())!.require_sso).toBe(true);
    expect((await theirs.fresh())!.revoked_at).not.toBeNull();
    expect((await owners.fresh())!.revoked_at).toBeNull();
    expect((await key.fresh())!.revoked_at).toBeNull();
    (await refresh('sor_owners')).assertOk();
});
