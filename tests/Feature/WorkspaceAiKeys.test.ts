/** tests/Feature/WorkspaceAiKeysTest.php */
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withoutDefer, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { type ClientRequest, Http } from '@/server/httpClient';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { rawDb } from '@/server/orm/db';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const only = (row: Bag, keys: string[]): Bag => Object.fromEntries(keys.map((k) => [k, row[k]]));

beforeEach(() => {
    config({ 'services.groq.key': 'gsk_ours' });
    withoutDefer();
});

function aiUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + path;
}

test('a key is checked with its provider, kept encrypted, and never sent back', async () => {
    Http.fake({ 'api.anthropic.com/v1/models*': Http.response({ data: [] }) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const secret = 'sk-ant-api03-' + 'a'.repeat(30) + 'WXYZ';

    (await actingAs(owner).put(aiUrl(workspace, '/settings/ai/anthropic'), { key: secret, model: 'claude-opus-5-5' })).assertSessionHasNoErrors();

    const key = await WorkspaceAiKey.query().sole();
    expect(key.key).toBe(secret);
    expect(key.hint).toBe('…WXYZ');
    expect(key.model).toBe('claude-opus-5-5');
    expect(String((await rawDb().selectFrom('workspace_ai_keys').select('key').executeTakeFirst())?.key)).not.toContain('sk-ant');
    Http.assertSent((r: ClientRequest) => r.url().includes('api.anthropic.com/v1/models') && r.header('x-api-key')[0] === key.key);

    (await actingAs(owner).get(aiUrl(workspace, '/settings/mcp'))).assertInertia((page: AssertableInertia) =>
        page.where('ai.providers.0.connected', true).where('ai.providers.0.hint', '…WXYZ').where('ai.agentUses', 'Anthropic · claude-opus-5-5').missing('ai.providers.0.key'),
    );
    (await actingAs(owner).get(aiUrl(workspace, '/settings/mcp'))).assertDontSee('aaaaWXYZ', false);
});

test('a key the provider refuses isn’t kept; only people who manage settings can connect one', async () => {
    Http.fake({ 'api.openai.com/*': Http.response({ error: { message: 'Incorrect API key' } }, 401) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).put(aiUrl(workspace, '/settings/ai/openai'), { key: 'sk-proj-' + 'b'.repeat(40) })).assertSessionHasErrors({ key: 'OpenAI didn’t accept that key.' });
    expect(await WorkspaceAiKey.query().count()).toBe(0);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).put(aiUrl(workspace, '/settings/ai/openai'), { key: 'sk-proj-' + 'b'.repeat(40) })).assertForbidden();
    (await actingAs(viewer).delete(aiUrl(workspace, '/settings/ai/openai'))).assertForbidden();
});

test('removing a saved key deletes only that key and is logged', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });
    const openai = await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'openai', key: 'sk-proj-theirs', hint: '…eirs' });
    const elsewhere = await WorkspaceAiKey.query().create({ workspace_id: other.id, provider: 'anthropic', key: 'sk-ant-other', hint: '…ther' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(aiUrl(workspace, '/settings/ai/anthropic'))).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Removed the Anthropic key.');

    expect((await WorkspaceAiKey.query().pluck<number>('id')).map(Number).sort((a, b) => a - b)).toEqual([openai.id, elsewhere.id].sort((a, b) => a - b));
    expect(await Activity.query().where('action', 'ai.disconnect').where('subject', 'Anthropic').exists()).toBe(true);

    // Removing again when nothing is saved is harmless and logs nothing new.
    (await actingAs(owner).delete(aiUrl(workspace, '/settings/ai/anthropic'))).assertSessionHasNoErrors();
    expect(await Activity.query().where('action', 'ai.disconnect').count()).toBe(1);
});

test('with its own Anthropic key, server fixes run on it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({ uid: Str.uuid(), last_seen_at: now(), inventory: { services: [{ key: 'docker:shop', name: 'shop', status: 'exited', details: { managed: 'true' } }] } })
        .save();
    Http.fake({
        'api.anthropic.com/v1/messages': Http.response({
            model: 'claude-sonnet-5-5',
            content: [
                {
                    type: 'text',
                    text:
                        'Here it is:\n' +
                        JSON.stringify({
                            title: 'shop stopped',
                            cause: 'It exited.',
                            explanation: 'It exited.',
                            confidence: 'medium',
                            steps: [{ type: 'start', service: 'docker:shop', why: 'Bring it back.' }],
                        }),
                },
            ],
        }),
    });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, service_key: 'docker:shop', service_name: 'shop', state: 'investigating' });

    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());

    await fix.refresh();
    expect(only(fix, ['state', 'title', 'model'])).toEqual({ state: 'needs_approval', title: 'shop stopped', model: 'claude-sonnet-5-5' });
    Http.assertSent(
        (r: ClientRequest) => r.url() === 'https://api.anthropic.com/v1/messages' && r.header('x-api-key')[0] === 'sk-ant-theirs' && (r.data() as Bag).model === 'claude-sonnet-5-5',
    );
    Http.assertNotSent((r: ClientRequest) => r.url().includes('groq.com'));
});

test('a refused key says where to fix it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'openai', key: 'sk-revoked', hint: '…oked' });
    const machine = await MachineFactory.new().for(workspace).create();
    Http.fake({ 'api.openai.com/*': Http.response({ error: { message: 'revoked' } }, 401) });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });

    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());

    await fix.refresh();
    expect(only(fix, ['state', 'error'])).toEqual({ state: 'error', error: 'Your OpenAI key was refused. Check it in Settings › AI and MCP.' });
});

test('coding agents get the workspace’s key for their agent, by name', async () => {
    Http.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });
    const graph = WorkflowSteps.clean({ nodes: [{ id: 't', kind: 'trigger', rules: { event: 'manual' } }], edges: [] });
    const workflow = await workspace.workflows().create({ name: 'W', graph, enabled: false, run_as: workspace.owner_id, trigger: 'manual' });
    const run = await workflow.runs().create({ state: 'running', trigger: { kind: 'manual', summary: 'x', data: [] }, graph, steps: [], frontier: [], logs: [], started_at: now() });

    const claude = await AgentSpec.job(workspace, run, 'a', 'docker:agent', { agent: 'claude', prompt: 'Hi' });
    const codex = await AgentSpec.job(workspace, run, 'a', 'docker:agent', { agent: 'codex', prompt: 'Hi' });

    expect(claude.env.ANTHROPIC_API_KEY).toBe('sk-ant-theirs');
    expect(claude.command).not.toContain('sk-ant');
    expect(codex.env).not.toHaveProperty('OPENAI_API_KEY');
});
