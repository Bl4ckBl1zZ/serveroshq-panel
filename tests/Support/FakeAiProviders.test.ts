import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeAiProviders } from './FakeAiProviders';

afterEach(() => resetHttpFakes());

describe('FakeAiProviders', () => {
    test('Anthropic lists its models with the key, and names the workspace in headers', async () => {
        const ai = FakeAiProviders.install();
        const response = await Http.withHeaders({ 'x-api-key': FakeAiProviders.ANTHROPIC }).get('https://api.anthropic.com/v1/models');
        expect(response.json('data.0.id')).toBe('claude-opus-5-5');
        expect(response.header('anthropic-workspace-id')).toBe('wrkspc_acme_default');
        expect(ai.callsTo('anthropic', '/v1/models')).toHaveLength(1);
        expect(ai.calls[0].body).toEqual([]);
        expect(ai.callsTo('anthropic', '/v1/models')[0].headers['x-api-key']).toEqual([FakeAiProviders.ANTHROPIC]);
    });

    test('Anthropic refuses a wrong key', async () => {
        FakeAiProviders.install();
        const response = await Http.withHeaders({ 'x-api-key': 'nope' }).get('https://api.anthropic.com/v1/models');
        expect(response.status()).toBe(401);
        expect(response.json('error.type')).toBe('authentication_error');
    });

    test('chats answer with usage and pick the JSON reply when asked', async () => {
        const ai = FakeAiProviders.install();
        const plain = await Http.withHeaders({ 'x-api-key': FakeAiProviders.ANTHROPIC }).post('https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] });
        expect(plain.json('content.0.text')).toBe('Hello ServerOS, this is the model.');
        expect(plain.json('usage.cache_read_input_tokens')).toBe(30);

        const json = await Http.withToken(FakeAiProviders.OPENAI).post('https://api.openai.com/v1/responses', { model: 'gpt-5', input: 'Answer in JSON' });
        expect(json.json('output.0.content.0.text')).toBe('{"title":"ok"}');
        expect(json.json('model')).toBe('gpt-5');
        expect(ai.callsTo('openai')[0].headers.Authorization).toEqual(['Bearer ' + FakeAiProviders.OPENAI]);
    });

    test('OpenRouter lists models without a key but needs one for the key info', async () => {
        FakeAiProviders.install();
        expect((await Http.get('https://openrouter.ai/api/v1/models')).json('data.2.id')).toBe('openrouter/auto');
        const refused = await Http.get('https://openrouter.ai/api/v1/key');
        expect(refused.status()).toBe(401);
        expect(refused.json()).toEqual({ error: { code: 401, message: 'No auth credentials found' } });
        const key = await Http.withToken(FakeAiProviders.OPENROUTER).get('https://openrouter.ai/api/v1/key');
        expect(key.body()).toContain('"limit_remaining":18.5');
        expect(key.json('data.usage_weekly')).toBe(2);
    });

    test('Ollama lists its tags and asks for a token only when set', async () => {
        const ai = FakeAiProviders.install();
        const tags = await Http.get(FakeAiProviders.OLLAMA + '/api/tags');
        expect(tags.json('models.0')).toEqual({ name: 'qwen3-coder:30b', modified_at: '2026-11-20T10:00:00Z', details: { parameter_size: '30.5B' }, model: 'qwen3-coder:30b', size: 1000, digest: 'abc' });

        ai.ollamaToken = true;
        const refused = await Http.get('http://ollama.internal:11434/api/version');
        expect(refused.status()).toBe(401);
        expect(refused.body()).toBe('Unauthorized');
        expect((await Http.withToken(FakeAiProviders.OLLAMA_TOKEN).get('http://ollama.internal:11434/api/version')).json('version')).toBe('0.13.0');
        expect(ai.callsTo('ollama')).toHaveLength(3);
    });

    test('fails the next call to a path', async () => {
        const ai = FakeAiProviders.install();
        ai.failNext('openai', '/v1/models', 503);
        const failed = await Http.withToken(FakeAiProviders.OPENAI).get('https://api.openai.com/v1/models');
        expect(failed.status()).toBe(503);
        expect(failed.json()).toEqual({ error: { message: 'Overloaded' } });
        expect((await Http.withToken(FakeAiProviders.OPENAI).get('https://api.openai.com/v1/models')).json('data.0.id')).toBe('gpt-6.1-sol');
    });

    test('unknown paths are 404', async () => {
        FakeAiProviders.install();
        const response = await Http.withToken(FakeAiProviders.OPENAI).get('https://api.openai.com/v1/nothing');
        expect(response.status()).toBe(404);
    });
});
