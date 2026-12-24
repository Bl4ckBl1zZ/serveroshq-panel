/** tests/Feature/Integrations/AiProvidersTest.php */
import { beforeEach, expect, test, vi } from 'vitest';
import { UserFactory, MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, withoutDefer, type AssertableInertia, type TestResponse } from '@tests/harness';
import { FakeAiProviders } from '@tests/Support/FakeAiProviders';
import { withDeferred } from './devnet.helpers';
import { Plan } from '@/server/enums/Plan';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Http } from '@/server/httpClient';
import { Activity } from '@/server/models/Activity';
import { rawDb } from '@/server/orm/db';
import { AgentFix } from '@/server/models/AgentFix';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { WorkspaceAiModel } from '@/server/models/WorkspaceAiModel';
import { WorkspaceAiUsage } from '@/server/models/WorkspaceAiUsage';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders } from '@/server/support/Ai/AiProviders';
import { AssistantAllowance } from '@/server/support/Assistant/AssistantAllowance';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';
import { ReadmeFacts } from '@/server/support/Machines/Readme/ReadmeFacts';
import { ReadmeWords } from '@/server/support/Machines/Readme/ReadmeWords';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const only = (row: Bag, keys: string[]): Bag => Object.fromEntries(keys.map((k) => [k, row[k]]));

beforeEach(() => {
    app.instance('sleep', { usleep: vi.fn(), sleep: vi.fn() });
    config({ 'app.url': 'https://panel.example.com', 'app.name': 'ServerOS', 'services.groq.key': 'fake-groq-key-for-tests', 'services.groq.model': 'openai/gpt-oss-120b' });
    withoutDefer();
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return [host.endsWith('.internal') ? '10.0.0.5' : '104.18.2.115'];
            }
        })(),
    );
});

async function aipConnect(workspace: Workspace, provider: string, credentials: Record<string, string>, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await ownerOf(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url(`/integrations/connect/${provider}`), { credentials });
}

async function aipKey(workspace: Workspace, provider: string, key: string, url: string | null = null, model: string | null = null): Promise<WorkspaceAiKey> {
    return WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider, key, hint: '…' + key.slice(-4), base_url: url, model });
}

async function aipRun(workspace: Workspace, kind = 'manual'): Promise<WorkflowRun> {
    const graph = WorkflowSteps.clean({ nodes: [{ id: 't', kind: 'trigger', rules: { event: 'manual' } }], edges: [] });
    const workflow = await workspace.workflows().create({ name: 'W', graph, enabled: false, run_as: workspace.owner_id, trigger: 'manual' });

    return workflow.runs().create({ state: 'running', user_id: workspace.owner_id, trigger: { kind, summary: 'x', data: [] }, graph, steps: [], frontier: [], logs: [], started_at: now() });
}

async function accountProps(user: User, url: string): Promise<Bag> {
    const response = await actingAs(user).get(url);
    return (await withDeferred(user, url, response)) as Bag;
}

