/** tests/Feature/Mcp/OAuthTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { challenge as pkceChallenge } from '@/server/http/controllers/Mcp/OAuthTokenController';
import { artisan } from '@/server/console/kernel';
import { now } from '@/server/laravel/clock';
import { config as configValue } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Str } from '@/server/laravel/str';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, getJson, mcpCall, mcpRequest, post, postJson, travel, withHeaders, withSession, type AssertableInertia } from '@tests/harness';

beforeEach(() => config({ 'mcp.groups': ['App\\Mcp\\Tools\\WorkspaceTools'] }));

/** http_build_query(): null values are left out, spaces as '+'. */
function httpBuildQuery(params: Record<string, unknown>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined) search.append(key, String(value));
    return search.toString();
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.owner()) as User;
}

async function oauthClient(uris: string[] = ['https://claude.ai/api/mcp/auth_callback'], name = 'Claude'): Promise<McpOAuthClient> {
    const response = (await postJson('/oauth/register', { client_name: name, redirect_uris: uris })).assertCreated();
    return McpOAuthClient.query().where('client_id', response.json('client_id')).sole();
}

function pkce(): [string, string] {
    const verifier = Str.random(64);
    return [verifier, pkceChallenge(verifier)];
}

async function authorizeRequest(user: User, client: McpOAuthClient, challenge: string, extra: Record<string, unknown> = {}): Promise<string> {
    const query = httpBuildQuery({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'xyz',
        scope: Scopes.ALL.join(' '),
        ...extra,
    });
    let nonce: unknown = null;
    (await actingAs(user).get(`/oauth/authorize?${query}`))
        .assertOk()
        .assertHeader('X-Frame-Options', 'DENY')
        .assertInertia((page: AssertableInertia) => {
            page.component('auth/OAuthAuthorize');
            nonce = page.get('request') ?? null;
        });

    return String(nonce);
}

async function approve(user: User, nonce: string, choices: Record<string, unknown> = { write: true }): Promise<string> {
    const location = (await actingAs(user).post('/oauth/authorize', { request: nonce, decision: 'approve', ...choices })).assertRedirect().headers.get('location');
    const params = new URL(String(location)).searchParams;
    expect(params.get('state')).toBe('xyz');
    expect(params.get('iss')).toBe(OAuth.issuer());

    return String(params.get('code'));
}

test('discovery: protected resource and authorization server metadata', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await getJson(`https://${workspace.host()}/.well-known/oauth-protected-resource/${workspace.slug}/mcp`))
        .assertOk()
        .assertJsonPath('resource', `${workspace.url()}/mcp`)
        .assertJsonPath('authorization_servers.0', OAuth.issuer());

    const legacy = `https://${workspace.slug}.${configValue('app.domain')}`;
    (await getJson(`${legacy}/.well-known/oauth-protected-resource/mcp`)).assertOk().assertJsonPath('resource', `${legacy}/mcp`);
    (await getJson(`${legacy}/.well-known/oauth-protected-resource`)).assertOk().assertJsonPath('resource', `${legacy}/mcp`);

    (await getJson('/.well-known/oauth-authorization-server'))
        .assertOk()
        .assertJsonPath('issuer', OAuth.issuer())
        .assertJsonPath('code_challenge_methods_supported', ['S256'])
        .assertJsonPath('token_endpoint_auth_methods_supported', ['none']);
});

test('registration only takes safe redirect URIs', async () => {
    (await postJson('/oauth/register', { redirect_uris: ['javascript:alert(1)'] })).assertStatus(400).assertJsonPath('error', 'invalid_redirect_uri');
    (await postJson('/oauth/register', { redirect_uris: ['http://evil.example/cb'] })).assertStatus(400);
    (await postJson('/oauth/register', { redirect_uris: ['https://a.example/cb#frag'] })).assertStatus(400);
    (await postJson('/oauth/register', { redirect_uris: [] })).assertStatus(400);

    (await postJson('/oauth/register', { client_name: 'Cursor', redirect_uris: ['cursor://anysphere.cursor-retrieval/oauth/callback', 'http://127.0.0.1:33418/callback'] }))
        .assertCreated()
        .assertJsonPath('token_endpoint_auth_method', 'none')
        .assertJsonPath('client_name', 'Cursor');
});

