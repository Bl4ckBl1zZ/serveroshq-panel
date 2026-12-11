/** tests/Feature/OpenAiAssistantTest.php */
import { expect, test } from 'vitest';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest } from '@tests/harness';
import { type ClientRequest, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AgentChat } from '@/server/support/Assistant/AgentChat';
import { HostResolver } from '@/server/support/Monitors/HostResolver';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const contains = (list: unknown[], item: unknown) => list.some((x) => same(x, item));

function openAiAssistantResponse(output: Bag[], model = 'gpt-6.1-sol'): Bag {
    return { id: 'resp_test', status: 'completed', model, output };
}

function openAiAssistantText(text: string): Bag {
    return { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
}

function openAiAssistantCall(id: string, name: string, args: Bag = {}): Bag {
    return { id: 'fc_' + id, type: 'function_call', status: 'completed', call_id: id, name, arguments: JSON.stringify(args) };
}

function openAiAssistantEvents(body: string): Bag[] {
    return body
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Bag);
}

async function openAiWorkspace(attributes: Bag = {}): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().create(attributes);
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'openai', key: 'sk-test', hint: '…test', model: 'gpt-6.1-sol' });
    return workspace;
}

pestTest(
    'OpenAI models use the Responses function calling contract',
    [['gpt-5'], ['gpt-5.4'], ['gpt-5.5'], ['gpt-5.6-sol'], ['gpt-6-sol'], ['gpt-6-luna'], ['gpt-6-astra'], ['gpt-6.1-sol'], ['gpt-6.1-terra']],
    async (model: string) => {
        const message = openAiAssistantText('There are ');
        message.content.push({ type: 'output_text', text: 'no machines.', annotations: [] });
        Http.preventStrayRequests();
        Http.fake({ 'api.openai.com/v1/responses': Http.response(openAiAssistantResponse([{ type: 'reasoning', id: 'rs_test', summary: [], encrypted_content: 'opaque' }, message], model)) });

        const answer = await AgentChat.make().turn({ provider: 'openai', key: 'sk-test', model, own: true }, 'Read the machines.', [{ role: 'user', content: 'What is running?' }], [
            { name: 'list_machines', description: 'List machines.', schema: { type: 'object', properties: {} } },
        ]);

        expect(answer.text).toBe('There are no machines.');
        expect(answer.calls).toEqual([]);
        expect(answer.model).toBe(model);
        Http.assertSent((r: ClientRequest) => {
            const d = r.data() as Bag;
            return (
                r.url() === 'https://api.openai.com/v1/responses' &&
                same(r.header('Authorization'), ['Bearer sk-test']) &&
                d.model === model &&
                d.instructions === 'Read the machines.' &&
                same(d.input, [{ role: 'user', content: 'What is running?' }]) &&
                d.store === false &&
                (d.include as string[]).includes('reasoning.encrypted_content') &&
                d.max_output_tokens > 0 &&
                d.tools[0].name === 'list_machines' &&
                d.tools[0].strict === false &&
                d.messages === undefined &&
                d.max_completion_tokens === undefined &&
                d.temperature === undefined &&
                d.reasoning_effort === undefined
            );
        });
    },
);

