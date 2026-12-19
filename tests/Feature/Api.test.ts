/** tests/Feature/ApiTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { ApiRoutes } from '@/server/api/ApiRoutes';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Http } from '@/server/httpClient';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, getJson, withHeader, type AssertableInertia, type TestResponse } from '@tests/harness';
import { config as configValue } from '@/server/laravel/config';

beforeEach(() => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response('ok') });
});

async function apiWorkspace(scopes: string[] = [...Scopes.ALL], plan: Plan | null = Plan.Pro): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new()
        .onPlan(plan ?? Plan.Pro)
        .create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } }],
            },
        })
        .save();
    const [, secret] = await McpToken.issueKey(workspace, (await workspace.owner()) as User, 'CI', scopes, McpToken.API);
    if (plan === null) {
        await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();
    }

    return [workspace, machine, secret];
}

function api(method: string, path: string, key: string, body: Record<string, unknown> = {}): Promise<TestResponse> {
    return withHeader('Authorization', `Bearer ${key}`).json(method, `/api/v1/${path}`, body);
}

test('every route runs a tool that exists, and every tool has a route', async () => {
    const tools = [...(await toolRegistry().all()).keys()];
    const routed = [...new Set(ApiRoutes.all().map((route) => route.tool))];

    expect(routed.filter((tool) => !tools.includes(tool))).toEqual([]);
    expect(tools.filter((tool) => !routed.includes(tool))).toEqual([]);
});

test('a key reads and writes its owner’s appearance', async () => {
    const [, , key] = await apiWorkspace();
    (await api('PUT', 'me/appearance', key, { mode: 'light' })).assertOk().assertJsonPath('data.mode', 'light');
    (await api('GET', 'me/appearance', key)).assertOk().assertJsonPath('data.mode', 'light').assertJsonPath('data.saved', true);
});

test('a key reads the workspace, with rate limit headers', async () => {
    const [workspace, machine, key] = await apiWorkspace();

    (await api('GET', '', key)).assertOk().assertJsonPath('data.workspace.id', workspace.id).assertJsonPath('data.key.name', 'CI');

    (await api('GET', 'machines?limit=5', key)).assertOk().assertHeader('RateLimit-Limit', '300').assertJsonPath('data.machines.0.name', 'web-1');

    (await api('GET', `machines/${machine.id}/services?managed=true`, key)).assertOk().assertJsonPath('data.services.0.key', 'docker:aaa');

    expect(await McpToolCall.query().where('via', 'api').where('status', 200).count()).toBe(2);
});

test('changes go through the same checks as MCP, and are credited to the API', async () => {
    const [workspace, machine, key] = await apiWorkspace();

    const restart = (await api('POST', `machines/${machine.id}/services/docker:aaa/restart`, key)).assertOk().json('data');
    expect(JSON.stringify(restart)).toContain('queued');

    (await api('POST', `machines/${machine.id}/reboot`, key)).assertStatus(422).assertJsonPath('error.type', 'unprocessable');

    (await api('PATCH', `machines/${machine.id}`, key, { name: 'web-2' })).assertOk();
    expect((await machine.fresh())!.name).toBe('web-2');
    const vias = (await Activity.query().where('workspace_id', workspace.id).get()).map((a) => (a.meta as Record<string, unknown> | null)?.via).filter((v) => v !== undefined && v !== null && v !== '');
    expect([...new Set(vias)]).toEqual(['api']);
});

test('a read-only key can’t change anything, and a member’s role still applies', async () => {
    const [workspace, machine, key] = await apiWorkspace([Scopes.READ]);

    (await api('PATCH', `machines/${machine.id}`, key, { name: 'nope' })).assertForbidden().assertJsonPath('error.type', 'forbidden');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const [, viewerKey] = await McpToken.issueKey(workspace, viewer, 'viewer', [...Scopes.ALL], McpToken.API);
    (await api('PATCH', `machines/${machine.id}`, viewerKey, { name: 'nope' })).assertForbidden();

    expect((await machine.fresh())!.name).toBe('web-1');
});

test('keys only work for the API, for their own workspace, until revoked', async () => {
    const [workspace, , key] = await apiWorkspace();
    const [, mcpKey] = await McpToken.issueKey(workspace, (await workspace.owner()) as User, 'MCP', [...Scopes.ALL]);

    (await getJson('/api/v1/machines')).assertUnauthorized().assertJsonPath('error.type', 'unauthenticated');
    (await api('GET', 'machines', mcpKey)).assertUnauthorized();

    (await withHeader('Authorization', `Bearer ${key}`).postJson(`https://${workspace.slug}.${configValue('app.domain')}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).assertUnauthorized();

    await (await McpToken.query().where('audience', McpToken.API).sole()).revoke();
    (await api('GET', 'machines', key)).assertUnauthorized();
});

test('without a plan the API is off, and keys are rate limited by plan', async () => {
    const [, , key] = await apiWorkspace([...Scopes.ALL], null);
    (await api('GET', 'machines', key)).assertStatus(402).assertJsonPath('error.type', 'plan_required');

    config({ 'api.rate_limits.pro': 2 });
    const [, , limited] = await apiWorkspace();
    (await api('GET', 'workspace', limited)).assertOk();
    (await api('GET', 'workspace', limited)).assertOk().assertHeader('RateLimit-Remaining', '0');
    (await api('GET', 'workspace', limited)).assertStatus(429).assertHeader('Retry-After').assertJsonPath('error.type', 'rate_limited');
});

test('any tool runs by name, unknown routes answer in JSON, and bad bodies are refused', async () => {
    const [, , key] = await apiWorkspace();

    (await api('POST', 'tools/list_machines', key, { limit: 1 })).assertOk().assertJsonPath('data.count', 1);
    (await api('POST', 'tools/no_such_tool', key)).assertNotFound().assertJsonPath('error.type', 'not_found');
    (await api('GET', 'tools', key)).assertOk().assertJsonPath('data.0.name', 'get_workspace');

    (await api('GET', 'nope', key)).assertNotFound().assertJsonPath('error.type', 'not_found');
    (await api('DELETE', 'workspace', key)).assertStatus(405).assertJsonPath('error.type', 'method_not_allowed');

    (await call('POST', '/api/v1/tools/list_machines', {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_AUTHORIZATION: `Bearer ${key}` }, '[1, 2]'))
        .assertStatus(400)
        .assertJsonPath('error.type', 'invalid_json');
});

test('the OpenAPI spec describes every route, and needs no key', async () => {
    const spec = (await getJson('/api/v1/openapi.json')).assertOk().json() as { openapi: string; paths: Record<string, Record<string, Record<string, unknown>>> };

    const operations = Object.values(spec.paths).flatMap((methods) => Object.values(methods));
    const ids = operations.map((operation) => operation.operationId);
    expect(spec.openapi).toBe('3.1.0');
    // Less those of tools switched off here.
    let enabled = 0;
    for (const route of ApiRoutes.all()) {
        const tool = await toolRegistry().find(route.tool);
        if (tool !== null && (await tool.enabled())) enabled++;
    }
    expect(operations).toHaveLength(enabled);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    expect(spec.paths['/machines/{machine}/services/{service}/restart'].post['x-scope']).toBe(Scopes.WRITE);
    expect((spec.paths['/machines'].get.parameters as { name: string }[]).map((parameter) => parameter.name)).toContain('limit');
});

test('settings make and revoke API keys, separately from MCP keys', async () => {
    const [workspace] = await apiWorkspace();
    const owner = (await workspace.owner()) as User;
    const url = (path = '') => workspace.url() + '/settings/api' + path;

    const made = (await actingAs(owner).postJson(url('/keys'), { name: 'Deploy bot', access: 'write' })).assertCreated().json() as { id: number; secret: string };
    expect(made.secret.startsWith('sos_')).toBe(true);
    expect((await McpToken.query().find(made.id))!.audience).toBe(McpToken.API);

    (await actingAs(owner).get(url())).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/settings/Api')
            .has('keys', 2)
            .where('baseUrl', String(configValue('app.url')).replace(/\/+$/, '') + '/api/v1'),
    );

    (await actingAs(owner).get(workspace.url() + '/settings/mcp')).assertInertia((page: AssertableInertia) => page.has('connections', 0));

    (await actingAs(owner).delete(url(`/keys/${made.id}`))).assertRedirect();
    expect((await McpToken.query().find(made.id))!.revoked_at).not.toBeNull();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(url('/keys'), { name: 'x', access: 'write' })).assertUnprocessable();
    (await actingAs(viewer).postJson(url('/keys'), { name: 'x', access: 'read' })).assertCreated();
});

test('a key that runs commands needs a fresh two-factor code, like the console', async () => {
    const [workspace] = await apiWorkspace();
    const owner = (await workspace.owner()) as User;
    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    app.instance(TWO_FACTOR_PROVIDER, { verify: (_secret: string, code: string) => code === '123456' } as unknown as TwoFactorAuthenticationProviderContract);
    const url = `${workspace.url()}/settings/api/keys`;
    const before = await McpToken.query().count();

    (await actingAs(owner).get(`${workspace.url()}/settings/api`)).assertInertia((page: AssertableInertia) => page.where('consoleUnlocked', false));
    (await actingAs(owner).postJson(url, { name: 'Shell', access: 'commands' })).assertUnprocessable().assertJsonValidationErrors('code').assertJson({ code: 'console_locked' });
    (await actingAs(owner).postJson(url, { name: 'Shell', access: 'commands', code: '000000' })).assertUnprocessable().assertJsonValidationErrors('code');
    expect(await McpToken.query().count()).toBe(before);

    (await actingAs(owner).postJson(url, { name: 'Shell', access: 'commands', code: '123456' })).assertCreated().assertJsonPath('scopes', [...Scopes.ALL]);
    (await actingAs(owner).postJson(url, { name: 'Shell 2', access: 'commands' })).assertCreated();
    (await actingAs(owner).postJson(url, { name: 'Writer', access: 'write' })).assertCreated();
});

test('a provisioning script gets a one-time token for each new server, for as long as it asks', async () => {
    config({ 'daemon.install_ready': true, 'daemon.install_url': 'https://serveros.test/install.sh', 'daemon.panel_url': 'https://serveros.test' });
    const [workspace, , key] = await apiWorkspace();

    const data = (await api('POST', 'machines', key, { expiresInMinutes: 120 })).assertOk().json('data') as { token: string; command: string };
    const enrolment = await DaemonEnrolment.query().sole();
    expect(data.token).toMatch(/^[a-f0-9]{64}$/);
    expect(data.command).toContain(`--token='${data.token}'`);
    expect(enrolment.token_hash).toBe(crypto.createHash('sha256').update(data.token).digest('hex'));
    expect(enrolment.workspace_id).toBe(workspace.id);
    expect(enrolment.expires_at.between(now().addMinutes(119), now().addMinutes(121))).toBe(true);

    (await api('POST', 'machines', key, { expiresInMinutes: 1441 })).assertStatus(422);
});