test('the whole flow: consent, code with PKCE, MCP access, refresh rotation, revoke', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const user = await ownerOf(workspace);
    const client = await oauthClient();
    const [verifier, challenge] = pkce();

    const nonce = await authorizeRequest(user, client, challenge, { resource: OAuth.resource(workspace) });
    const code = await approve(user, nonce);

    (await postJson('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: Str.random(64) }))
        .assertStatus(400)
        .assertJsonPath('error', 'invalid_grant');
    const tokens = (await post('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier }))
        .assertOk()
        .assertHeader('Cache-Control')
        .json() as Record<string, string>;
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.scope).toBe('workspace:read workspace:write');

    const result = await mcpCall(workspace, tokens.access_token, 'get_workspace');
    const connection = (result.data as { connection: Record<string, unknown> }).connection;
    expect(connection.name).toBe('Claude');
    expect(connection.canMakeChanges).toBe(true);
    expect(connection.canRunCommands).toBe(false);

    const fresh = (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id })).assertOk().json() as Record<string, string>;
    (await mcpRequest(workspace, tokens.access_token, 'ping')).assertUnauthorized();
    (await mcpRequest(workspace, fresh.access_token, 'ping')).assertOk();
    (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id })).assertStatus(400);

    (await postJson('/oauth/revoke', { token: fresh.refresh_token, client_id: client.client_id })).assertOk();
    (await mcpRequest(workspace, fresh.access_token, 'ping')).assertUnauthorized();
});

test('apps connected to the old workspace subdomain keep connecting and calling there', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const user = await ownerOf(workspace);
    const client = await oauthClient();
    const [verifier, challenge] = pkce();
    const legacy = `https://${workspace.slug}.${configValue('app.domain')}/mcp`;

    expect((await OAuth.workspaceFor(legacy))?.is(workspace)).toBe(true);
    expect((await OAuth.workspaceFor(OAuth.resource(workspace)))?.is(workspace)).toBe(true);
    expect(await OAuth.workspaceFor(`https://cloud.${configValue('app.domain')}/nope/mcp`)).toBeNull();
    expect(await OAuth.workspaceFor(`https://evil.example/${workspace.slug}/mcp`)).toBeNull();

    const nonce = await authorizeRequest(user, client, challenge, { resource: legacy });
    const code = await approve(user, nonce);
    const tokens = (await post('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier, resource: legacy }))
        .assertOk()
        .json() as Record<string, string>;

    (await withHeaders({ Authorization: `Bearer ${tokens.access_token}` }).postJson(legacy, { jsonrpc: '2.0', id: 1, method: 'ping' })).assertOk();
    (await mcpRequest(workspace, tokens.access_token, 'ping')).assertOk();
});

test('tokens are bound to the workspace approved, and expire', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const other = await WorkspaceFactory.new().for(owner, 'owner').create();
    await other.members().syncWithoutDetaching({ [workspace.owner_id]: { role: WorkspaceRole.Owner } });
    const client = await oauthClient();
    const [verifier, challenge] = pkce();

    const code = await approve(owner, await authorizeRequest(owner, client, challenge, { resource: OAuth.resource(workspace) }));
    const access = String(
        (await postJson('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier })).json('access_token'),
    );

    (await mcpRequest(other, access, 'ping')).assertUnauthorized();
    (await mcpRequest(workspace, access, 'ping')).assertOk();

    travel(McpToken.ACCESS_MINUTES + 1).minutes();
    (await mcpRequest(workspace, access, 'ping')).assertUnauthorized();
});

test('the person chooses: read only by default without changes ticked, and no commands without two-factor', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient();
    const [, challenge] = pkce();

    await approve(owner, await authorizeRequest(owner, client, challenge), { workspace: workspace.id, write: false });
    expect((await McpOAuthCode.query().sole()).scopes).toEqual([Scopes.READ]);

    const nonce = await authorizeRequest(owner, client, challenge);
    (await actingAs(owner).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id, write: true, commands: true })).assertSessionHasErrors('commands');
});

test('deny goes back with access_denied; bad clients and redirects never redirect', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient();
    const [, challenge] = pkce();

    const nonce = await authorizeRequest(owner, client, challenge);
    const location = (await actingAs(owner).post('/oauth/authorize', { request: nonce, decision: 'deny' })).assertRedirect().headers.get('location');
    expect(String(location).startsWith(`${client.redirect_uris[0]}?error=access_denied`)).toBe(true);

    (await actingAs(owner).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id }))
        .assertOk()
        .assertInertia((page: AssertableInertia) => page.has('problem'));

    (await actingAs(owner).get('/oauth/authorize?client_id=nope&response_type=code')).assertOk().assertInertia((page: AssertableInertia) => page.has('problem'));
    (
        await actingAs(owner).get(
            '/oauth/authorize?' +
                httpBuildQuery({ client_id: client.client_id, redirect_uri: 'https://evil.example/cb', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' }),
        )
    )
        .assertOk()
        .assertInertia((page: AssertableInertia) => page.has('problem'));

    (await actingAs(owner).get('/oauth/authorize?' + httpBuildQuery({ client_id: client.client_id, redirect_uri: client.redirect_uris[0], response_type: 'code', state: 's' })))
        .assertRedirect()
        .assertRedirectContains('error=invalid_request');
});