test('Anthropic connects from the Integrations page into the same key Settings uses, with its organization', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    const response = (await aipConnect(workspace, 'anthropic', { key: FakeAiProviders.ANTHROPIC })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    const key = await WorkspaceAiKey.query().sole();
    response.assertRedirect(workspace.url('/integrations/' + integration.id));
    expect(only(key, ['provider', 'key', 'hint'])).toEqual({ provider: 'anthropic', key: FakeAiProviders.ANTHROPIC, hint: '…ests' });
    // PHP's `toBe([])`: an empty array, whether stored as [] or {} (both decode to [] in PHP).
    expect(Object.entries(integration.credentials ?? {})).toEqual([]);
    expect(integration.meta).toMatchObject({ organization: 'org-acme-1234', workspace: 'wrkspc_acme_default', models: 3 });
    expect(String((await rawDb().selectFrom('workspace_ai_keys').select('key').executeTakeFirst())?.key)).not.toContain('fake-anthropic');
    expect(String((await rawDb().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain('fake-anthropic');
    expect(JSON.stringify((await Activity.query().get()).map((a) => a.toArray()))).not.toContain(FakeAiProviders.ANTHROPIC);
    expect(fake.callsTo('anthropic', '/v1/models')[0].headers['x-api-key']).toEqual([FakeAiProviders.ANTHROPIC]);

    const owner = await ownerOf(workspace);
    (await actingAs(owner).get(workspace.url('/settings/mcp')))
        .assertInertia((page: AssertableInertia) =>
            page
                .where('ai.providers.0.provider', 'anthropic')
                .where('ai.providers.0.connected', true)
                .where('ai.providers.0.accountId', integration.id)
                .where('ai.agentUses', 'Anthropic · claude-sonnet-5-5'),
        )
        .assertDontSee(FakeAiProviders.ANTHROPIC, false);

    const url = workspace.url('/integrations/' + integration.id);
    const page = (await actingAs(owner).get(url))
        .assertOk()
        .assertDontSee(FakeAiProviders.ANTHROPIC, false)
        .assertInertia((p: AssertableInertia) =>
            p
                .where('integration.facts.0', { label: 'Organization', value: 'org-acme-1234' })
                .where('integration.summary', 'Used by Ask AI and 2 more')
                .where('usage.0', 'Ask AI uses claude-sonnet-5-5 from this account.'),
        );
    const props = (await withDeferred(owner, url, page)) as Bag;
    expect(props.account.kind).toBe('ai');
    expect(props.account.models[0].id).toBe('claude-opus-5-5');
    expect(props.account.defaultModel).toBe('claude-sonnet-5-5');
    expect(props.account.features).toHaveLength(5);
    expect(props.account.usage.total.requests).toBe(0);
});

test('a refused key isn’t kept, and connecting AI keys needs the settings permission', async () => {
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();

    (await aipConnect(workspace, 'openai', { key: 'fake-wrong-key-for-tests-0000' })).assertSessionHasErrors({ 'credentials.key': 'OpenAI turned these details down. Check they’re copied in full and still valid.' });
    expect(await WorkspaceAiKey.query().count()).toBe(0);
    expect(await Integration.query().count()).toBe(0);

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    (await aipConnect(workspace, 'openai', { key: FakeAiProviders.OPENAI }, member)).assertForbidden();

    const role = await workspace.customRoles().create({ name: 'Settings', permissions: ['manage-settings'] });
    const keeper = await UserFactory.new().create();
    await workspace.members().attach(keeper, { role: 'viewer', custom_role_id: role.id });
    (await aipConnect(workspace, 'openai', { key: FakeAiProviders.OPENAI }, keeper)).assertSessionHasNoErrors();

    expect((await Integration.query().sole()).meta).toMatchObject({ organization: 'acme-labs', models: 2 });
    (await aipConnect(workspace, 'openai', { key: FakeAiProviders.OPENAI })).assertSessionHasErrors({
        'credentials.key': 'OpenAI is connected already. Disconnect it first to connect another account.',
    });
});

test('OpenRouter is checked with its key and models endpoints and always sends its app headers', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await aipConnect(workspace, 'openrouter', { key: FakeAiProviders.OPENROUTER })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.meta).toMatchObject({ key_label: 'ServerOS panel', limit: 25, limit_remaining: 18.5, usage_monthly: 6.5, free_tier: false, models: 3 });
    expect(only(await WorkspaceAiKey.query().sole(), ['provider', 'base_url'])).toEqual({ provider: 'openrouter', base_url: null });
    for (const call of fake.callsTo('openrouter')) {
        expect(call.headers['HTTP-Referer']).toEqual(['https://panel.example.com']);
        expect(call.headers['X-OpenRouter-Title']).toEqual(['ServerOS']);
        expect(call.headers['X-Title']).toEqual(['ServerOS']);
    }
    expect(fake.callsTo('openrouter').map((c) => c.path)).toEqual(['/api/v1/key', '/api/v1/models']);

    await AiFeatures.choose(workspace, AiFeatures.ASSISTANT, 'openrouter', 'qwen/qwen3-coder', null);
    const owner = await ownerOf(workspace);
    (await actingAs(owner).post(workspace.url('/assistant'), { message: 'Hi' })).assertOk();

    const chat = fake.callsTo('openrouter', '/api/v1/chat/completions')[0];
    expect(chat.body.model).toBe('qwen/qwen3-coder');
    expect(chat.headers.Authorization).toEqual(['Bearer ' + FakeAiProviders.OPENROUTER]);
    expect(chat.headers['HTTP-Referer']).toEqual(['https://panel.example.com']);
    expect(chat.headers['X-OpenRouter-Title']).toEqual(['ServerOS']);
    expect(only(await WorkspaceAiUsage.query().sole(), ['provider', 'model', 'feature', 'requests', 'input_tokens', 'output_tokens'])).toEqual({
        provider: 'openrouter',
        model: 'qwen/qwen3-coder',
        feature: 'assistant',
        requests: 1,
        input_tokens: 80,
        output_tokens: 20,
    });

    const url = workspace.url('/integrations/' + integration.id);
    const page = await actingAs(owner).get(url);
    expect((page.inertiaPage() as Bag).props.integration.facts).toContainEqual({ label: 'Credit left', value: '$18.50' });
    expect(((await withDeferred(owner, url, page)) as Bag).account.models[0].id).toBe('anthropic/claude-sonnet-5.5');
});

test('Ollama takes an address and an optional token, lists its own models and keeps the first as the default', async () => {
    const fake = FakeAiProviders.install();
    fake.ollamaToken = true;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await aipConnect(workspace, 'ollama', { url: FakeAiProviders.OLLAMA + '/v1/', token: '' })).assertSessionHasErrors({ 'credentials.token': 'Ollama turned these details down. Check they’re copied in full and still valid.' });
    expect(await WorkspaceAiKey.query().count()).toBe(0);

    (await aipConnect(workspace, 'ollama', { url: FakeAiProviders.OLLAMA + '/v1/', token: FakeAiProviders.OLLAMA_TOKEN })).assertSessionHasNoErrors();

    const key = await WorkspaceAiKey.query().sole();
    expect(only(key, ['provider', 'base_url', 'model', 'key'])).toEqual({ provider: 'ollama', base_url: FakeAiProviders.OLLAMA, model: 'qwen3-coder:30b', key: FakeAiProviders.OLLAMA_TOKEN });
    expect((await Integration.query().sole()).meta).toMatchObject({ version: '0.13.0', host: 'ollama.acme.dev', models: 2 });
    const auths = fake.callsTo('ollama').map((c) => c.headers.Authorization).filter((a) => a !== undefined && a.length > 0);
    expect([...new Map(auths.map((a) => [JSON.stringify(a), a])).values()]).toEqual([['Bearer ' + FakeAiProviders.OLLAMA_TOKEN]]);
    expect(await AiProviders.make().models(key)).toEqual([
        { id: 'qwen3-coder:30b', label: 'qwen3-coder:30b · 30.5B' },
        { id: 'llama3.3:latest', label: 'llama3.3:latest · 70.6B' },
    ]);

    const ai = await AiProviders.make().forFeature(workspace, AiFeatures.FIXES);
    expect(ai).toMatchObject({ provider: 'ollama', model: 'qwen3-coder:30b', url: FakeAiProviders.OLLAMA + '/v1', own: true });
});

