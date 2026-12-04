/** tests/Feature/Mcp/McpUsageTest.php */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { McpUsage } from '@/server/support/Mcp/McpUsage';
import { WorkspaceFactory } from '@tests/factories';
import { mcpCall, mcpKey, mcpRequest, travelTo } from '@tests/harness';

async function usedCalls(workspace: Workspace, calls: number): Promise<void> {
    const at = now().format('Y-m-d H:i:s');
    const exists = await db().selectFrom('mcp_usage').select('id').where('workspace_id', '=', workspace.id).where('period', '=', McpUsage.period()).executeTakeFirst();
    if (exists) {
        await db().updateTable('mcp_usage').set({ calls, created_at: at, updated_at: at }).where('id', '=', exists.id).execute();
    } else {
        await db().insertInto('mcp_usage').values({ workspace_id: workspace.id, period: McpUsage.period(), calls, created_at: at, updated_at: at }).execute();
    }
}

test('each plan comes with AI tool calls, and a trial gets Pro’s', async () => {
    expect(Plan.mcpCallLimit(Plan.Essential)).toBe(500);
    expect(Plan.mcpCallLimit(Plan.Pro)).toBe(2500);
    expect(Plan.mcpCallLimit(Plan.Business)).toBe(10000);

    expect((await WorkspaceFactory.new().create()).mcpCallLimit()).toBe(2500);
    expect((await WorkspaceFactory.new().onPlan(Plan.Essential).create()).mcpCallLimit()).toBe(500);
    expect((await WorkspaceFactory.new().trialExpired().create()).mcpCallLimit()).toBe(0);
});

test('a tool call that works counts once; failures, lists and pings don’t', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = await mcpKey(workspace);

    (await mcpRequest(workspace, key, 'ping')).assertOk();
    (await mcpRequest(workspace, key, 'tools/list')).assertOk();
    expect(await McpUsage.used(workspace)).toBe(0);

    expect((await mcpCall(workspace, key, 'get_workspace')).error).toBe(false);
    expect(await McpUsage.used(workspace)).toBe(1);

    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'nope' })).error).toBe(true);
    expect(await McpUsage.used(workspace)).toBe(1);

    const result = await mcpCall(workspace, key, 'get_workspace');
    expect((result.data as { workspace: { aiToolCalls: Record<string, unknown> } }).workspace.aiToolCalls).toMatchObject({ used: 2, limit: 2500 });
});

test('claiming a call takes one only while there are some left, and a failed call gives it back', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    await usedCalls(workspace, 499);

    expect(await McpUsage.claim(workspace)).toBe(McpUsage.period());
    expect(await McpUsage.claim(workspace)).toBeNull();
    expect(await McpUsage.used(workspace)).toBe(500);

    await McpUsage.release(workspace, McpUsage.period());
    expect(await McpUsage.used(workspace)).toBe(499);

    const key = await mcpKey(workspace);
    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'nope' })).error).toBe(true);
    expect(await McpUsage.used(workspace)).toBe(499);
    expect((await mcpCall(workspace, key, 'get_workspace')).error).toBe(false);
    expect(String(((await mcpCall(workspace, key, 'get_workspace')).data as { error?: string } | null)?.error ?? '')).toContain('used all 500');
});

test('calls claimed at the same time never go past the limit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-race-'));
    const file = path.join(dir, 'race.sqlite');
    const sqlite = new Database(file);
    sqlite.pragma('journal_mode = WAL');
    sqlite.exec('CREATE TABLE mcp_usage (id INTEGER PRIMARY KEY, workspace_id INTEGER, period TEXT, calls INTEGER, created_at TEXT, updated_at TEXT, UNIQUE (workspace_id, period))');
    sqlite.exec('CREATE TABLE mcp_call_packs (id INTEGER PRIMARY KEY, workspace_id INTEGER, period TEXT, calls INTEGER)');
    sqlite.prepare('INSERT INTO mcp_usage (workspace_id, period, calls) VALUES (1, ?, 495)').run(McpUsage.period());

    const script = path.resolve(import.meta.dirname, 'support/claimRace.ts');
    const tsx = path.resolve(import.meta.dirname, '../../../node_modules/.bin/tsx');
    const start = String(Date.now() + 4000);
    const racers = Array.from(
        { length: 12 },
        () =>
            new Promise<string>((resolve, reject) => {
                const child = spawn(tsx, [script, file, start], { cwd: path.resolve(import.meta.dirname, '../../..'), stdio: ['ignore', 'pipe', 'pipe'] });
                let out = '';
                let err = '';
                child.stdout.on('data', (chunk) => (out += chunk));
                child.stderr.on('data', (chunk) => (err += chunk));
                child.on('error', reject);
                child.on('close', () => (out === '' ? reject(new Error(err)) : resolve(out)));
            }),
    );
    const results = await Promise.all(racers);

    const calls = (sqlite.prepare('SELECT calls FROM mcp_usage').get() as { calls: number }).calls;
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });

    const counts: Record<string, number> = {};
    for (const result of results) counts[result] = (counts[result] ?? 0) + 1;
    expect(counts).toEqual({ claimed: 5, refused: 7 });
    expect(calls).toBe(500);
}, 60_000);

test('once the month’s calls are used up, tools are refused with where to get more', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const key = await mcpKey(workspace);
    await usedCalls(workspace, 500);
    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));

    const result = await mcpCall(workspace, key, 'get_workspace');
    const error = (result.data as { error: string }).error;
    expect(result.error).toBe(true);
    expect(error).toContain('used all 500 of its AI tool calls');
    expect(error).toContain(`in Billing: ${workspace.url('/settings/general')}`);
    expect(await McpUsage.used(workspace)).toBe(500);

    (await mcpRequest(workspace, key, 'tools/list')).assertOk().assertJsonStructure({ result: ['tools'] });

    travelTo(now().startOfMonth().addMonth().addHour());
    expect((await mcpCall(workspace, key, 'get_workspace')).error).toBe(false);
});

test('a workspace with no plan can’t use AI tools', async () => {
    const workspace = await WorkspaceFactory.new().trialExpired().create();
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'get_workspace');
    expect(result.error).toBe(true);
    expect((result.data as { error: string }).error).toContain('has no plan');
});
