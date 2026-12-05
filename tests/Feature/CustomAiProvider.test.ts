/** tests/Feature/CustomAiProviderTest.php */
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, withoutDefer, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { type ClientRequest, Http } from '@/server/httpClient';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { AgentFix } from '@/server/models/AgentFix';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AgentChat } from '@/server/support/Assistant/AgentChat';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';
import { HostResolver } from '@/server/support/Monitors/HostResolver';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const only = (row: Bag, keys: string[]): Bag => Object.fromEntries(keys.map((k) => [k, row[k]]));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function resolveTo(addresses: (host: string) => string[]): void {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return addresses(host);
            }
        })(),
    );
}

beforeEach(() => {
    config({ 'services.groq.key': 'gsk_ours' });
    withoutDefer();
    resolveTo((host) => [host.includes('internal') ? '10.0.0.5' : '104.18.2.115']);
});

function customAiUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + path;
}

async function customAiKey(workspace: Workspace, url = 'https://openrouter.ai/api/v1', model = 'deepseek/deepseek-chat'): Promise<WorkspaceAiKey> {
    return WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'custom', key: 'sk-or-v1-theirs', hint: '…eirs', model, base_url: url });
}

test('an OpenAI-compatible API is checked at its own address, kept with its model, and shown without the key', async () => {
    Http.fake({ 'openrouter.ai/api/v1/models': Http.response({ data: [{ id: 'deepseek/deepseek-chat' }] }) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://openrouter.ai/api/v1/', key: 'sk-or-v1-abcdWXYZ', model: 'deepseek/deepseek-chat' })).assertSessionHasNoErrors();

    const key = await WorkspaceAiKey.query().sole();
    expect(only(key, ['provider', 'base_url', 'model', 'hint'])).toEqual({ provider: 'custom', base_url: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat', hint: '…WXYZ' });
    Http.assertSent((r: ClientRequest) => r.url() === 'https://openrouter.ai/api/v1/models' && r.header('Authorization')[0] === 'Bearer sk-or-v1-abcdWXYZ');

    (await actingAs(owner).get(customAiUrl(workspace, '/settings/mcp'))).assertInertia((page: AssertableInertia) =>
        page
            .where('ai.providers.2.provider', 'custom')
            .where('ai.providers.2.connected', true)
            .where('ai.providers.2.baseUrl', 'https://openrouter.ai/api/v1')
            .where('ai.agentUses', 'OpenAI-compatible · deepseek/deepseek-chat')
            .missing('ai.providers.2.key'),
    );
    (await actingAs(owner).get(customAiUrl(workspace, '/settings/mcp'))).assertDontSee('abcdWXYZ', false);
});

test('an OpenAI-compatible API needs an address and a model, and only it takes an address', async () => {
    Http.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { key: 'sk-x' })).assertSessionHasErrors(['url', 'model']);
    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'ftp://example.com', key: 'sk-x', model: 'm' })).assertSessionHasErrors({
        url: 'That isn’t a web address. It starts with https://.',
    });
    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/openai'), { url: 'https://example.com', key: 'sk-proj-' + 'b'.repeat(40) })).assertSessionHasErrors('url');

    expect(await WorkspaceAiKey.query().count()).toBe(0);
    Http.assertNothingSent();
});

