/** App\Http\Controllers\Mcp\ServerCardController: `.well-known/mcp/server-card.json`, the workspace MCP server's card. */
import { config } from '@/server/laravel/config';
import { McpServer } from '@/server/mcp/McpServer';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { json, type JsonResponse } from '../../responses';
import type { Handler } from '../../types';

export function card(body: Record<string, unknown>): JsonResponse {
    return json(body, 200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' });
}

export const workspace: Handler = async () => {
    const domain = String(config('app.domain') ?? '');
    const site = String(config('app.url') ?? '').replace(/\/+$/, '');
    const tools = [...(await toolRegistry().all()).values()].map((tool) => tool.definition());

    return card({
        name: McpServer.NAME,
        title: 'ServerOS',
        version: McpServer.VERSION,
        description:
            'Run the servers you already own: machines, the apps and services on them, deploys, logs, uptime monitors, status pages, backups, OS updates and workflows. Each workspace has its own server, signed in with OAuth.',
        websiteUrl: site,
        documentationUrl: `https://docs.${domain}/guides/ai-apps`,
        serverInfo: { name: McpServer.NAME, title: 'ServerOS', version: McpServer.VERSION },
        remotes: [
            {
                type: 'streamable-http',
                url: `${Dashboard.root()}/{workspace}/mcp`,
                variables: {
                    workspace: {
                        description: `Your workspace’s name, as in its address: acme for ${Dashboard.host()}/acme.`,
                        isRequired: true,
                    },
                },
                supportedProtocolVersions: McpServer.VERSIONS,
            },
        ],
        capabilities: { tools: { listChanged: false } },
        authentication: {
            required: true,
            schemes: ['oauth2'],
            authorizationServer: site,
            metadata: `${site}/.well-known/oauth-authorization-server`,
        },
        tools,
    });
};
