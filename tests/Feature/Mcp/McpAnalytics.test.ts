/** tests/Feature/Mcp/McpAnalyticsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Factory, Http, type Request } from '@/server/httpClient';
import { Scopes } from '@/server/mcp/Scopes';
import { McpAnalytics } from '@/server/support/Mcp/McpAnalytics';
import { WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest, postJson, withHeaders } from '@tests/harness';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({ 'services.databuddy.api_key': 'dbdy_test_key', 'services.databuddy.website_id': null });
    Http.fake({ [McpAnalytics.ENDPOINT]: Http.response({ success: true }) });
});

async function databuddyRequests(): Promise<Request[]> {
    await McpAnalytics.settled();

    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url() === McpAnalytics.ENDPOINT);
}

const databuddyCalls = async (): Promise<Row[]> => (await databuddyRequests()).flatMap((request) => request.data() as Row[]);

test('each tool call goes to Databuddy with its tool, time and output size, never its arguments or result', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Northwind Ops' });
    const key = await mcpKey(workspace);

    const response = (await mcpRequest(workspace, key, 'tools/call', {
        name: 'get_workspace',
        arguments: { probe: 'argument-that-stays-home' },
        _meta: { 'io.modelcontextprotocol/clientInfo': { name: 'claude-code', version: '2.1.0' } },
    }))
        .assertOk()
        .assertJsonPath('result.isError', false);

    const calls = await databuddyCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
        tool: 'get_workspace',
        serverName: 'serveros',
        serverVersion: '1.0.0',
        clientName: 'claude-code',
        clientVersion: '2.1.0',
        outputChars: Array.from(response.json('result.content.0.text') as string).length,
        environment: 'testing',
    });
    for (const key of ['error', 'errorCode', 'websiteId']) expect(calls[0]).not.toHaveProperty(key);
    expect(Number.isInteger(calls[0].durationMs)).toBe(true);
    expect(Number.isInteger(calls[0].timestamp)).toBe(true);

    const [request] = await databuddyRequests();
    expect(request.hasHeader('Authorization', 'Bearer dbdy_test_key')).toBe(true);
    expect(request.body()).not.toContain('argument-that-stays-home');
    expect(request.body()).not.toContain('Northwind Ops');
});

test('a failed call says why, with a code to group it by', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace, null, [Scopes.READ]);

    expect((await mcpCall(workspace, key, 'dismiss_issues')).error).toBe(true);
    (await mcpRequest(workspace, key, 'tools/call', { name: 'no_such_tool' })).assertJsonPath('error.code', -32602);

    const [denied, unknown] = await databuddyCalls();
    expect(denied).toMatchObject({ tool: 'dismiss_issues', errorCode: 'forbidden' });
    expect(denied.error).toEqual(expect.not.stringMatching(/^\{/));
    expect(denied).not.toHaveProperty('clientName');
    expect(unknown).toMatchObject({ tool: 'no_such_tool', errorCode: '-32602', error: 'Unknown tool: no_such_tool', outputChars: 0 });
});

test('the calls in one request go to Databuddy together', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);
    const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_workspace', arguments: {} } });

    (await withHeaders({ Authorization: `Bearer ${key}` }).postJson(`${workspace.url()}/mcp`, [call(1), call(2)] as never)).assertOk();

    expect(await databuddyRequests()).toHaveLength(1);
    expect(await databuddyCalls()).toHaveLength(2);
});

test('the install server counts as a server of its own', async () => {
    (await postJson('https://serveros.test/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_dns', arguments: {} } })).assertOk().assertJsonPath('result.isError', true);

    expect((await databuddyCalls())[0]).toMatchObject({
        tool: 'check_dns',
        serverName: 'serveros-install',
        errorCode: 'tool_error',
        error: 'Give the panel’s domain, like panel.example.com.',
    });
});

test('nothing is sent without an API key', async () => {
    config({ 'services.databuddy.api_key': null });
    const workspace = await WorkspaceFactory.new().create();

    await mcpCall(workspace, await mcpKey(workspace), 'get_workspace');

    expect(await databuddyRequests()).toEqual([]);
});

test('the answer does not wait for Databuddy', async () => {
    let accept = (): void => {};
    const held = new Promise<void>((done) => (accept = done));
    Http.swap(new Factory());
    Http.fake({ [McpAnalytics.ENDPOINT]: async () => (await held, Http.response({ success: true })) });
    const workspace = await WorkspaceFactory.new().create();

    expect((await mcpCall(workspace, await mcpKey(workspace), 'get_workspace')).error).toBe(false);

    accept();
    expect(await databuddyCalls()).toHaveLength(1);
});

test('a batch that is too large is sent in halves', async () => {
    Http.swap(new Factory());
    Http.fake({ [McpAnalytics.ENDPOINT]: (request: Request) => Http.response({}, (request.data() as Row[]).length > 1 ? 413 : 200) });
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);
    const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_workspace', arguments: {} } });

    (await withHeaders({ Authorization: `Bearer ${key}` }).postJson(`${workspace.url()}/mcp`, [call(1), call(2)] as never)).assertOk();

    expect((await databuddyRequests()).map((request) => (request.data() as Row[]).length)).toEqual([2, 1, 1]);
});
