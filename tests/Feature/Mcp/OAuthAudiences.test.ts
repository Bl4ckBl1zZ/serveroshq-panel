/** tests/Feature/Mcp/OAuthAudiencesTest.php */
import { expect, test } from 'vitest';
import { challenge } from '@/server/http/controllers/Mcp/OAuthTokenController';
import type { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Scopes } from '@/server/mcp/Scopes';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import { Extensions, extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { OAuthAudience } from '@/server/support/Mcp/OAuthAudience';
import { OAuthConsent } from '@/server/support/Mcp/OAuthConsent';
import { OAuthGrant } from '@/server/support/Mcp/OAuthGrant';
import { OAuthPage } from '@/server/support/Mcp/OAuthPage';
import { WorkspaceAudience } from '@/server/support/Mcp/WorkspaceAudience';
import { UserFactory } from '@tests/factories';
import { actingAs, getJson, postJson, type AssertableInertia } from '@tests/harness';

class OAuthAudiencesTestNotes extends OAuthAudience {
    key(): string {
        return 'notes';
    }

    scopes(): string[] {
        return ['notes:read', 'notes:write'];
    }

    describe(): Record<string, { label: string; description: string }> {
        return {
            'notes:read': { label: 'See notes', description: 'Every note.' },
            'notes:write': { label: 'Change notes', description: 'Write notes, as you.' },
        };
    }

    normalise(requested: string | string[] | null): string[] {
        const list = Array.isArray(requested) ? requested : String(requested ?? '').trim().split(/\s+/);
        return this.scopes().filter((scope) => scope === 'notes:read' || list.includes(scope));
    }

    claims(resource: unknown): boolean {
        return resource === `${OAuth.issuer()}/notes/mcp`;
    }

    async consent(req: Request, user: User): Promise<OAuthConsent | HttpResponse> {
        if (user.name === 'Stranger') return OAuthPage.problem('Notes are only for the team.', req);
        const scope = req.query.scope;
        const requested = this.normalise(scope === undefined || scope === null ? '' : String(scope));

        return new OAuthConsent({ scopes: requested }, { notes: true, requested, scopes: this.describe(), account: user.email });
    }

    approve(_user: User, pending: Record<string, unknown>, choices: Record<string, unknown>): OAuthGrant {
        const scopes = ['notes:read'];
        if (choices.write && (pending.scopes as string[]).includes('notes:write')) scopes.push('notes:write');

        return new OAuthGrant(scopes, `${OAuth.issuer()}/notes/mcp`);
    }
}

async function audienceRequest(resource: string, scope: string): Promise<[McpOAuthClient, string, string]> {
    const clientId = (await postJson('/oauth/register', { client_name: 'Claude Code', redirect_uris: ['http://localhost:54321/callback'] })).assertCreated().json('client_id');
    const client = await McpOAuthClient.query().where('client_id', clientId).sole();
    const verifier = Str.random(64);
    const query = new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: 'http://localhost:54321/callback',
        code_challenge: challenge(verifier),
        code_challenge_method: 'S256',
        state: 'abc',
        scope,
        resource,
    });

    return [client, verifier, `/oauth/authorize?${query.toString()}`];
}

test('without a package’s audiences, the OAuth server only knows a workspace’s MCP server', async () => {
    setExtensions(new Extensions());

    expect(Object.keys(extensions().oauthAudiences())).toEqual([McpToken.WORKSPACE]);
    expect(extensions().oauthAudience(McpToken.WORKSPACE)).toBeInstanceOf(WorkspaceAudience);
    expect(extensions().oauthAudience('board')).toBeNull();
    (await getJson('/.well-known/oauth-authorization-server')).assertOk().assertJsonPath('scopes_supported', [...Scopes.ALL]);

    const [, , url] = await audienceRequest(`${OAuth.issuer()}/admin/board/mcp`, 'board:read board:write');
    const location = (await actingAs(await UserFactory.new().admin().create()).get(url)).assertRedirect().headers.get('location');
    expect(String(location).startsWith('http://localhost:54321/callback?error=invalid_target')).toBe(true);

    const user = await UserFactory.new().create();
    const client = await McpOAuthClient.query()
        .where('client_id', (await postJson('/oauth/register', { client_name: 'App', redirect_uris: ['https://claude.ai/cb'] })).json('client_id'))
        .sole();
    await McpToken.query().create({
        audience: 'board',
        user_id: user.id,
        mcp_oauth_client_id: client.id,
        kind: 'oauth',
        name: 'App',
        scopes: ['board:read'],
        token_hash: McpToken.hash('soa_x'),
        token_prefix: 'soa_x',
        refresh_hash: McpToken.hash('sor_old'),
        expires_at: now().addHour(),
        refresh_expires_at: now().addDays(30),
    });
    (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: 'sor_old', client_id: client.client_id })).assertStatus(400).assertJsonPath('error', 'invalid_grant');
});

test('a package’s audience gets its own consent page, codes, tokens and scopes', async () => {
    const ext = setExtensions(new Extensions());
    ext.addOAuthAudience(new OAuthAudiencesTestNotes());
    const user = await UserFactory.new().create();

    expect(Object.keys(ext.oauthAudiences())).toEqual([McpToken.WORKSPACE, 'notes']);
    (await getJson('/.well-known/oauth-authorization-server')).assertJsonPath('scopes_supported', [...Scopes.ALL, 'notes:read', 'notes:write']);

    const [client, verifier, url] = await audienceRequest(`${OAuth.issuer()}/notes/mcp`, 'notes:read notes:write workspace:write');
    (await actingAs(await UserFactory.new().create({ name: 'Stranger' })).get(url))
        .assertHeader('X-Frame-Options', 'DENY')
        .assertInertia((page: AssertableInertia) => page.where('problem', 'Notes are only for the team.'));

    let nonce: unknown = null;
    (await actingAs(user).get(url))
        .assertOk()
        .assertHeader('X-Frame-Options', 'DENY')
        .assertInertia((page: AssertableInertia) => {
            page.component('auth/OAuthAuthorize').where('notes', true).where('requested', ['notes:read', 'notes:write']).where('client.local', true).missing('fixedWorkspace');
            nonce = page.get('request');
        });
    const location = (await actingAs(user).post('/oauth/authorize', { request: nonce, decision: 'approve', write: true })).headers.get('location');
    const params = new URL(String(location)).searchParams;

    const tokens = (
        await postJson('/oauth/token', {
            grant_type: 'authorization_code',
            code: params.get('code'),
            client_id: client.client_id,
            redirect_uri: 'http://localhost:54321/callback',
            code_verifier: verifier,
            resource: `${OAuth.issuer()}/notes/mcp`,
        })
    )
        .assertOk()
        .assertJsonPath('scope', 'notes:read notes:write')
        .json() as Record<string, string>;
    const token = await McpToken.query().sole();
    expect(token.audience).toBe('notes');
    expect(token.workspace_id).toBeNull();

    (await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, scope: 'notes:read workspace:write' }))
        .assertOk()
        .assertJsonPath('scope', 'notes:read');
});

test('a package can’t take the workspace audience’s key', () => {
    expect(() =>
        new Extensions().addOAuthAudience(
            new (class extends OAuthAudiencesTestNotes {
                override key(): string {
                    return McpToken.WORKSPACE;
                }
            })(),
        ),
    ).toThrow(InvalidArgumentException);
});
