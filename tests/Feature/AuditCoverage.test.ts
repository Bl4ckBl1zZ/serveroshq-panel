/** tests/Feature/AuditCoverageTest.php */
import { expect, test } from 'vitest';
import { allRoutes, routeByName } from '@/server/http/router';
import type { RouteDef } from '@/server/http/types';
import { runScoped, setScoped } from '@/server/context';
import { Request } from '@/server/http/Request';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { afterTool, declaration, inScope, missedRecording, missedToolRecordings, toolDeclaration, type AuditDeclaration } from '@/server/support/Audit/AuditCoverage';
import { Scopes } from '@/server/mcp/Scopes';
import { json, RedirectResponse } from '@/server/http/responses';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

function auditedScope(): RouteDef[] {
    return allRoutes().filter((route) => inScope(route));
}

test('every write route in a workspace, account settings and admin says whether it is audited', async () => {
    await everyWriteRouteDeclares();
});

export async function everyWriteRouteDeclares(): Promise<void> {
    const missing: string[] = [];
    for (const route of auditedScope()) {
        if ((await declaration(route)) === null) missing.push(`${route.methods.join('|')} ${route.uri} → ${route.action}`);
    }

    expect(missing, "Mark each with #[Audited] (it records to Activity or the admin log) or #[NotAudited('why')]:\n" + missing.join('\n')).toEqual([]);
}

test('the scope covers the areas it should', async () => {
    const names = auditedScope()
        .map((route) => route.name)
        .filter((name): name is string => name !== null);

    for (const name of ['workspace.machines.services.action', 'workspace.settings.update', 'impersonation.stop', 'profile.update', 'invitations.accept', 'mcp.oauth.approve']) {
        expect(names).toContain(name);
    }
    for (const name of ['github.webhook', 'mcp.oauth.register']) {
        expect(names).not.toContain(name);
    }
});

test('every reason given for not auditing says something', async () => {
    const blank: string[] = [];
    for (const route of auditedScope()) {
        const decl = await declaration(route);
        if (decl?.kind === 'notAudited' && decl.why.trim() === '') blank.push(route.uri);
    }

    expect(blank).toEqual([]);
});

test('downloading a machine file is audited, though it only reads', async () => {
    expect((await declaration(routeByName('workspace.machines.machine-file')!))?.kind).toBe('audited');

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const owner = (await workspace.related<User>('owner'))!;
    (await actingAs(owner).get(workspace.url(`machines/${machine.id}/machine-file`))).assertOk();

    const activity = (await Activity.query().where('action', 'machine.file').sole()) as Activity;
    expect(activity.machine_id).toBe(machine.id);
    expect(activity.user_id).toBe(workspace.owner_id);
});

test('the not audited list stays short', async () => {
    const declared = new Map<string, AuditDeclaration | null>();
    for (const route of auditedScope()) declared.set(route.action, await declaration(route));
    const values = [...declared.entries()];
    const audited = values.filter(([, d]) => d?.kind === 'audited').length;
    const notAudited = values.filter(([, d]) => d?.kind === 'notAudited').length;
    const skipped = values.filter(([action, d]) => d?.kind === 'notAudited' && action.startsWith('App\\')).length;

    expect(audited).toBeGreaterThan(notAudited);
    expect(skipped, 'A new #[NotAudited] write? Record it instead if you can; if not, raise this on purpose.').toBeLessThanOrEqual(45);
});

test('every MCP tool that can change things records it, unless it says why not', async () => {
    const tools = [...(await toolRegistry().all()).values()];
    const writes = tools.filter((tool) => tool.scope() !== Scopes.READ);
    const skipped = writes.filter((tool) => toolDeclaration(tool)?.kind === 'notAudited');

    expect(writes).not.toHaveLength(0);
    expect(tools.filter((tool) => tool.scope() === Scopes.READ).map((tool) => toolDeclaration(tool)).filter((d) => d !== null)).toEqual([]);
    expect(skipped.filter((tool) => (toolDeclaration(tool) as { why: string }).why.trim() === '')).toEqual([]);
    expect(skipped.length).toBeLessThan(Math.trunc(writes.length / 4));
});

test('an MCP tool that changes something without recording it is caught', async () => {
    const tool = (await toolRegistry().find('pause_monitor'))!;
    const sendTestAlert = (await toolRegistry().find('send_test_alert'))!;
    // Request::create('/mcp', 'POST') as the app's request(), resolving to the mcp route.
    const mcp = (): Request => {
        const request = new Request('https://serveros.test/mcp', { method: 'POST' });
        request.route = { def: routeByName('mcp')!, parameters: {}, bound: {} };
        setScoped('request', request);
        return request;
    };

    await runScoped(async () => {
        const request = mcp();

        afterTool(tool);
        expect(missedToolRecordings(request)).toHaveLength(1);
        expect(missedToolRecordings(request)[0]).toContain('pause_monitor');

        const quiet = mcp();
        AuditContext.nothingChanged();
        afterTool(tool);
        afterTool(sendTestAlert);
        expect(missedToolRecordings(quiet)).toEqual([]);
    });
});

test('an audited write that succeeds without recording anything is caught', async () => {
    await runScoped(async () => {
        // Request::create('/settings/general', 'PATCH') as the app's request(), resolving to workspace.settings.update.
        const request = new Request('https://serveros.test/settings/general', { method: 'PATCH' });
        request.route = { def: routeByName('workspace.settings.update')!, parameters: {}, bound: {} };
        setScoped('request', request);

        expect(await missedRecording(request, new RedirectResponse('/back'))).toContain('is #[Audited] but recorded nothing');
        expect(await missedRecording(request, json([], 422))).toBeNull();

        AuditContext.nothingChanged();
        expect(await missedRecording(request, new RedirectResponse('/back'))).toBeNull();
    });
});
