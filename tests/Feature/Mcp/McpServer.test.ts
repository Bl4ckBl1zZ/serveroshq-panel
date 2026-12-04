/** tests/Feature/Mcp/McpServerTest.php */
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { config as configValue } from '@/server/laravel/config';
import { McpContext } from '@/server/mcp/McpContext';
import { McpServer } from '@/server/mcp/McpServer';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { User } from '@/server/models/User';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { call, config, mcpCall, mcpKey, mcpRequest, postJson, withHeaders } from '@tests/harness';
import type { AssertableJson } from '@tests/harness';

test('without a token the server says how to sign in', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await postJson(`${workspace.url()}/mcp`, { jsonrpc: '2.0', id: 1, method: 'initialize' }))
        .assertUnauthorized()
        .assertHeader('WWW-Authenticate', `Bearer resource_metadata="https://${workspace.host()}/.well-known/oauth-protected-resource/${workspace.slug}/mcp"`);

    (await postJson(`https://${workspace.slug}.${configValue('app.domain')}/mcp`, { jsonrpc: '2.0', id: 1, method: 'initialize' }))
        .assertUnauthorized()
        .assertHeader('WWW-Authenticate', `Bearer resource_metadata="https://${workspace.slug}.${configValue('app.domain')}/.well-known/oauth-protected-resource/mcp"`);

    (await withHeaders({ Authorization: 'Bearer nope' }).postJson(`${workspace.url()}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' })).assertUnauthorized().assertHeader('WWW-Authenticate');
});

test('it initializes and answers pings without a session', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    (await mcpRequest(workspace, key, 'initialize', { protocolVersion: '2025-06-18', capabilities: [], clientInfo: { name: 'test', version: '1' } }))
        .assertOk()
        .assertJsonPath('result.protocolVersion', '2025-06-18')
        .assertJsonPath('result.serverInfo.name', 'serveros')
        .assertJsonPath('result.capabilities.tools.listChanged', false)
        .assertJson((json: AssertableJson) => json.where('result.instructions', (text: string) => text.includes('EXPERIMENTAL')).etc());

    (await mcpRequest(workspace, key, 'initialize', { protocolVersion: '1999-01-01' })).assertJsonPath('result.protocolVersion', McpServer.VERSIONS[0]);

    (await mcpRequest(workspace, key, 'ping')).assertOk().assertJsonPath('jsonrpc', '2.0');

    (await withHeaders({ Authorization: `Bearer ${key}` }).postJson(`${workspace.url()}/mcp`, { jsonrpc: '2.0', method: 'notifications/initialized' })).assertStatus(202);

    (await mcpRequest(workspace, key, 'no/such')).assertJsonPath('error.code', -32601);
    (await call('POST', `${workspace.url()}/mcp`, {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_AUTHORIZATION: `Bearer ${key}` }, '{nope')).assertStatus(400).assertJsonPath('error.code', -32700);
    (await withHeaders({ Authorization: `Bearer ${key}` }).get(`${workspace.url()}/mcp`)).assertStatus(405);
});

test('a key only works for its own workspace, and not once revoked', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    (await mcpRequest(other, key, 'ping')).assertUnauthorized();
    (await mcpRequest(workspace, key, 'ping')).assertOk();

    await (await McpToken.query().sole()).revoke();
    (await mcpRequest(workspace, key, 'ping')).assertUnauthorized();
});

test('it acts as the person with their role as it is now', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    const key = await mcpKey(workspace, viewer);

    const result = await mcpCall(workspace, key, 'get_workspace');
    const data = result.data as { you: { role: string; can: string[] } };
    expect(result.error).toBe(false);
    expect(data.you.role).toBe('Viewer');
    expect(data.you.can).toEqual([]);

    await workspace.members().detach(viewer.id);
    (await mcpRequest(workspace, key, 'ping')).assertForbidden();

    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    await viewer.forceFill({ suspended_at: now() }).save();
    (await mcpRequest(workspace, key, 'ping')).assertForbidden();
});

test('read-only connections only see read tools, and calls are logged with secrets hidden', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace, null, [Scopes.READ]);

    const tools = (await mcpRequest(workspace, key, 'tools/list')).assertOk().json('result.tools') as { name: string; annotations: { readOnlyHint: boolean }; inputSchema: { type: string } }[];
    expect(tools.map((t) => t.name)).toContain('get_workspace');
    expect(tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
    expect(tools[0].inputSchema.type).toBe('object');

    await mcpCall(workspace, key, 'get_workspace');
    (await mcpRequest(workspace, key, 'tools/call', { name: 'nope' })).assertJsonPath('error.code', -32602);

    const toolCall = await McpToolCall.query().sole();
    expect(toolCall.tool).toBe('get_workspace');
    expect(toolCall.ok).toBe(true);
    expect(toolCall.user_id).toBe(workspace.owner_id);

    expect(McpServer.redact({ env: { A: 'secret' }, name: 'web', nested: { password: 'x' } })).toEqual({ env: '[hidden]', name: 'web', nested: { password: '[hidden]' } });
    expect(McpServer.redact({ repo: 'https://bot:ghp_secret@github.com/you/app.git', url: 'https://example.com/a@b' })).toEqual({
        repo: 'https://[hidden]@github.com/you/app.git',
        url: 'https://example.com/a@b',
    });
});

test('each connection is rate limited', async () => {
    config({ 'mcp.rate_limit': 3 });
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    for (let i = 1; i <= 3; i++) {
        (await mcpRequest(workspace, key, 'ping')).assertOk();
    }
    (await mcpRequest(workspace, key, 'ping')).assertStatus(429).assertHeader('Retry-After');
});

test('workspaces that require two-factor need it for MCP too', async () => {
    const workspace = await WorkspaceFactory.new().create({ require_two_factor: true });
    const key = await mcpKey(workspace);

    (await mcpRequest(workspace, key, 'ping')).assertForbidden();
});

test('changes made through MCP are credited to the person, via MCP', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.owner()) as User;
    const context = new McpContext(workspace, owner, (await McpToken.issueKey(workspace, owner, 'Laptop', [...Scopes.ALL]))[0]);

    await context.record('service.rename', 'Shop');

    const activity = await Activity.query().sole();
    expect(activity.user_id).toBe(workspace.owner_id);
    expect(activity.meta).toEqual({ via: 'mcp', client: 'Laptop' });
});

test('browsers can reach it: CORS preflight', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await call('OPTIONS', `${workspace.url()}/mcp`)).assertNoContent().assertHeader('Access-Control-Allow-Origin', '*');
});

