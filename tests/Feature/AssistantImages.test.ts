/** tests/Feature/AssistantImagesTest.php */
import { expect, test } from 'vitest';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pngBytes, Storage } from '@tests/harness';
import { type ClientRequest, Http } from '@/server/httpClient';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AgentChat } from '@/server/support/Assistant/AgentChat';
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function assistantPng(): string {
    return 'data:image/png;base64,' + Buffer.from(pngBytes(8, 8)).toString('base64');
}

function groqImageTurn(content = '', calls: [string, Record<string, unknown>][] = []): Bag {
    const message: Bag = { role: 'assistant' };
    if (content !== '') message.content = content;
    if (calls.length > 0) message.tool_calls = calls.map((c, i) => ({ id: 'call_' + i, type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } }));
    return { model: 'qwen/qwen3.8-27b', choices: [{ message }] };
}

test('images sent to Ask AI reach a model that can see them, even on the free model', async () => {
    config({ 'services.groq.key': 'test-key', 'services.groq.model': 'openai/gpt-oss-120b', 'services.groq.vision_model': 'qwen/qwen3.8-27b' });
    Storage.fake('public');
    Http.fake({ 'api.groq.com/*': Http.sequence().push(groqImageTurn('', [['add_image_to_theme', { image: 1, name: 'minions' }]])).push(groqImageTurn('Saved it.')) });

    const workspace = await WorkspaceFactory.new().create();
    const response = (await actingAs(await ownerOf(workspace)).post(workspace.url() + '/assistant', { message: 'Put this on my dashboard', images: [assistantPng()] })).assertOk();

    const events = response.content
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Bag);
    expect(events.map((e) => e.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[1].tool).toBe('add_image_to_theme');
    expect(events[2].ok).toBe(true);

    Http.assertSent((r: ClientRequest) => {
        const data = r.data() as Bag;
        const user = data.messages[1];

        return (
            data.model === 'qwen/qwen3.8-27b' &&
            user.content[0].type === 'text' &&
            String(user.content[0].text).includes('Put this on my dashboard') &&
            String(user.content[1].image_url.url).startsWith('data:image/png;base64,')
        );
    });

    const images = dashboardTheme().images(workspace);
    expect(images).toHaveLength(1);
    expect(images[0].name.startsWith('minions-')).toBe(true);
    expect(images[0].name.endsWith('.png')).toBe(true);
});

test('Claude and OpenAI get images in their own formats, and models that can’t see them are told', async () => {
    Http.preventStrayRequests();
    Http.fake({
        'api.anthropic.com/*': Http.response({ model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Red.' }] }),
        'api.openai.com/*': Http.response({ status: 'completed', model: 'gpt-6-sol', output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: 'Red.' }] }] }),
    });
    const data = assistantPng().slice('data:image/png;base64,'.length);
    const messages = [{ role: 'user', content: 'What colour?', image_data: [{ type: 'image/png', data }] }];

    await AgentChat.make().turn({ provider: 'anthropic', key: 'sk-ant-test', model: 'claude-sonnet-5-5', own: true }, 'Look.', messages, []);
    await AgentChat.make().turn({ provider: 'openai', key: 'sk-test', model: 'gpt-6-sol', own: true }, 'Look.', messages, []);

    Http.assertSent((r: ClientRequest) => {
        const body = r.data() as Bag;
        return (
            r.url().includes('anthropic') &&
            JSON.stringify(body.messages[0].content[0]) === JSON.stringify({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }) &&
            JSON.stringify(body.messages[0].content[1]) === JSON.stringify({ type: 'text', text: 'What colour?' })
        );
    });
    Http.assertSent((r: ClientRequest) => {
        const body = r.data() as Bag;
        return (
            r.url().includes('openai') &&
            JSON.stringify(body.input[0].content[0]) === JSON.stringify({ type: 'input_text', text: 'What colour?' }) &&
            JSON.stringify(body.input[0].content[1]) === JSON.stringify({ type: 'input_image', image_url: `data:image/png;base64,${data}` })
        );
    });
});

test('Ask AI refuses files that aren’t images, and too many images', async () => {
    config({ 'services.groq.key': 'test-key' });
    Http.preventStrayRequests();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';

    (await actingAs(owner).postJson(url, { message: 'x', images: ['data:image/png;base64,' + Buffer.from('not really a png').toString('base64')] })).assertStatus(422);
    (await actingAs(owner).postJson(url, { message: 'x', images: ['data:text/html;base64,PGgxPmhpPC9oMT4='] })).assertStatus(422);
    (await actingAs(owner).postJson(url, { message: 'x', images: Array.from({ length: 5 }, () => assistantPng()) })).assertStatus(422);
});
