/**
 * The ported tools' definitions (name, title, description, schema, annotations) are
 * byte-identical to PHP's (port/manifest/mcp_tools.json, dumped from Laravel).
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

test('every ported tool is defined exactly as in PHP', async () => {
    // add_machine's description names the installer URL; the manifest was dumped with APP_URL http://localhost:8000.
    config({ 'daemon.install_url': 'http://localhost:8000/install.sh' });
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
                description: php!.description,
                inputSchema: php!.inputSchema,
                annotations: { title: php!.title, readOnlyHint: php!.scope === 'workspace:read', destructiveHint: php!.destructive, idempotentHint: php!.idempotent, openWorldHint: php!.openWorld },
            }),
        );
    }
});