pestTest(
    'on ServerOS cloud the address must be https and must not point into a private network',
    {
        'plain http': ['http://api.example.com/v1', 'The address has to start with https://.'],
        'a private name': ['https://ollama.internal/v1', 'Couldn’t find ollama.internal, or it points into a private network.'],
        'a private address': ['https://192.168.1.20:11434/v1', 'Couldn’t find 192.168.1.20, or it points into a private network.'],
        'the metadata service': ['https://169.254.169.254/latest', 'Couldn’t find 169.254.169.254, or it points into a private network.'],
    },
    async (url: string, error: string) => {
        Http.fake();
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

        (await actingAs(await ownerOf(workspace)).put(customAiUrl(workspace, '/settings/ai/custom'), { url, key: 'sk-x', model: 'llama3' })).assertSessionHasErrors({ url: error });

        expect(await WorkspaceAiKey.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

test('a self-hosted panel can use a model on its own network, like Ollama, once private addresses are allowed', async () => {
    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': false });
    Http.fake({ 'ollama.internal:11434/v1/models': Http.response({ object: 'list', data: [{ id: 'llama3.1' }] }) });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const put = async () => actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'http://ollama.internal:11434/v1', key: 'ollama', model: 'llama3.1' });

    (await put()).assertSessionHasErrors({ url: 'Couldn’t find ollama.internal, or it points into a private network. To use one, set MONITORS_ALLOW_PRIVATE=true.' });
    Http.assertNothingSent();

    config({ 'monitors.allow_private': true });
    (await put()).assertSessionHasNoErrors();

    // A key this short would be shown almost whole, so it gets no hint.
    expect(only(await WorkspaceAiKey.query().sole(), ['base_url', 'hint'])).toEqual({ base_url: 'http://ollama.internal:11434/v1', hint: '' });
});

pestTest(
    'link-local addresses, like the metadata service, are refused even when private addresses are allowed',
    {
        'the address itself': ['http://169.254.169.254/latest', '169.254.169.254'],
        'a name that resolves there': ['http://metadata.example.com/v1', 'metadata.example.com'],
        'IPv6 link-local': ['http://[fe80::1]:11434/v1', 'fe80::1'],
    },
    async (url: string, host: string) => {
        config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': true });
        resolveTo(() => ['169.254.169.254']);
        Http.fake();
        const workspace = await WorkspaceFactory.new().create();

        (await actingAs(await ownerOf(workspace)).put(customAiUrl(workspace, '/settings/ai/custom'), { url, key: 'sk-x', model: 'm' })).assertSessionHasErrors({
            url: `Couldn’t find ${host}, or it points into a private network. To use one, set MONITORS_ALLOW_PRIVATE=true.`,
        });

        expect(await WorkspaceAiKey.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

pestTest(
    'an address that answers 200 with something other than a model list isn’t saved',
    {
        'an HTML page': ['<!doctype html><html><body>Welcome</body></html>'],
        'JSON without a data list': [{ status: 'ok' }],
    },
    async (body: unknown) => {
        Http.fake({ 'site.example.com/*': Http.response(body as never, 200, typeof body === 'string' ? { 'Content-Type': 'text/html' } : {}) });
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

        (await actingAs(await ownerOf(workspace)).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://site.example.com', key: 'sk-x', model: 'm' })).assertSessionHasErrors({
            url: 'There’s no OpenAI-compatible API at that address. It usually ends in /v1.',
        });

        expect(await WorkspaceAiKey.query().count()).toBe(0);
    },
);

test('an answer larger than 5 MB is refused', async () => {
    Http.fake({ 'huge.example.com/*': Http.response({ data: [], padding: 'a'.repeat(5 * 1024 * 1024) }) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://huge.example.com/v1', key: 'sk-x', model: 'm' })).assertSessionHasErrors({
        url: 'huge.example.com sent back more than 5 MB. Check the address.',
    });

    expect(await WorkspaceAiKey.query().count()).toBe(0);
});

test('a redirect isn’t followed, a missing API says where to look, and a refused key is shown on the key', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const put = async (url: string) => actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url, key: 'sk-x', model: 'm' });
    Http.fake({
        'moved.example.com/*': Http.response('', 302, { Location: 'http://169.254.169.254/' }),
        'blog.example.com/*': Http.response('Not found', 404),
        'api.example.com/*': Http.response({ error: { message: 'bad key' } }, 401),
    });

    (await put('https://moved.example.com/v1')).assertSessionHasErrors({ url: 'moved.example.com sent the request somewhere else. Use the address it ends up at.' });
    (await put('https://blog.example.com')).assertSessionHasErrors({ url: 'There’s no OpenAI-compatible API at that address. It usually ends in /v1.' });
    (await put('https://api.example.com/v1')).assertSessionHasErrors({ key: 'api.example.com didn’t accept that key.' });

    expect(await WorkspaceAiKey.query().count()).toBe(0);
    Http.assertNotSent((r: ClientRequest) => r.url().includes('169.254.169.254'));
});

test('moving to another address needs the key again, and checks it there first', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    await customAiKey(workspace);
    Http.fake({
        'api.deepseek.com/*': Http.response({ data: [] }),
        'api.together.xyz/*': Http.response({ error: { message: 'no' } }, 401),
    });

    // The saved key never goes to the new address.
    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://api.deepseek.com', model: 'deepseek-chat' })).assertSessionHasErrors({
        key: 'Paste the key again to use it at a new address.',
    });
    Http.assertNothingSent();

    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://api.together.xyz/v1', key: 'sk-tg-abcdWXYZ', model: 'deepseek-chat' })).assertSessionHasErrors('key');
    expect((await WorkspaceAiKey.query().sole()).base_url).toBe('https://openrouter.ai/api/v1');

    (await actingAs(owner).put(customAiUrl(workspace, '/settings/ai/custom'), { url: 'https://api.deepseek.com', key: 'sk-ds-abcdWXYZ', model: 'deepseek-chat' })).assertSessionHasNoErrors();
    expect(only(await WorkspaceAiKey.query().sole(), ['base_url', 'model', 'key'])).toEqual({ base_url: 'https://api.deepseek.com', model: 'deepseek-chat', key: 'sk-ds-abcdWXYZ' });
    Http.assertSent((r: ClientRequest) => r.url() === 'https://api.deepseek.com/models' && r.header('Authorization')[0] === 'Bearer sk-ds-abcdWXYZ');
    Http.assertNotSent((r: ClientRequest) => r.header('Authorization')[0] === 'Bearer sk-or-v1-theirs');
});