test('OpenAI tool results keep the original call id and encrypted reasoning across chat turns', async () => {
    const workspace = await openAiWorkspace();
    const reasoning = { type: 'reasoning', id: 'rs_private', summary: [], encrypted_content: 'private-ciphertext' };
    const call = openAiAssistantCall('call_machines', 'list_machines');
    Http.preventStrayRequests();
    Http.fake({ 'api.openai.com/v1/responses': Http.sequence().push(openAiAssistantResponse([reasoning, call])).push(openAiAssistantResponse([openAiAssistantText('There are no machines.')])) });

    const response = await actingAs(await ownerOf(workspace)).post(workspace.url() + '/assistant', { message: 'List my machines.' });
    response.assertOk();
    const body = response.content;
    const events = openAiAssistantEvents(body);
    expect(events.map((e) => e.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[1].id).toBe('call_machines');
    expect(events[2].ok).toBe(true);
    expect(body).not.toContain('private-ciphertext');
    Http.assertSent((r: ClientRequest) => {
        const input = (r.data() as Bag).input as Bag[];
        const result = input.find((item) => item.type === 'function_call_output');

        return contains(input, reasoning) && contains(input, call) && result !== undefined && result.call_id === 'call_machines';
    });
    Http.assertSentCount(2);
});

pestTest('OpenAI resumes a cached tool call only after approval', [[true], [false]], async (approve: boolean) => {
    const workspace = await openAiWorkspace({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const reasoning = { type: 'reasoning', id: 'rs_approval', summary: [], encrypted_content: 'approval-ciphertext' };
    const call = openAiAssistantCall('call_create', 'create_tag', { name: 'Web' });
    Http.preventStrayRequests();
    Http.fake({
        'api.openai.com/v1/responses': Http.sequence()
            .push(openAiAssistantResponse([openAiAssistantCall('call_load', 'load_tools', { names: ['create_tag'] })]))
            .push(openAiAssistantResponse([reasoning, call]))
            .push(openAiAssistantResponse([openAiAssistantText(approve ? 'The Web group is ready.' : 'The change was declined.')])),
    });
    const url = workspace.url() + '/assistant';

    let events = openAiAssistantEvents((await actingAs(owner).post(url, { message: 'Create a group called Web.' })).content);
    const approval = events.find((e) => e.type === 'approval')!;
    expect(approval.id).toBe('call_create');
    expect(await workspace.tags().count()).toBe(0);
    Http.assertSentCount(2);
    const chat = events.find((e) => e.type === 'chat')!.id;
    events = openAiAssistantEvents((await actingAs(owner).post(`${url}/decide`, { chat, call: approval.id, approve })).content);

    expect(events.find((e) => e.type === 'error') ?? null).toBeNull();
    expect(await workspace.tags().count()).toBe(approve ? 1 : 0);
    Http.assertSent((r: ClientRequest) => {
        const input = (r.data() as Bag).input as Bag[];
        const result = input.find((item) => item.type === 'function_call_output' && item.call_id === 'call_create');

        return contains(input, reasoning) && contains(input, call) && result !== undefined && (approve || String(result.output).includes('declined'));
    });
    Http.assertSentCount(3);
});

test('an OpenAI call waiting for approval keeps its arguments encrypted in the cache, and sends them back unchanged once approved', async () => {
    const workspace = await openAiWorkspace({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const call = openAiAssistantCall('call_add', 'add_backup_destination', {
        type: 's3',
        name: 'Worlds',
        endpoint: 's3.eu-west-2.amazonaws.com',
        region: 'eu-west-2',
        bucket: 'my-worlds',
        access_key: 'AKIAEXAMPLE0007XYZ',
        secret_key: 'not-a-real-secret-0123456789',
    });
    Http.fake({
        'api.openai.com/v1/responses': Http.sequence()
            .push(openAiAssistantResponse([openAiAssistantCall('call_load', 'load_tools', { names: ['add_backup_destination'] })]))
            .push(openAiAssistantResponse([call]))
            .push(openAiAssistantResponse([openAiAssistantText('Added Worlds.')])),
        '*': Http.response('', 200),
    });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['52.95.150.10'];
            }
        })(),
    );
    const url = workspace.url() + '/assistant';

    const events = openAiAssistantEvents((await actingAs(owner).post(url, { message: 'Add my bucket.' })).content);
    const chat = events.find((e) => e.type === 'chat')!.id;
    const cached = (await Cache.get(`assistant:chat:${chat}`)) as Bag;
    const output = (cached.messages as Bag[]).flatMap((m) => (m.openai_output ?? []) as Bag[]).find((item) => item.call_id === 'call_add')!;
    expect(events.find((e) => e.type === 'approval')!.id).toBe('call_add');
    const serialized = JSON.stringify(cached);
    expect(serialized).toContain('call_add');
    expect(serialized).not.toContain('not-a-real-secret-0123456789');
    expect(serialized).not.toContain('AKIAEXAMPLE0007XYZ');
    // OpenAI's own copy of the call keeps its arguments as one JSON string, sealed whole.
    expect(typeof output.arguments).toBe('object');
    expect(output.arguments).toHaveProperty('__sealed');

    (await actingAs(owner).post(`${url}/decide`, { chat, call: 'call_add', approve: true })).assertOk();

    const settings = (await BackupDestination.query().sole()).settings as Bag;
    expect(settings.access_key).toBe('AKIAEXAMPLE0007XYZ');
    expect(settings.secret_key).toBe('not-a-real-secret-0123456789');
    // The function call goes back to OpenAI exactly as it came, arguments string and all.
    Http.assertSent((r: ClientRequest) => {
        if (!r.url().includes('api.openai.com')) return false;
        const input = ((r.data() as Bag).input ?? []) as Bag[];

        return contains(input, call) && input.some((item) => (item.type ?? null) === 'function_call_output' && item.call_id === 'call_add');
    });
});

test('a new OpenAI chat message resolves the pending call without running it', async () => {
    const workspace = await openAiWorkspace({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    Http.preventStrayRequests();
    Http.fake({
        'api.openai.com/v1/responses': Http.sequence()
            .push(openAiAssistantResponse([openAiAssistantCall('call_load', 'load_tools', { names: ['create_tag'] })]))
            .push(openAiAssistantResponse([openAiAssistantCall('call_pending', 'create_tag', { name: 'Web' })]))
            .push(openAiAssistantResponse([openAiAssistantText('The change was skipped.')])),
    });
    const url = workspace.url() + '/assistant';
    let events = openAiAssistantEvents((await actingAs(owner).post(url, { message: 'Create a group called Web.' })).content);
    const chat = events.find((e) => e.type === 'chat')!.id;

    events = openAiAssistantEvents((await actingAs(owner).post(url, { chat, message: 'Skip that.' })).content);

    expect(events.find((e) => e.type === 'error') ?? null).toBeNull();
    expect(events.find((e) => e.type === 'result')!.id).toBe('call_pending');
    expect(await workspace.tags().count()).toBe(0);
    Http.assertSent((r: ClientRequest) => {
        const result = ((r.data() as Bag).input as Bag[]).find((item) => item.type === 'function_call_output' && item.call_id === 'call_pending');

        return result !== undefined && String(result.output).includes('new message instead of approving');
    });
    Http.assertSentCount(3);
});

pestTest(
    'OpenAI never executes calls from incomplete failed or refused responses',
    {
        incomplete: [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [openAiAssistantCall('call_partial', 'create_tag', { name: 'Web' })] }],
        failed: [{ status: 'failed', error: { message: 'Generation failed.' }, output: [] }],
        refused: [
            openAiAssistantResponse([
                { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'I cannot do this.' }] },
                openAiAssistantCall('call_refused', 'create_tag', { name: 'Web' }),
            ]),
        ],
        'invalid arguments': [openAiAssistantResponse([{ ...openAiAssistantCall('call_invalid', 'create_tag'), arguments: '{"name":' }])],
        'incomplete call': [openAiAssistantResponse([{ ...openAiAssistantCall('call_partial', 'create_tag', { name: 'Web' }), status: 'in_progress' }])],
        'incomplete message': [openAiAssistantResponse([{ ...openAiAssistantText('Partial answer.'), status: 'incomplete' }])],
    },
    async (response: Bag) => {
        const workspace = await openAiWorkspace({ mcp_call_limit_override: -1 });
        Http.preventStrayRequests();
        Http.fake({ 'api.openai.com/v1/responses': Http.response(response) });

        const events = openAiAssistantEvents((await actingAs(await ownerOf(workspace)).post(workspace.url() + '/assistant', { message: 'Create a group.' })).content);
        expect(events.map((e) => e.type)).toEqual(['chat', 'error', 'done']);
        expect(await workspace.tags().count()).toBe(0);
        Http.assertSentCount(1);
    },
);