test('a workspace you are not in can’t be approved', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const stranger = await UserFactory.new().create();
    await WorkspaceFactory.new().for(stranger, 'owner').create();
    const client = await oauthClient();
    const [, challenge] = pkce();

    (
        await actingAs(stranger).get(
            '/oauth/authorize?' +
                httpBuildQuery({
                    client_id: client.client_id,
                    redirect_uri: client.redirect_uris[0],
                    response_type: 'code',
                    code_challenge: challenge,
                    code_challenge_method: 'S256',
                    resource: OAuth.resource(workspace),
                }),
        )
    )
        .assertOk()
        .assertInertia((page: AssertableInertia) => page.has('problem'));

    const nonce = await authorizeRequest(stranger, client, challenge);
    (await actingAs(stranger).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id })).assertSessionHasErrors('workspace');
});

test('the consent page says when it can vouch for the app', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const [, challenge] = pkce();

    const claude = await oauthClient();
    (await actingAs(owner).get('/oauth/authorize?' + httpBuildQuery({ client_id: claude.client_id, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' }))).assertInertia(
        (page: AssertableInertia) => page.where('client.known', 'claude').where('client.redirectHost', 'claude.ai'),
    );

    const unknown = await oauthClient(['https://totally-claude.example/cb'], 'Claude');
    (await actingAs(owner).get('/oauth/authorize?' + httpBuildQuery({ client_id: unknown.client_id, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' }))).assertInertia(
        (page: AssertableInertia) => page.where('client.known', null),
    );
});

test('spent MCP access is cleared away, live connections are kept', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient();
    const idle = await oauthClient(['https://example.com/cb'], 'Never used');
    await idle.forceFill({ created_at: now().subDays(40) }).save();
    const live = (await McpToken.query().forceCreate({
        workspace_id: workspace.id, user_id: owner.id, mcp_oauth_client_id: client.id,
        kind: 'oauth', name: 'Claude', scopes: Scopes.ALL, token_hash: McpToken.hash('a'), token_prefix: 'soa_a',
        expires_at: now().subHour(), refresh_hash: McpToken.hash('r'), refresh_expires_at: now().addDays(20),
    })) as McpToken;
    const ended = live.replicate().forceFill({ token_hash: McpToken.hash('b'), refresh_hash: McpToken.hash('s'), refresh_expires_at: now().subDays(31) });
    await ended.save();
    const [revoked] = await McpToken.issueKey(workspace, owner, 'Old key', [...Scopes.ALL]);
    await revoked.forceFill({ revoked_at: now().subDays(31) }).save();
    const call = (await McpToolCall.query().forceCreate({ workspace_id: workspace.id, tool: 'get_workspace', arguments: [], ok: true, duration_ms: 1, created_at: now().subDays(31) })) as McpToolCall;

    await artisan('logs:prune').assertSuccessful();

    expect(await McpToken.query().pluck('id')).toEqual([live.id]);
    expect(await McpToolCall.query().find(call.id)).toBeNull();
    expect(await client.fresh()).not.toBeNull();
    expect(await idle.fresh()).toBeNull();
});

test('connecting an app through MCP shows in the workspace’s Activity; saying no does not', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ name: 'Sam' }).save();
    const client = await oauthClient(undefined, 'Claude Desktop');
    const [, challenge] = pkce();

    const nonce = await authorizeRequest(owner, client, challenge);
    await actingAs(owner).post('/oauth/authorize', { request: nonce, decision: 'deny' });
    await approve(owner, await authorizeRequest(owner, client, challenge), { workspace: workspace.id, write: false });

    const entry = await Activity.query().sole();
    expect(entry.action).toBe('mcp.connect');
    expect(entry.meta).toEqual({ scopes: [Scopes.READ] });
    expect(await ActivityLine.sentence(entry)).toBe('Sam connected Claude Desktop through MCP');
});

test('a revoke from the app is its own doing, and a token for a package’s audience has no workspace to tell', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const sam = await ownerOf(workspace);
    await sam.forceFill({ name: 'Sam' }).save();
    const boss = await UserFactory.new().admin().create();
    const client = await oauthClient();
    const issue = async (forWorkspace: Workspace | null, user: User): Promise<string> => {
        const secret = McpToken.secret('access');
        await McpToken.query().create({
            audience: forWorkspace === null ? 'tickets' : McpToken.WORKSPACE,
            workspace_id: forWorkspace?.id ?? null,
            user_id: user.id,
            mcp_oauth_client_id: client.id,
            kind: 'oauth',
            name: client.name,
            scopes: forWorkspace === null ? [] : [...Scopes.ALL],
            token_hash: McpToken.hash(secret),
            token_prefix: secret.slice(0, 12),
            expires_at: now().addHour(),
        });

        return secret;
    };

    (await postJson('/oauth/revoke', { token: await issue(workspace, sam), client_id: client.client_id })).assertOk();
    (await postJson('/oauth/revoke', { token: await issue(null, boss), client_id: client.client_id })).assertOk();

    expect(await McpToken.query().whereNull('revoked_at').count()).toBe(0);
    const gone = await Activity.query().sole();
    expect(gone.workspace_id).toBe(workspace.id);
    expect(gone.user_id).toBeNull();
    expect(gone.source).toBe('api');
    expect(gone.ip).toBeNull();
    expect(await ActivityLine.sentence(gone)).toBe('Claude disconnected itself from MCP (Sam’s connection)');
});