test('server fixes run on the OpenAI-compatible API, not on ServerOS’s model', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await customAiKey(workspace, 'https://api.deepseek.com', 'deepseek-chat');
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({ uid: Str.uuid(), last_seen_at: now(), inventory: { services: [{ key: 'docker:shop', name: 'shop', status: 'exited', details: { managed: 'true' } }] } })
        .save();
    Http.fake({
        'api.deepseek.com/chat/completions': Http.response({
            model: 'deepseek-chat',
            choices: [
                {
                    message: {
                        role: 'assistant',
                        content: JSON.stringify({
                            title: 'shop stopped',
                            cause: 'It exited.',
                            explanation: 'It exited.',
                            confidence: 'medium',
                            steps: [{ type: 'start', service: 'docker:shop', why: 'Bring it back.' }],
                        }),
                    },
                },
            ],
        }),
    });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, service_key: 'docker:shop', service_name: 'shop', state: 'investigating' });

    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());

    await fix.refresh();
    expect(only(fix, ['state', 'title', 'model'])).toEqual({ state: 'needs_approval', title: 'shop stopped', model: 'deepseek-chat' });
    Http.assertSent((r: ClientRequest) => {
        const d = r.data() as Bag;
        return (
            r.url() === 'https://api.deepseek.com/chat/completions' &&
            r.header('Authorization')[0] === 'Bearer sk-or-v1-theirs' &&
            d.model === 'deepseek-chat' &&
            d.max_completion_tokens !== undefined &&
            d.max_completion_tokens !== null &&
            d.max_tokens === undefined &&
            d.messages[0].role === 'system'
        );
    });
    Http.assertNotSent((r: ClientRequest) => r.url().includes('groq.com'));
});

test('Ask AI talks to the OpenAI-compatible API with its tools and none of Groq’s own options', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await customAiKey(workspace);
    Http.fake({
        'openrouter.ai/api/v1/chat/completions': Http.response({
            model: 'deepseek/deepseek-chat',
            choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_machines', arguments: '{"status":"online"}' } }] } }],
        }),
    });

    const answer = await AgentChat.make().turn(
        { provider: 'custom', key: 'sk-or-v1-theirs', model: 'deepseek/deepseek-chat', own: true, url: 'https://openrouter.ai/api/v1' },
        'You help.',
        [{ role: 'user', content: 'What’s online?' }],
        [{ name: 'list_machines', description: 'Lists machines.', schema: { type: 'object' } }],
    );

    expect(answer.calls).toEqual([{ id: 'call_1', name: 'list_machines', arguments: { status: 'online' } }]);
    Http.assertSent((r: ClientRequest) => {
        const d = r.data() as Bag;
        return (
            d.tools[0].function.name === 'list_machines' &&
            d.reasoning_effort === undefined &&
            d.include_reasoning === undefined &&
            d.max_completion_tokens === 3200 &&
            d.max_tokens === undefined &&
            same(d.messages[1], { role: 'user', content: 'What’s online?' })
        );
    });
});

test('the chat lists the API’s own models, unfiltered, and a chat can pick one', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await customAiKey(workspace);
    Http.fake({
        'openrouter.ai/api/v1/models': Http.response({
            data: [
                { id: 'deepseek/deepseek-chat', name: 'DeepSeek V3', created: 1700000000 },
                { id: 'qwen/qwen3-coder', created: 1750000000 },
            ],
        }),
        'openrouter.ai/api/v1/chat/completions': Http.response({ model: 'qwen/qwen3-coder', choices: [{ message: { role: 'assistant', content: 'Hi.' } }] }),
    });
    const url = workspace.url() + '/assistant';
    const owner = await ownerOf(workspace);

    const options = (await actingAs(owner).getJson(`${url}/models`)).assertOk().json('options') as Bag[];
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ provider: 'custom', label: 'OpenAI-compatible', default: 'deepseek/deepseek-chat' });
    expect((options[0].models as Bag[]).map((m) => m.id)).toEqual(['qwen/qwen3-coder', 'deepseek/deepseek-chat']);

    (await actingAs(owner).post(url, { message: 'Hi', model: 'custom:qwen/qwen3-coder' })).assertOk();
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/chat/completions') && (r.data() as Bag).model === 'qwen/qwen3-coder');
});

test('a model call never goes to a private address, even if the saved address now points there', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await customAiKey(workspace, 'https://llm.internal/v1', 'llama3');
    Http.fake();
    const machine = await MachineFactory.new().for(workspace).create();
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });

    await new DiagnoseFix(fix.id).handle(new FixDiagnoser());

    await fix.refresh();
    expect(only(fix, ['state', 'error'])).toEqual({ state: 'error', error: 'Couldn’t find llm.internal, or it points into a private network.' });
    Http.assertNothingSent();
});