test('an Ollama without a token sends no Authorization header', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await aipConnect(workspace, 'ollama', { url: FakeAiProviders.OLLAMA })).assertSessionHasNoErrors();

    expect(only(await WorkspaceAiKey.query().sole(), ['key', 'hint'])).toEqual({ key: '', hint: '' });
    expect(fake.callsTo('ollama').map((c) => c.headers.Authorization).filter((a) => a !== undefined && a.length > 0)).toEqual([]);
});

pestTest(
    'Ollama on ServerOS cloud must be https and public, like GitLab and Proxmox',
    {
        'plain http': ['http://ollama.acme.dev:11434', 'Ollama couldn’t use these details. Check them and try again.'],
        'a private name': ['https://ollama.internal:11434', 'Ollama couldn’t use these details. Check them and try again.'],
        'a private address': ['https://192.168.1.20:11434', 'Ollama couldn’t use these details. Check them and try again.'],
        'the metadata service': ['https://169.254.169.254', 'Ollama couldn’t use these details. Check them and try again.'],
        'not an address': ['ollama please', 'Ollama couldn’t use these details. Check them and try again.'],
    },
    async (url: string, error: string) => {
        const fake = FakeAiProviders.install();
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

        (await aipConnect(workspace, 'ollama', { url })).assertSessionHasErrors({ 'credentials.url': error });

        expect(await WorkspaceAiKey.query().count()).toBe(0);
        expect(fake.calls).toEqual([]);
    },
);

