/**
 * App\Support\Assistant\GroqStream (app/Support/Assistant/GroqStream.php): a streamed
 * answer from ServerOS's own model (Groq), passed on as plain text while it arrives and
 * traced as gen_ai spans (AiTrace).
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import { type HttpResponse, json, StreamedResponse } from '@/server/http/responses';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { filled } from '@/server/support/Integrations/php';
import { AiTrace } from '@/server/support/Sentry/AiTrace';

type Message = { role: string; content: string };

export class GroqStream {
    static readonly phpClass = 'App\\Support\\Assistant\\GroqStream';

    private static readonly FALLBACK_MODEL = 'openai/gpt-oss-20b';
    private static readonly TEMPERATURE = 0.2;
    private static readonly MAX_TOKENS = 900;

    async respond(
        prompt: Message[],
        done: ((answer: string) => unknown) | null = null,
        agent = 'assistant',
        sendInstructions = false,
        conversation: string | null = null,
    ): Promise<HttpResponse> {
        const key = config('services.groq.key');
        if (!filled(key)) {
            return json({ error: 'The assistant isn’t set up here yet.' }, 503);
        }
        const model = String(config('services.groq.model') ?? '');
        const trace = new AiTrace(agent, model, prompt, { temperature: GroqStream.TEMPERATURE, max_tokens: GroqStream.MAX_TOKENS }, sendInstructions, conversation).start();
        let response: Response;
        try {
            response = await this.ask(String(key), model, prompt);
            if (response.status() === 429 && model !== GroqStream.FALLBACK_MODEL) {
                await response.buffer();
                response = await this.ask(String(key), GroqStream.FALLBACK_MODEL, prompt);
            }
        } catch (e) {
            if (!(e instanceof ConnectionException)) throw e;
            report(e);
            trace.fail('connection');

            return json({ error: 'Couldn’t reach the assistant. Try again in a moment.' }, 502);
        }
        if (response.status() === 429 || response.failed()) await response.buffer();
        if (response.status() === 429) {
            trace.fail('rate_limited');
            const wait = /try again in (?:(\d+)m)?([\d.]+)s/i.exec(response.body());
            const seconds = wait !== null && wait[2] !== undefined ? Math.ceil(Number.parseInt(wait[1] || '0', 10) * 60 + Number.parseFloat(wait[2])) : null;

            return json({ error: seconds !== null && seconds < 120 ? `The assistant is busy. Try again in ${seconds} seconds.` : 'The assistant is busy right now. Try again in a minute.' }, 429);
        }
        if (response.failed()) {
            trace.fail('http_' + response.status());
            report(new RuntimeException('Groq ' + response.status() + ': ' + response.body().slice(0, 500)));

            return json({ error: 'The assistant couldn’t answer that. Try again in a moment.' }, 502);
        }

        const body = response.stream();
        const encoder = new TextEncoder();
        let cancelled = false;
        const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
                let buffer = '';
                let answer = '';
                let model: string | null = null;
                let usage: Record<string, unknown> | null = null;
                let finish: string | null = null;
                const take = (line: string) => {
                    line = line.trim();
                    if (!line.startsWith('data:')) return;
                    const raw = line.slice(5).trim();
                    if (raw === '[DONE]') return;
                    let chunk: Record<string, unknown> | null = null;
                    try {
                        chunk = JSON.parse(raw) as Record<string, unknown>;
                    } catch {
                        chunk = null;
                    }
                    const choice = ((chunk?.choices as Record<string, unknown>[] | undefined) ?? [])[0] ?? {};
                    model ??= (chunk?.model as string | undefined) ?? null;
                    finish = (choice.finish_reason as string | undefined) ?? finish;
                    usage = (chunk?.usage as Record<string, unknown> | undefined) ?? ((chunk?.x_groq as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined) ?? usage;
                    const text = ((choice.delta as Record<string, unknown> | undefined)?.content as string | undefined) ?? '';
                    if (text !== '') {
                        answer += text;
                        controller.enqueue(encoder.encode(text));
                    }
                };
                const decoder = new TextDecoder();
                try {
                    for await (const part of body) {
                        buffer += typeof part === 'string' ? part : decoder.decode(Buffer.from(part), { stream: true });
                        let end: number;
                        while ((end = buffer.indexOf('\n')) !== -1) {
                            const line = buffer.slice(0, end);
                            buffer = buffer.slice(end + 1);
                            take(line);
                        }
                    }
                } catch (e) {
                    if (cancelled) return;
                    report(e);
                    trace.fail('stream');
                    controller.enqueue(encoder.encode((answer === '' ? '' : '\n\n') + __('The answer stopped early. Try again in a moment.')));
                    controller.close();
                    return;
                }
                if (cancelled) return;
                trace.finish(answer, model, usage, finish);
                try {
                    if (done !== null) await done(answer);
                } catch (e) {
                    report(e);
                }
                controller.close();
            },
            cancel() {
                // The person went away: stop reading Groq's answer.
                cancelled = true;
                trace.fail('cancelled');
                body.destroy();
            },
        });

        return new StreamedResponse(stream, 200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
        });
    }

    private ask(key: string, model: string, messages: Message[]): Promise<Response> {
        return Http.withToken(key)
            .withOptions({ stream: true })
            .connectTimeout(10)
            .timeout(90)
            .post('https://api.groq.com/openai/v1/chat/completions', {
                model,
                stream: true,
                stream_options: { include_usage: true },
                temperature: GroqStream.TEMPERATURE,
                max_completion_tokens: GroqStream.MAX_TOKENS,
                reasoning_effort: 'low',
                include_reasoning: false,
                messages,
            });
    }
}
