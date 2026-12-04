/**
 * tests/Pest.php helpers and TestCase::skipUnlessFortifyHas.
 *
 * mcpKey / mcpRequest / mcpCall / viewAsUrl / ownLogStore are real.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpToken, Scopes } from '@/server/models/McpToken';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogStore } from '@/server/support/Logs/LogStore';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { config } from '@/server/laravel/config';
import { hasRoute, route } from '@/server/http/router';
import { Impersonation } from '@/server/http/impersonation';
import { Inertia } from '@/server/http/inertia';
import { withHeaders } from './client';
import { testRoute } from './routes';
import type { TestResponse } from './TestResponse';

/** mcpKey($workspace, $user = owner, $scopes = Scopes::ALL): the plain key. */
export async function mcpKey(workspace: Workspace, user: User | null = null, scopes: string[] = [...Scopes.ALL]): Promise<string> {
    const owner = user ?? (await workspace.owner());
    if (!owner) throw new Error('The workspace has no owner.');
    const [, key] = await McpToken.issueKey(workspace, owner, 'Test key', scopes);
    return key;
}

/** mcpRequest(): a JSON-RPC call to the workspace's /mcp endpoint. */
export function mcpRequest(workspace: Workspace, key: string, method: string, params: Record<string, unknown> = {}, id: number | string = 1): Promise<TestResponse> {
    return withHeaders({ Authorization: `Bearer ${key}` }).postJson(`${workspace.url()}/mcp`, { jsonrpc: '2.0', id, method, params });
}

export interface McpCallResult {
    data: unknown;
    error: boolean;
    text: string;
}

/** mcpCall(): tools/call, asserting 200, returning { data, error, text }. */
export async function mcpCall(workspace: Workspace, key: string, tool: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    const response = (await mcpRequest(workspace, key, 'tools/call', { name: tool, arguments: args })).assertOk();
    const result = response.json('result') as { structuredContent?: unknown; content?: { text?: string }[]; isError?: boolean } | null;
    if (result === null || result === undefined) throw new Error(`JSON-RPC error: ${JSON.stringify(response.json('error'))}`);
    const text = result.content?.[0]?.text ?? '';
    return {
        data: result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? 'null'),
        error: Boolean(result.isError ?? false),
        text,
    };
}

/**
 * ownLogStore($workspace, $attributes): the workspace's own log store, a SQLite file in the
 * temp dir (tempnam), installed and enabled, with LogStore's caches flushed.
 */
export async function ownLogStore(workspace: Workspace, attributes: Record<string, unknown> = {}): Promise<WorkspaceLogStore> {
    const path = join(mkdtempSync(join(tmpdir(), 'serveros-logstore-')), 'logs.sqlite');
    writeFileSync(path, '');
    const store = new WorkspaceLogStore();
    store.forceFill({
        workspace_id: workspace.id, driver: 'sqlite', host: 'db.example.com', port: 5432,
        database: path, username: 'serveros', password: 'secret', enabled: true, ...attributes,
    });
    await store.save();
    await LogStore.install(store);
    await LogStore.flush();

    return store;
}

/**
 * viewAsUrl($user): the URL of a test route (`test.view-as`, registered once per test)
 * that starts View as for the signed-in admin, like the admin area's button.
 */
export function viewAsUrl(user: User): string {
    if (!hasRoute('test.view-as')) {
        testRoute(
            'post',
            'test/view-as/{user}',
            async (req) => {
                const reason = String((await req.validate({ reason: ['required', 'string', 'max:500'] })).reason ?? '').trim();
                await Impersonation.start(req, req.user<User>()!, req.routeParameter<User>('user'), reason);

                return Inertia.location(route('dashboard'));
            },
            { name: 'test.view-as', middleware: ['web', 'auth', 'verified', 'can:viewAdmin'], bindings: { user: 'App\\Models\\User' } },
        );
    }

    return `/test/view-as/${user.id}`;
}

/** TestCase::skipUnlessFortifyHas(): true when the test should be skipped. Use as `it.skipIf(...)` or `ctx.skip()`. */
export function fortifyLacks(feature: string): boolean {
    return !(config('fortify.features', []) as string[]).includes(feature);
}