test('a self-hosted panel can reach an Ollama on its own network once private addresses are allowed, but never link-local', async () => {
    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': false });
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().create();

    (await aipConnect(workspace, 'ollama', { url: 'http://ollama.internal:11434' })).assertSessionHasErrors({
        'credentials.url': 'Ollama couldn’t use these details. Check them and try again.',
    });

    config({ 'monitors.allow_private': true });
    (await aipConnect(workspace, 'ollama', { url: 'http://169.254.169.254' })).assertSessionHasErrors({
        'credentials.url': 'Ollama couldn’t use these details. Check them and try again.',
    });
    (await aipConnect(workspace, 'ollama', { url: 'http://ollama.internal:11434' })).assertSessionHasNoErrors();

    expect((await WorkspaceAiKey.query().sole()).base_url).toBe('http://ollama.internal:11434');
});

test('model lists come live from the provider and are kept for an hour', async () => {
    const fake = FakeAiProviders.install();
    await Cache.flush();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const key = await aipKey(workspace, 'openai', FakeAiProviders.OPENAI);

    const first = await AiProviders.make().modelOptions(workspace);
    await AiProviders.make().modelOptions(workspace);

    expect(first).toEqual([
        {
            provider: 'openai',
            label: 'OpenAI',
            default: 'gpt-5',
            models: [
                { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol' },
                { id: 'gpt-5', label: 'gpt-5' },
            ],
        },
    ]);
    expect(fake.callsTo('openai', '/v1/models')).toHaveLength(1);
    expect(await AiProviders.make().models(key, true)).toHaveLength(2);
    expect(fake.callsTo('openai', '/v1/models')).toHaveLength(2);
});

/** A provider's model list, newest first: model-0 is the newest. */
const aipList = (count: number): Bag[] => Array.from({ length: count }, (_, i) => ({ id: `vendor/model-${i}`, name: `Vendor: Model ${i}`, created: 1790000000 - i }));

test('every model OpenRouter lists is kept up to a limit, so a search finds one past the first 200 and it can be picked', async () => {
    await Cache.flush();
    Http.fake({ 'openrouter.ai/*': Http.response({ data: aipList(1200) }) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const key = await aipKey(workspace, 'openrouter', FakeAiProviders.OPENROUTER);

    const ids = (await AiProviders.make().modelOptions(workspace))[0].models.map((m) => m.id);

    expect(ids).toHaveLength(1001);
    expect(ids).toEqual(expect.arrayContaining(['vendor/model-480', 'vendor/model-999']));
    expect(ids).not.toContain('vendor/model-1000');
    expect(await AiProviders.make().models(key)).toHaveLength(1000);

    const owner = await ownerOf(workspace);
    (await actingAs(owner).put(workspace.url('/settings/ai/models'), { feature: 'assistant', choice: 'openrouter:vendor/model-480' })).assertSessionHasNoErrors();
    expect(await AiFeatures.choice(workspace, 'assistant')).toEqual({ provider: 'openrouter', model: 'vendor/model-480' });
});

test('an OpenAI-compatible gateway keeps more than 30 models, and Ollama more than 100', async () => {
    await Cache.flush();
    Http.fake({
        'gateway.example.com/*': Http.response({ data: aipList(250) }),
        'ollama.acme.dev/*': Http.response({ models: Array.from({ length: 150 }, (_, i) => ({ name: `tiny-${i}:latest`, modified_at: '2026-10-01T10:00:00Z' })) }),
    });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'custom', 'gateway-key-for-tests', 'https://gateway.example.com/v1', 'vendor/model-0');
    await aipKey(workspace, 'ollama', '', FakeAiProviders.OLLAMA);

    const options = await AiProviders.make().modelOptions(workspace);

    expect(options.find((o) => o.provider === 'custom')?.models).toHaveLength(250);
    expect(options.find((o) => o.provider === 'ollama')?.models).toHaveLength(150);
});

test('Ask AI runs a message on an OpenRouter or Ollama model picked in its chat', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'openrouter', FakeAiProviders.OPENROUTER);
    await aipKey(workspace, 'ollama', '', FakeAiProviders.OLLAMA);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(workspace.url('/assistant'), { message: 'Hi', model: 'openrouter:vendor/model-300' })).assertOk();
    (await actingAs(owner).post(workspace.url('/assistant'), { message: 'Hi', model: 'ollama:qwen3-coder:30b' })).assertOk();

    expect(fake.callsTo('openrouter', '/api/v1/chat/completions')[0].body.model).toBe('vendor/model-300');
    expect(fake.callsTo('ollama', '/v1/chat/completions')[0].body.model).toBe('qwen3-coder:30b');
});