test('switching OpenAI models rebuilds call history without replaying another model reasoning', async () => {
    const call = openAiAssistantCall('call_old', 'list_machines');
    Http.preventStrayRequests();
    Http.fake({ 'api.openai.com/v1/responses': Http.response(openAiAssistantResponse([openAiAssistantText('No machines.')], 'gpt-5.4')) });

    await AgentChat.make().turn(
        { provider: 'openai', key: 'sk-test', model: 'gpt-5.4', own: true },
        'Read only.',
        [
            { role: 'user', content: 'List machines.' },
            {
                role: 'assistant',
                content: '',
                calls: [{ id: 'call_old', name: 'list_machines', arguments: [] }],
                openai_model: 'gpt-6.1-sol',
                openai_output: [{ type: 'reasoning', id: 'rs_old', summary: [], encrypted_content: 'old-ciphertext' }, call],
            },
            { role: 'tool', id: 'call_old', name: 'list_machines', content: '[]' },
            { role: 'user', content: 'How many?' },
        ],
        [],
    );

    Http.assertSent((r: ClientRequest) => {
        const input = (r.data() as Bag).input as Bag[];
        const fn = input.find((item) => item.type === 'function_call')!;
        const result = input.find((item) => item.type === 'function_call_output')!;

        return !r.body().includes('old-ciphertext') && !r.body().includes('rs_old') && fn.call_id === 'call_old' && fn.name === 'list_machines' && result.call_id === 'call_old' && result.output === '[]';
    });
});
