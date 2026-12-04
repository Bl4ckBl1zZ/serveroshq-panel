/**
 * App\Support\Sentry\AiTrace (app/Support/Sentry/AiTrace.php): one model call as Sentry's
 * gen_ai spans (an invoke_agent span with a chat span in it), under the request's span when
 * that one is sampled. The content is scrubbed and can be turned off
 * (sentry.tracing.gen_ai_content). See ./Tracing.ts for where the spans go.
 */
import { createHash } from 'node:crypto';
import { config } from '@/server/laravel/config';
import { scoped } from '@/server/context';
import type { Request } from '@/server/http/Request';
import { mbSubstr, plainJson } from '@/server/support/Ai/php';
import { Scrub } from './Scrub';
import { SentrySdk, type Span } from './Tracing';

type Message = { role: string; content: string };

export class AiTrace {
    private static readonly PROVIDER = 'groq';

    private agent: Span | null = null;

    private chat: Span | null = null;

    constructor(
        private readonly agentName: string,
        private readonly model: string,
        private readonly messages: Message[],
        private readonly request: { temperature?: number; max_tokens?: number } = {},
        private readonly sendInstructions = false,
        private readonly conversation: string | null = null,
    ) {}

    start(): this {
        const parent = SentrySdk.getCurrentHub().getSpan();
        if (parent === null || !parent.getSampled()) return this;

        const data = this.base('invoke_agent');
        if (AiTrace.content()) {
            data['gen_ai.input.messages'] = AiTrace.json(this.input());
            const system = this.messages.find((m) => m.role === 'system')?.content ?? null;
            if (this.sendInstructions && typeof system === 'string') {
                data['gen_ai.system_instructions'] = mbSubstr(Scrub.text(system), 0, 20000);
            }
        }
        this.agent = parent.startChild({ op: 'gen_ai.invoke_agent', description: `invoke_agent ${this.agentName}`, origin: 'manual.ai.groq', data });
        this.chat = this.agent.startChild({ op: 'gen_ai.chat', description: `chat ${this.model}`, origin: 'manual.ai.groq', data: this.base('chat') });

        return this;
    }

    finish(answer: string, responseModel: string | null = null, usage: Record<string, unknown> | null = null, finishReason: string | null = null): void {
        const details = (v: unknown, key: string): unknown => (v !== null && typeof v === 'object' ? ((v as Record<string, unknown>)[key] ?? null) : null);
        const candidates: Record<string, unknown> = {
            'gen_ai.response.model': responseModel,
            'gen_ai.response.finish_reasons': finishReason === null ? null : AiTrace.json([finishReason]),
            'gen_ai.usage.input_tokens': usage?.prompt_tokens ?? null,
            'gen_ai.usage.output_tokens': usage?.completion_tokens ?? null,
            'gen_ai.usage.total_tokens': usage?.total_tokens ?? null,
            'gen_ai.usage.input_tokens.cached': details(usage?.prompt_tokens_details ?? null, 'cached_tokens'),
            'gen_ai.usage.output_tokens.reasoning': details(usage?.completion_tokens_details ?? null, 'reasoning_tokens'),
        };
        const data = Object.fromEntries(Object.entries(candidates).filter(([, v]) => v !== null && v !== undefined));
        if (AiTrace.content()) {
            data['gen_ai.output.messages'] = AiTrace.json([{ role: 'assistant', parts: [{ type: 'text', content: Scrub.text(answer) }], finish_reason: finishReason ?? 'stop' }]);
        }
        for (const span of [this.chat, this.agent]) {
            span?.setData(data).setStatus('ok').finish();
        }
        this.chat = this.agent = null;
    }

    fail(reason: string): void {
        for (const span of [this.chat, this.agent]) {
            span?.setData({ 'error.type': reason }).setStatus('internal_error').finish();
        }
        this.chat = this.agent = null;
    }

    conversationId(): string | null {
        if (this.conversation !== null) return this.conversation;
        const first = this.messages.find((m) => m.role === 'user')?.content ?? null;
        const request = scoped<Request>('request') ?? null;
        const session = request?.hasSession() ? request.session().getId() : null;

        return typeof first === 'string' && session !== null && session !== undefined
            ? createHash('sha256').update(`${this.agentName}|${session}|${first}`).digest('hex').slice(0, 32)
            : null;
    }

    private base(operation: string): Record<string, unknown> {
        const candidates: Record<string, unknown> = {
            'gen_ai.operation.name': operation,
            'gen_ai.agent.name': this.agentName,
            'gen_ai.provider.name': AiTrace.PROVIDER,
            'gen_ai.request.model': this.model,
            'gen_ai.request.temperature': this.request.temperature ?? null,
            'gen_ai.request.max_tokens': this.request.max_tokens ?? null,
            'gen_ai.response.streaming': true,
            'gen_ai.conversation.id': this.conversationId(),
        };
        return Object.fromEntries(Object.entries(candidates).filter(([, v]) => v !== null && v !== undefined));
    }

    private input(): { role: string; parts: { type: string; content: string }[] }[] {
        return this.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, parts: [{ type: 'text', content: Scrub.text(m.content) }] }));
    }

    private static content(): boolean {
        return Boolean(config('sentry.tracing.gen_ai_content', true));
    }

    private static json(value: unknown): string {
        return mbSubstr(plainJson(value), 0, 20000);
    }
}