test('each feature runs on the provider and model picked for it', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'anthropic', FakeAiProviders.ANTHROPIC);
    await aipKey(workspace, 'openai', FakeAiProviders.OPENAI);
    await aipKey(workspace, 'ollama', '', FakeAiProviders.OLLAMA, 'llama3.3:latest');
    const owner = await ownerOf(workspace);
    const put = async (feature: string, choice: string | null) => actingAs(owner).put(workspace.url('/settings/ai/models'), { feature, choice });

    (await put('fixes', 'openai:gpt-6.1-sol')).assertSessionHasNoErrors();
    (await put('readme', 'ollama:qwen3-coder:30b')).assertSessionHasNoErrors();
    (await put('assistant', 'custom:some-model')).assertSessionHasErrors({ choice: 'Connect that provider first.' });
    (await put('agents', 'custom:x')).assertSessionHasErrors('choice');
    (await put('fixes', 'openai:not a model')).assertSessionHasErrors({ choice: 'That isn’t a model name.' });
    expect((await Activity.query().where('action', 'ai.models').where('subject', 'Server fixes').sole()).meta).toEqual({ model: 'OpenAI · gpt-6.1-sol' });
    expect((await ActivityLine.describe((await Activity.query().where('action', 'ai.models').first())!, false)).verb).toBe('changed the model for');

    // Ask AI wasn't picked, so it runs on the first key: Anthropic.
    (await actingAs(owner).post(workspace.url('/assistant'), { message: 'Hi' })).assertOk();
    expect(fake.callsTo('anthropic', '/v1/messages')[0].body.model).toBe('claude-sonnet-5-5');

    // Server fixes run on the OpenAI model picked for them.
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });
    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());
    expect(fake.callsTo('openai', '/v1/responses')[0].body.model).toBe('gpt-6.1-sol');
    await fix.refresh();
    expect(fix.model).toBe('gpt-6.1-sol');

    // The readme writer runs on Ollama, through its OpenAI-compatible API.
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'systemd:redis-server.service', name: 'redis-server', kind: 'cache', manager: 'systemd', status: 'running', ports: [6379], details: [] }],
            },
        })
        .save();
    await new ReadmeWords().write(workspace, await new ReadmeFacts().build((await machine.fresh())!));
    const chat = fake.callsTo('ollama', '/v1/chat/completions')[0];
    expect(chat.body.model).toBe('qwen3-coder:30b');
    expect(chat.headers.Authorization ?? null).toBeNull();

    // Putting a feature back to automatic follows the first key again.
    (await put('readme', null)).assertSessionHasNoErrors();
    expect((await AiProviders.make().forFeature(workspace, AiFeatures.README)).provider).toBe('anthropic');

    const usage = await WorkspaceAiUsage.query().orderBy('provider').get();
    expect(usage.map((u) => only(u, ['provider', 'feature', 'model', 'input_tokens', 'output_tokens']))).toEqual([
        { provider: 'anthropic', feature: 'assistant', model: 'claude-sonnet-5-5', input_tokens: 150, output_tokens: 40 },
        { provider: 'ollama', feature: 'readme', model: 'qwen3-coder:30b', input_tokens: 80, output_tokens: 20 },
        { provider: 'openai', feature: 'fixes', model: 'gpt-6.1-sol', input_tokens: 200, output_tokens: 60 },
    ]);
});