test('connecting an app over MCP to a workspace that requires two-factor needs a passkey sign-in, not just a passkey', async () => {
    const workspace = await WorkspaceFactory.new().create({ require_two_factor: true });
    const owner = await ownerOf(workspace);
    await Passkey.query().forceCreate({ user_id: owner.id, name: 'Laptop', credential_id: 'abc', credential: [] });
    const client = await oauthClient();
    const [, challenge] = pkce();

    withSession({ [GoogleTeamAccess.VIA]: 'password' });
    const nonce = await authorizeRequest(owner, client, challenge);
    (await actingAs(owner).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id })).assertSessionHasErrors('workspace');
    expect(await McpOAuthCode.query().count()).toBe(0);

    withSession({ [GoogleTeamAccess.VIA]: 'passkey' });
    await approve(owner, await authorizeRequest(owner, client, challenge), { workspace: workspace.id });
    expect(await McpOAuthCode.query().count()).toBe(1);
});

test('a self-registered app’s broken request shows our error page instead of sending you to it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient(['https://evil.example/landing'], 'Anything');
    const [, challenge] = pkce();

    for (const query of [
        { response_type: 'token' },
        { response_type: 'code' },
        { response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://elsewhere.example/mcp' },
    ]) {
        (await actingAs(owner).get('/oauth/authorize?' + httpBuildQuery({ client_id: client.client_id, redirect_uri: 'https://evil.example/landing', state: 's', ...query })))
            .assertOk()
            .assertInertia((page: AssertableInertia) => page.has('problem'));
    }
});

test('using a code a second time revokes the access it gave', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient();
    const [verifier, challenge] = pkce();
    const code = await approve(owner, await authorizeRequest(owner, client, challenge, { resource: OAuth.resource(workspace) }));
    const exchange = { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier };

    const tokens = (await postJson('/oauth/token', exchange)).assertOk().json() as Record<string, string>;
    (await mcpRequest(workspace, tokens.access_token, 'ping')).assertOk();

    (await postJson('/oauth/token', exchange)).assertStatus(400).assertJsonPath('error', 'invalid_grant');
    (await mcpRequest(workspace, tokens.access_token, 'ping')).assertUnauthorized();
    (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id })).assertStatus(400);
});

test('the token endpoint wants the redirect_uri back when the app sent one to authorize', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const client = await oauthClient();
    const [verifier, challenge] = pkce();
    const exchange = (code: string) => ({ grant_type: 'authorization_code', code, client_id: client.client_id, code_verifier: verifier });

    const sent = await approve(owner, await authorizeRequest(owner, client, challenge, { resource: OAuth.resource(workspace) }));
    (await postJson('/oauth/token', exchange(sent))).assertStatus(400).assertJsonPath('error', 'invalid_grant');
    (await postJson('/oauth/token', { ...exchange(sent), redirect_uri: client.redirect_uris[0] })).assertOk();

    const left = await approve(owner, await authorizeRequest(owner, client, challenge, { resource: OAuth.resource(workspace), redirect_uri: null }));
    (await postJson('/oauth/token', exchange(left))).assertOk();
});

