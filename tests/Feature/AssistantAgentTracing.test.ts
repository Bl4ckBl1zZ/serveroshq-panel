/** tests/Feature/AssistantAgentTracingTest.php */
import { afterEach, expect, test } from 'vitest';
import { config } from '@tests/harness';
import type { HttpResponse } from '@/server/http/responses';
import { type ClientRequest, Http } from '@/server/httpClient';
import { GroqStream } from '@/server/support/Assistant/GroqStream';
import { Scrub } from '@/server/support/Sentry/Scrub';
import { SentrySdk, type Span, Transaction } from '@/server/support/Sentry/Tracing';

function tracedRequest(): Transaction {
    const transaction = Transaction.start('/ask', true);
    SentrySdk.getCurrentHub().setSpan(transaction);

    return transaction;
}

function aiSpans(transaction: Transaction): Record<string, Span> {
    return Object.fromEntries(transaction.spans().filter((span) => String(span.op ?? '').startsWith('gen_ai.')).map((span) => [String(span.op), span]));
}

/** Sends the streamed body and returns what it wrote, like ob_start() around sendContent(). */
async function streamed(response: HttpResponse): Promise<string> {
    return new Response(response.body).text();
}

afterEach(() => SentrySdk.getCurrentHub().setSpan(null));

test('an assistant answer is an invoke_agent span with a chat span, tokens and the scrubbed conversation', async () => {
    config({ 'services.groq.key': 'test-key', 'services.groq.model': 'openai/gpt-oss-120b' });
    Http.fake({
        'api.groq.com/*': Http.response(
            'data: {"model":"openai/gpt-oss-120b","choices":[{"delta":{"content":"Mail sam@example.com."}}]}\n\n' +
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}\n\n' +
                'data: [DONE]\n\n',
        ),
    });
    const transaction = tracedRequest();

    const response = await new GroqStream().respond(
        [
            { role: 'system', content: 'You are the docs assistant.' },
            { role: 'user', content: 'My token is token=abc123secret, who do I email?' },
        ],
        null,
        'docs-assistant',
        true,
        'chat-1',
    );
    expect(await streamed(response)).toBe('Mail sam@example.com.');

    const spans = aiSpans(transaction);
    expect(Object.keys(spans)).toEqual(expect.arrayContaining(['gen_ai.invoke_agent', 'gen_ai.chat']));

    const agent = spans['gen_ai.invoke_agent'];
    const data = agent.data;
    expect(agent.description).toBe('invoke_agent docs-assistant');
    expect(agent.endTimestamp).not.toBeNull();
    expect(spans['gen_ai.chat'].parentSpanId).toEqual(agent.spanId);
    expect(spans['gen_ai.chat'].description).toBe('chat openai/gpt-oss-120b');
    expect(data['gen_ai.provider.name']).toBe('groq');
    expect(data['gen_ai.conversation.id']).toBe('chat-1');
    expect(data['gen_ai.usage.input_tokens']).toBe(120);
    expect(data['gen_ai.usage.output_tokens']).toBe(8);
    expect(data['gen_ai.system_instructions']).toBe('You are the docs assistant.');
    expect(data['gen_ai.input.messages']).toContain('token=[filtered]');
    expect(data['gen_ai.input.messages']).not.toContain('abc123secret');
    expect(data['gen_ai.output.messages']).toContain('Mail [email].');

    Http.assertSent((r: ClientRequest) => JSON.stringify((r.data() as Record<string, unknown>).stream_options) === JSON.stringify({ include_usage: true }));
});

test('the panel assistant never sends its system prompt, and content can be turned off', async () => {
    config({ 'services.groq.key': 'test-key' });
    Http.fake({ 'api.groq.com/*': Http.response('data: {"choices":[{"delta":{"content":"Hi."}}]}\n\ndata: [DONE]\n\n') });
    const prompt = [
        { role: 'system', content: 'Name: Sam' },
        { role: 'user', content: 'Hello' },
    ];

    let transaction = tracedRequest();
    await streamed(await new GroqStream().respond(prompt, null, 'panel-assistant'));
    const data = aiSpans(transaction)['gen_ai.invoke_agent'].data;
    expect(data).not.toHaveProperty(['gen_ai.system_instructions']);
    expect(data).toHaveProperty(['gen_ai.input.messages']);

    config({ 'sentry.tracing.gen_ai_content': false });
    transaction = tracedRequest();
    await streamed(await new GroqStream().respond(prompt, null, 'panel-assistant'));
    const off = aiSpans(transaction)['gen_ai.invoke_agent'].data;
    expect(off).not.toHaveProperty(['gen_ai.input.messages']);
    expect(off).not.toHaveProperty(['gen_ai.output.messages']);
});

test('a failed call ends the AI spans as failed, and nothing is traced without a sampled request', async () => {
    config({ 'services.groq.key': 'test-key' });
    Http.fake({ 'api.groq.com/*': Http.response({ error: 'down' }, 500) });
    const transaction = tracedRequest();

    await new GroqStream().respond([{ role: 'user', content: 'Hi' }], null, 'docs-assistant');

    expect(String(aiSpans(transaction)['gen_ai.chat'].status)).toBe('internal_error');

    SentrySdk.getCurrentHub().setSpan(null);
    await new GroqStream().respond([{ role: 'user', content: 'Hi' }]);
});

test('assistant requests are always traced, the rest at the sample rate', () => {
    config({ 'sentry.traces_sample_rate': 0.05 });
    const rate = (name: string) => Scrub.tracesSampler({ name });

    expect(rate('/assistant')).toBe(1.0);
    expect(rate('/ask')).toBe(1.0);
    expect(rate('/machines')).toBe(0.05);
});