test('agents and workflow agent steps take the agent and model picked for them, and OpenCode gets the OpenRouter or Ollama account', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'anthropic', FakeAiProviders.ANTHROPIC);
    await aipKey(workspace, 'openrouter', FakeAiProviders.OPENROUTER);
    await aipKey(workspace, 'ollama', FakeAiProviders.OLLAMA_TOKEN, FakeAiProviders.OLLAMA, 'qwen3-coder:30b');
    await AiFeatures.choose(workspace, AiFeatures.WORKFLOWS, 'anthropic', 'claude-opus-5-5', null);
    await AiFeatures.choose(workspace, AiFeatures.AGENTS, 'openrouter', 'qwen/qwen3-coder', null);

    const workflow = await AgentSpec.job(workspace, await aipRun(workspace), 'a', 'docker:agent', { agent: 'claude', prompt: 'Hi' });
    const explicit = await AgentSpec.job(workspace, await aipRun(workspace), 'a', 'docker:agent', { agent: 'claude', prompt: 'Hi', model: 'sonnet' });
    const router = await AgentSpec.job(workspace, await aipRun(workspace), 'a', 'docker:agent', { agent: 'opencode', prompt: 'Hi', model: 'openrouter/qwen/qwen3-coder' });
    const local = await AgentSpec.job(workspace, await aipRun(workspace), 'a', 'docker:agent', { agent: 'opencode', prompt: 'Hi', model: 'ollama/qwen3-coder:30b' });
    const task = await AgentSpec.job(workspace, await aipRun(workspace, 'agent_task'), 'a', 'docker:agent', { agent: 'claude', prompt: 'Hi' });

    expect(workflow.env.SERVEROS_AGENT_MODEL).toBe('claude-opus-5-5');
    expect(workflow.env.ANTHROPIC_API_KEY).toBe(FakeAiProviders.ANTHROPIC);
    expect(explicit.env.SERVEROS_AGENT_MODEL).toBe('sonnet');
    expect(router.env.OPENROUTER_API_KEY).toBe(FakeAiProviders.OPENROUTER);
    expect(router.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(local.env.OLLAMA_URL).toBe(FakeAiProviders.OLLAMA);
    expect(local.env.OLLAMA_API_KEY).toBe(FakeAiProviders.OLLAMA_TOKEN);
    expect(local.env.SERVEROS_AGENT_SCRIPT).toContain('{env:OLLAMA_API_KEY}');
    expect(task.env).not.toHaveProperty('SERVEROS_AGENT_MODEL');
    expect(await AiFeatures.agentDefault(workspace, AiFeatures.AGENTS)).toEqual({ agent: 'opencode', model: 'openrouter/qwen/qwen3-coder', provider: 'openrouter' });
});

test('Test it sends a tiny prompt, shows the reply and how long it took, and counts like any message', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'anthropic', FakeAiProviders.ANTHROPIC);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(workspace.url('/settings/ai/anthropic/test'), { model: 'claude-haiku-5-5' }))
        .assertOk()
        .assertJson({ reply: 'Hello ServerOS, this is the model.', model: 'claude-haiku-5-5', input: 150, output: 40 })
        .assertJsonStructure(['ms']);

    expect(fake.callsTo('anthropic', '/v1/messages')[0].body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 120 });
    expect((await AssistantAllowance.for(workspace)).used).toBe(1);
    expect(only(await WorkspaceAiUsage.query().sole(), ['feature', 'requests'])).toEqual({ feature: 'test', requests: 1 });
    expect((await Activity.query().where('action', 'ai.test').sole()).meta).toEqual({ ok: true, model: 'claude-haiku-5-5' });

    fake.failNext('anthropic', '/v1/messages', 529);
    (await actingAs(owner).postJson(workspace.url('/settings/ai/anthropic/test'))).assertStatus(422).assertJsonPath('error', 'Your Anthropic key didn’t answer (529): Overloaded. Try again in a minute.');

    (await actingAs(owner).postJson(workspace.url('/settings/ai/openai/test'))).assertNotFound();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(workspace.url('/settings/ai/anthropic/test'))).assertForbidden();
});

test('the account page shows the last 30 days of tokens by model', async () => {
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'openai', FakeAiProviders.OPENAI);
    const usage = (day: string, model: string, provider: string, feature: string, requests: number, input: number, output: number) =>
        WorkspaceAiUsage.query().create({ workspace_id: workspace.id, day, provider, model, feature, requests, input_tokens: input, output_tokens: output });
    await usage(now().toDateString(), 'gpt-5', 'openai', 'assistant', 3, 1200, 300);
    await usage(now().subDays(3).toDateString(), 'gpt-5', 'openai', 'fixes', 1, 800, 200);
    await usage(now().subDays(40).toDateString(), 'gpt-5', 'openai', 'fixes', 9, 9000, 9000);
    await usage(now().toDateString(), 'claude-opus-5-5', 'anthropic', 'assistant', 1, 5, 5);
    const owner = await ownerOf(workspace);
    await actingAs(owner).get(workspace.url('/integrations'));
    const integration = await Integration.query().where('provider', 'openai').sole();

    const url = workspace.url('/integrations/' + integration.id);
    const props = await accountProps(owner, url);
    expect(props.account.usage.days).toHaveLength(30);
    expect(props.account.usage.days[29]).toEqual({ day: now().toDateString(), input: 1200, output: 300, requests: 3 });
    expect(props.account.usage.total).toEqual({ requests: 4, input: 2000, output: 500 });
    expect(props.account.usage.models).toEqual([{ model: 'gpt-5', requests: 4, input: 2000, output: 500, features: ['Ask AI', 'Server fixes'] }]);
});