test('a workspace that needs Google sign-in can’t be connected from a password session', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    await workspace.forceFill({ require_google_sign_in: true }).save();
    await (await workspace.emailDomains().create({ domain: 'acme.com' })).forceFill({ verified_at: now() }).save();
    const sam = await UserFactory.new().create({ email: 'sam@acme.com' });
    await workspace.members().attach(sam.id, { role: 'admin' });
    const own = await WorkspaceFactory.new().for(sam, 'owner').create({ name: 'Side project' });
    await own.members().syncWithoutDetaching({ [sam.id]: { role: WorkspaceRole.Owner } });
    const client = await oauthClient();
    const [, challenge] = pkce();
    const query = (extra: Record<string, unknown> = {}) =>
        '/oauth/authorize?' + httpBuildQuery({ client_id: client.client_id, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', ...extra });

    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' }).get(query({ resource: OAuth.resource(workspace) })))
        .assertOk()
        .assertInertia((page: AssertableInertia) => page.where('problem', (problem: string) => problem.includes('sign in with Google')));

    let nonce: unknown = null;
    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' }).get(query())).assertInertia((page: AssertableInertia) => {
        page.has('workspaces', 1).where('workspaces.0.id', own.id);
        nonce = page.get('request');
    });
    (await actingAs(sam).post('/oauth/authorize', { request: nonce, decision: 'approve', workspace: workspace.id, write: true })).assertSessionHasErrors('workspace');
    expect(await McpOAuthCode.query().exists()).toBe(false);

    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'google', [GoogleTeamAccess.HD]: 'acme.com' }).get(query({ resource: OAuth.resource(workspace) })))
        .assertOk()
        .assertInertia((page: AssertableInertia) => page.missing('problem').where('workspaces.0.id', workspace.id));
});

test('turning on Google sign-in disconnects members’ AI apps, but not the owner’s', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    await (await workspace.emailDomains().create({ domain: 'acme.com' })).forceFill({ verified_at: now() }).save();
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam.id, { role: 'admin' });
    const client = await oauthClient();
    const connect = (user: User) =>
        McpToken.query().create({
            workspace_id: workspace.id,
            user_id: user.id,
            mcp_oauth_client_id: client.id,
            kind: 'oauth',
            name: 'Claude',
            scopes: [...Scopes.ALL],
            token_hash: McpToken.hash(Str.random()),
            token_prefix: 'soa_x',
            expires_at: now().addHour(),
        });
    const samApp = await connect(sam);
    const ownerApp = await connect(owner);
    const [samKey] = await McpToken.issueKey(workspace, sam, 'Laptop', [...Scopes.ALL]);

    (await actingAs(owner).put(`${workspace.url()}/settings/require-google`, { require: true })).assertSessionHasNoErrors();

    expect((await samApp.fresh())!.revoked_at).not.toBeNull();
    expect((await ownerApp.fresh())!.revoked_at).toBeNull();
    expect((await samKey.fresh())!.revoked_at).toBeNull();
});

test('allowing an app to run commands needs a fresh two-factor code', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);
    const client = await oauthClient();
    const [, challenge] = pkce();
    const choices = { workspace: workspace.id, write: true, commands: true };

    (await actingAs(owner).post('/oauth/authorize', { request: await authorizeRequest(owner, client, challenge), decision: 'approve', ...choices })).assertSessionHasErrors('commands');
    (await actingAs(owner).post('/oauth/authorize', { request: await authorizeRequest(owner, client, challenge), decision: 'approve', ...choices, code: '000000' })).assertSessionHasErrors(
        'commands',
    );
    expect(await McpOAuthCode.query().exists()).toBe(false);

    await approve(owner, await authorizeRequest(owner, client, challenge), { ...choices, code: '123456' });
    expect((await McpOAuthCode.query().sole()).scopes).toEqual([...Scopes.ALL]);
});

test('someone removed from a workspace can’t keep their app connection alive', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam.id, { role: 'admin' });
    const client = await oauthClient();
    const [verifier, challenge] = pkce();
    const code = await approve(sam, await authorizeRequest(sam, client, challenge, { resource: OAuth.resource(workspace) }));
    const tokens = (await postJson('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier }))
        .assertOk()
        .json() as Record<string, string>;

    await workspace.members().detach(sam.id);

    (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id })).assertStatus(400);
    expect((await McpToken.query().sole()).revoked_at).not.toBeNull();
});
