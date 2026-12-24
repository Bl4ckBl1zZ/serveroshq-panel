/**
 * Check tool definitions against the Laravel dump in port/manifest/mcp_tools.json,
 * accounting for changes since the port.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { config } from '@tests/harness';
import { toolRegistry } from '@/server/mcp/ToolRegistry';

interface ManifestTool {
    name: string;
    title: string;
    description: string;
    scope: string;
    destructive: boolean;
    idempotent: boolean;
    openWorld: boolean;
    inputSchema: unknown;
}

const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../port/manifest/mcp_tools.json'), 'utf8')) as ManifestTool[];

// Descriptions changed since the port.
const reworded: Record<string, [string, string]> = {
    get_site_traffic: ['a point every 15 minutes for 24h', 'a point every minute for 1h, every 15 minutes for 24h'],
    list_status_pages: ['(Scale)', '(on plans that include it)'],
    list_workflows: ['the plan includes workflows (Pro or Scale)', 'the workspace’s plan includes workflows'],
    create_workflow: ['Needs the Pro or Scale plan', 'Needs a plan that includes workflows'],
    update_workflow: ['on the Pro or Scale plan', 'on a plan that includes workflows'],
};

function phpDescription(tool: ManifestTool): string {
    const change = reworded[tool.name];
    if (!change) return tool.description;
    expect(tool.description).toContain(change[0]);
    return tool.description.replace(change[0], change[1]);
}

// These take an existing tag, whose name can be 141 characters when it was made from a machine label.
const takesTag = ['update_tag', 'delete_tag', 'merge_tags', 'tag_resources', 'untag_resources', 'list_machines', 'list_projects'];

function phpInputSchema(tool: ManifestTool): unknown {
    if (takesTag.includes(tool.name)) {
        return JSON.parse(JSON.stringify(tool.inputSchema).replace(/("description":"[^"]*\bid or name(?:[^"\\]|\\.)*","maxLength":)100/g, '$1141'));
    }
    if (tool.name !== 'get_site_traffic') return tool.inputSchema;
    // The one-hour range was added after the port.
    const schema = tool.inputSchema as { properties: Record<string, unknown> };
    const range = { type: 'string', description: 'Choose 1h, 24h (the default), 7d or 30d.', enum: ['1h', '24h', '7d', '30d'] };
    return { ...schema, properties: { ...schema.properties, range } };
}

test('ported tools match the PHP definitions with the documented changes', async () => {
    // add_machine's description has the install command (installer, panel and releases URLs); the manifest was dumped with APP_URL http://localhost:8000.
    config({ 'daemon.install_url': 'http://localhost:8000/install.sh', 'daemon.panel_url': 'http://localhost:8000', 'daemon.releases_url': 'https://releases.serveros.com', 'daemon.panel_ca': null });
    const tools = [...(await toolRegistry().all()).values()];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
        const php = manifest.find((t) => t.name === tool.name());
        expect(php, tool.name()).toBeDefined();
        const definition = tool.definition();
        expect(JSON.stringify(definition)).toBe(
            JSON.stringify({
                name: php!.name,
                title: php!.title,
                description: phpDescription(php!),
                inputSchema: phpInputSchema(php!),
                annotations: { title: php!.title, readOnlyHint: php!.scope === 'workspace:read', destructiveHint: php!.destructive, idempotentHint: php!.idempotent, openWorldHint: php!.openWorld },
            }),
        );
    }
});