test('disconnecting warns which features fall back, then forgets the key and every pick of it', async () => {
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    (await aipConnect(workspace, 'anthropic', { key: FakeAiProviders.ANTHROPIC })).assertSessionHasNoErrors();
    await AiFeatures.choose(workspace, AiFeatures.README, 'anthropic', 'claude-haiku-5-5', null);
    const integration = await Integration.query().sole();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page: AssertableInertia) =>
        page.where('dependents', ['Ask AI moves to ServerOS’s own model.', 'Server fixes moves to ServerOS’s own model.', 'Machine readmes moves to ServerOS’s own model.']),
    );
    (await actingAs(owner).get(workspace.url('/settings/mcp'))).assertInertia((page: AssertableInertia) => page.where('ai.providers.0.fallbacks.0', 'Ask AI moves to ServerOS’s own model.'));

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id))).assertSessionHasErrors({ confirm: 'Type Anthropic to disconnect it.' });
    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Anthropic' })).assertRedirect(workspace.url('/integrations'));

    expect(await WorkspaceAiKey.query().count()).toBe(0);
    expect(await WorkspaceAiModel.query().count()).toBe(0);
    expect(await Integration.query().count()).toBe(0);
    expect(await AiProviders.make().forFeature(workspace, AiFeatures.ASSISTANT)).toMatchObject({ provider: 'groq', own: false });
    expect((await AiProviders.make().forFeature(workspace, AiFeatures.README)).own).toBe(false);
});

test('with another key connected, disconnecting says where each feature moves', async () => {
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await aipKey(workspace, 'anthropic', FakeAiProviders.ANTHROPIC);
    await aipKey(workspace, 'openai', FakeAiProviders.OPENAI);

    expect(await AiFeatures.fallbacks(workspace, 'anthropic')).toEqual(['Ask AI moves to OpenAI · gpt-5.', 'Server fixes moves to OpenAI · gpt-5.', 'Machine readmes moves to OpenAI · gpt-5.']);
    expect(await AiFeatures.fallbacks(workspace, 'openai')).toEqual([]);
});

test('a key connected in Settings gets its account page, and removing it there takes the page away', async () => {
    FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(workspace.url('/settings/ai/openrouter'), { key: FakeAiProviders.OPENROUTER, model: 'qwen/qwen3-coder' })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(only(integration, ['provider', 'label', 'status'])).toEqual({ provider: 'openrouter', label: 'OpenRouter', status: 'connected' });
    expect(integration.meta!.limit).toBe(25);
    expect((await WorkspaceAiKey.query().sole()).model).toBe('qwen/qwen3-coder');

    (await actingAs(owner).post(workspace.url('/integrations/' + integration.id + '/check'))).assertSessionHasNoErrors();
    await integration.refresh();
    expect(integration.status).toBe('connected');

    (await actingAs(owner).delete(workspace.url('/settings/ai/openrouter'))).assertSessionHasNoErrors();
    expect(await Integration.query().count()).toBe(0);
    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertNotFound();
});

test('keys saved before integrations had accounts get one, keep their dates, and Check again reads the key', async () => {
    const fake = FakeAiProviders.install();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const key = await aipKey(workspace, 'anthropic', FakeAiProviders.ANTHROPIC);
    await key.forceFill({ created_at: now().subMonth(), verified_at: now().subMonth() }).save();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspace.url('/integrations'))).assertOk();
    const integration = await Integration.query().sole();
    expect(integration.created_at!.toDateString()).toBe(now().subMonth().toDateString());
    expect(integration.credentials).toEqual([]);

    (await actingAs(owner).post(workspace.url('/integrations/' + integration.id + '/check'))).assertSessionHasNoErrors();
    await integration.refresh();
    expect(integration.meta!.organization).toBe('org-acme-1234');
    expect(fake.callsTo('anthropic', '/v1/models')[0].headers['x-api-key']).toEqual([FakeAiProviders.ANTHROPIC]);

    await key.forceFill({ key: 'fake-revoked-key-for-tests' }).save();
    await actingAs(owner).post(workspace.url('/integrations/' + integration.id + '/check'));
    await integration.refresh();
    expect(only(integration, ['status', 'last_error'])).toEqual({ status: 'failing', last_error: 'Anthropic didn’t accept that key.' });
});
