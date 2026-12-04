/** tests/Feature/McpServerCardTest.php */
import { test } from 'vitest';
import { config } from '@/server/laravel/config';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { getJson } from '@tests/harness';

test('serveros.com has an MCP server card listing every tool of the workspace server', async () => {
    const count = (await toolRegistry().all()).size;

    (await getJson(`https://${config('app.domain')}/.well-known/mcp/server-card.json`))
        .assertOk()
        .assertHeader('Access-Control-Allow-Origin', '*')
        .assertJsonPath('name', 'serveros')
        .assertJsonPath('remotes.0.url', `https://cloud.${config('app.domain')}/{workspace}/mcp`)
        .assertJsonPath('authentication.required', true)
        .assertJsonCount(count, 'tools')
        .assertJsonStructure({ tools: { '*': ['name', 'title', 'description', 'inputSchema', 'annotations'] } });
});
