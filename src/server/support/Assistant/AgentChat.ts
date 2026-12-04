/**
 * App\Support\Assistant\AgentChat (app/Support/Assistant/AgentChat.php): one turn of a chat
 * with tools, on whichever model the workspace's Ask AI runs (Anthropic Messages, OpenAI
 * Responses, any Chat Completions API, or ServerOS's own model on Groq).
 */
import { createHash } from 'node:crypto';
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { report } from '@/server/log';
import { type Ai, AiProviders } from '@/server/support/Ai/AiProviders';
import { AiUsageLog } from '@/server/support/Ai/AiUsageLog';
import { CompatibleEndpoint } from '@/server/support/Ai/CompatibleEndpoint';
import { CodedRuntimeException, elvis, isArr, mbSubstr, plainJson, toStr, ucfirst } from '@/server/support/Ai/php';

export interface ChatTool {
    name: string;
    description: string;
    schema: Record<string, unknown>;
}

export interface ToolCall {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

export interface Turn {
    text: string;
    calls: ToolCall[];
    model: string;
    openai_output?: Record<string, unknown>[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Message = Record<string, any>;

/** json_encode((object) $arguments, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE). */
function objectJson(value: unknown): string {
    if (Array.isArray(value)) return plainJson(Object.fromEntries(value.entries()));
    return plainJson(isArr(value) ? value : {});
}

/** (object) $arguments for a JSON body. */
function asObject(value: unknown): Record<string, unknown> {
    if (Array.isArray(value)) return Object.fromEntries(value.entries());
    return isArr(value) ? (value as Record<string, unknown>) : {};
}

function decode(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function listOf(value: unknown): unknown[] {
    return Array.isArray(value) ? value : isArr(value) ? Object.values(value) : [];
}

export class AgentChat {
    static readonly phpClass = 'App\\Support\\Assistant\\AgentChat';

    private static readonly GROQ_FALLBACK = 'openai/gpt-oss-20b';

    constructor(private readonly providers: AiProviders = AiProviders.make()) {}

    static make(): AgentChat {
        return app.make(AgentChat.phpClass, () => new AgentChat());
    }

    async turn(ai: Ai, system: string, messages: Message[], tools: ChatTool[], maxTokens = 1600): Promise<Turn> {
        if (ai.key === '' && !(ai.own && ai.provider === 'ollama')) {
            throw new CodedRuntimeException('The assistant isn’t set up on this ServerOS: there’s no model key.');
        }
        const who = AiProviders.who(ai, 'the assistant');

        let response: Response;
        try {
            switch (ai.provider) {
                case 'anthropic':
                    response = await this.anthropic(ai, system, messages, tools, maxTokens);
                    break;
                case 'openai':
                    response = await this.responses(ai, system, messages, tools, maxTokens);
                    break;
                case 'custom':
                case 'openrouter':
                case 'ollama': {
                    const body = Object.fromEntries(Object.entries(AgentChat.chatCompletions(ai.model, system, messages, tools)).filter(([, v]) => !(Array.isArray(v) && v.length === 0)));
                    response = await (
                        await this.providers.compatible(ai, 90)
                    ).post(CompatibleEndpoint.url(toStr(ai.url ?? AiProviders.chatBase(ai.provider, null)), 'chat/completions'), { ...body, temperature: 0.2, max_completion_tokens: maxTokens * 2 });
                    break;
                }
                default:
                    response = await this.groq(ai, ai.model, system, messages, tools, maxTokens);
            }
            if (ai.provider === 'groq' && response.serverError()) {
                response = await this.groq(ai, ai.model, system, messages, tools, maxTokens);
            }
            if (ai.provider === 'groq' && AgentChat.malformedCall(response)) {
                response = await this.groq(ai, ai.model, system, messages, tools, maxTokens);
            }
            if (ai.provider === 'groq' && (response.status() === 429 || AgentChat.malformedCall(response)) && ai.model !== AgentChat.GROQ_FALLBACK) {
                response = await this.groq(ai, AgentChat.GROQ_FALLBACK, system, messages, tools, maxTokens);
            }
        } catch (e) {
            if (e instanceof ConnectionException) throw new CodedRuntimeException(`Couldn’t reach ${who}. Try again in a moment.`);
            throw e;
        }
        if (ai.provider === 'groq') {
            const call = AgentChat.unofferedCall(response);
            if (call !== null) return { text: '', calls: [call], model: ai.model };
        }
        if (!response.successful()) {
            const status = response.status();
            const why = toStr(response.json('error.message') ?? '');
            if (!ai.own && status >= 400 && status !== 429) {
                report(new CodedRuntimeException('Assistant model ' + status + ': ' + toStr(response.json('error.code') ?? response.json('error.type') ?? 'error')));
            }
            let message: string;
            if ((status === 401 || status === 403) && ai.own) message = ucfirst(who) + ' was refused. Check it in Settings › AI and MCP.';
            else if (status === 404 && ai.own) message = `That model isn’t available to ${who}: ${ai.model}.`;
            else if (status === 429) message = ucfirst(who) + ' is busy right now. Try again in a minute.';
            else message = ucfirst(who) + ' couldn’t answer (' + status + ')' + (ai.own && why !== '' ? ': ' + mbSubstr(why, 0, 160).replace(/\.+$/, '') : '') + '. Try again in a moment.';
            throw new CodedRuntimeException(message);
        }
        await AiUsageLog.record(ai, response);

        switch (ai.provider) {
            case 'anthropic':
                return AgentChat.readAnthropic(response, ai.model);
            case 'openai':
                return AgentChat.readResponses(response, ai.model);
            default:
                return AgentChat.readOpenai(response, ai.model);
        }
    }

    private static malformedCall(response: Response): boolean {
        return response.status() === 400 && ['tool_use_failed', 'invalid_tool_call', 'output_parse_failed'].includes(response.json('error.code')) && AgentChat.unofferedCall(response) === null;
    }

    private static unofferedCall(response: Response): ToolCall | null {
        if (response.status() !== 400 || response.json('error.code') !== 'tool_use_failed') return null;
        const generated = decode(toStr(response.json('error.failed_generation')));
        const name = isArr(generated) ? (generated as Record<string, unknown>).name : null;
        if (typeof name !== 'string' || !/^[a-z0-9_]{1,64}$/.test(name)) return null;
        let args: unknown = (generated as Record<string, unknown>).arguments ?? [];
        if (typeof args === 'string') args = decode(args);

        return { id: 'call_' + createHash('md5').update(String(Date.now() / 1000)).digest('hex').slice(0, 12), name, arguments: isArr(args) ? asObject(args) : {} };
    }

    private groq(ai: Ai, model: string, system: string, messages: Message[], tools: ChatTool[], maxTokens: number): Promise<Response> {
        const body = { ...AgentChat.chatCompletions(model, system, messages, tools), temperature: 0.2, max_completion_tokens: maxTokens, reasoning_effort: 'low', include_reasoning: false };

        return Http.withToken(ai.key).connectTimeout(10).timeout(90).post('https://api.groq.com/openai/v1/chat/completions', body);
    }

    /** The Chat Completions body Groq and every OpenAI-compatible API take. */
    private static chatCompletions(model: string, system: string, messages: Message[], tools: ChatTool[]): Record<string, unknown> {
        const wire: Record<string, unknown>[] = [{ role: 'system', content: system }];
        for (const m of messages) {
            if (m.role === 'assistant') {
                const out: Record<string, unknown> = { role: 'assistant' };
                if ((m.content ?? '') !== '') out.content = m.content;
                const calls = listOf(m.calls).map((c) => {
                    const call = c as ToolCall;
                    return { id: call.id, type: 'function', function: { name: call.name, arguments: objectJson(call.arguments) } };
                });
                if (calls.length > 0) out.tool_calls = calls;
                wire.push(out);
            } else if (m.role === 'tool') {
                wire.push({ role: 'tool', tool_call_id: m.id, content: m.content });
            } else {
                const images = listOf(m.image_data) as { type: string; data: string }[];
                wire.push({
                    role: 'user',
                    content:
                        images.length === 0
                            ? m.content
                            : [{ type: 'text', text: m.content }, ...images.map((image) => ({ type: 'image_url', image_url: { url: `data:${image.type};base64,${image.data}` } }))],
                });
            }
        }

        return {
            model,
            messages: wire,
            tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
        };
    }

    private responses(ai: Ai, system: string, messages: Message[], tools: ChatTool[], maxTokens: number): Promise<Response> {
        const input: unknown[] = [];
        for (const m of messages) {
            if (m.role === 'assistant') {
                // Keep encrypted reasoning and its function calls together, including across approvals.
                if ((m.openai_model ?? null) === ai.model && m.openai_output !== undefined && m.openai_output !== null) {
                    input.push(...listOf(m.openai_output));
                    continue;
                }
                if ((m.content ?? '') !== '') input.push({ role: 'assistant', content: m.content });
                for (const c of listOf(m.calls)) {
                    const call = c as ToolCall;
                    input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: objectJson(call.arguments) });
                }
            } else if (m.role === 'tool') {
                input.push({ type: 'function_call_output', call_id: m.id, output: m.content });
            } else if (listOf(m.image_data).length > 0) {
                input.push({
                    role: 'user',
                    content: [
                        { type: 'input_text', text: m.content },
                        ...(listOf(m.image_data) as { type: string; data: string }[]).map((image) => ({ type: 'input_image', image_url: `data:${image.type};base64,${image.data}` })),
                    ],
                });
            } else {
                input.push({ role: 'user', content: m.content });
            }
        }

        return Http.withToken(ai.key)
            .connectTimeout(10)
            .timeout(90)
            .post('https://api.openai.com/v1/responses', {
                model: ai.model,
                instructions: system,
                input,
                tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false })),
                max_output_tokens: maxTokens * 3,
                store: false,
                include: ['reasoning.encrypted_content'],
            });
    }

    private static readResponses(response: Response, model: string): Turn {
        if (response.json('status') !== 'completed') {
            throw new CodedRuntimeException('Your OpenAI key returned an incomplete answer. Try again.');
        }
        let text = '';
        const calls: ToolCall[] = [];
        const output = listOf(response.json('output', [])) as Record<string, unknown>[];
        for (const item of output) {
            const type = isArr(item) ? item.type : null;
            if ((type === 'message' || type === 'function_call') && item.status !== 'completed') {
                throw new CodedRuntimeException('Your OpenAI key returned an incomplete answer. Try again.');
            }
            if (type === 'message') {
                for (const p of listOf(item.content)) {
                    const part = p as Record<string, unknown>;
                    if (part.type === 'refusal') throw new CodedRuntimeException('OpenAI declined this request. Try a different question.');
                    if (part.type === 'output_text') text += toStr(part.text);
                }
            } else if (type === 'function_call') {
                const args = decode(toStr(item.arguments ?? ''));
                if (!isArr(args) || toStr(item.call_id ?? '') === '' || toStr(item.name ?? '') === '') {
                    throw new CodedRuntimeException('OpenAI returned an invalid tool call. Try again.');
                }
                calls.push({ id: toStr(item.call_id), name: toStr(item.name), arguments: asObject(args) });
            }
        }

        return { text: text.trim(), calls, model: toStr(elvis(response.json('model'), model)), openai_output: output };
    }

    private anthropic(ai: Ai, system: string, messages: Message[], tools: ChatTool[], maxTokens: number): Promise<Response> {
        const wire: { role: string; content: unknown }[] = [];
        for (const m of messages) {
            if (m.role === 'tool') {
                const block = { type: 'tool_result', tool_use_id: m.id, content: m.content };
                const last = wire[wire.length - 1];
                if (last !== undefined && last.role === 'user' && Array.isArray(last.content) && (last.content[0] as Record<string, unknown> | undefined)?.type === 'tool_result') {
                    last.content.push(block);
                } else {
                    wire.push({ role: 'user', content: [block] });
                }
                continue;
            }
            if (m.role === 'assistant') {
                const content: unknown[] = (m.content ?? '') !== '' ? [{ type: 'text', text: m.content }] : [];
                for (const c of listOf(m.calls)) {
                    const call = c as ToolCall;
                    content.push({ type: 'tool_use', id: call.id, name: call.name, input: asObject(call.arguments) });
                }
                wire.push({ role: 'assistant', content: content.length > 0 ? content : [{ type: 'text', text: '…' }] });
                continue;
            }
            const images = listOf(m.image_data) as { type: string; data: string }[];
            wire.push({
                role: 'user',
                content:
                    images.length === 0
                        ? toStr(m.content)
                        : [...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.type, data: image.data } })), { type: 'text', text: toStr(m.content) }],
            });
        }

        return Http.withHeaders({ 'x-api-key': ai.key, 'anthropic-version': '2023-06-01' })
            .connectTimeout(10)
            .timeout(120)
            .post('https://api.anthropic.com/v1/messages', {
                model: ai.model,
                max_tokens: maxTokens * 2,
                system,
                messages: wire,
                tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
            });
    }

    private static readOpenai(response: Response, model: string): Turn {
        const raw = response.json('choices.0.message', []);
        const message = (isArr(raw) ? raw : {}) as Record<string, unknown>;
        const calls: ToolCall[] = [];
        const listed = message.tool_calls;
        const entries: [string, unknown][] = Array.isArray(listed) ? listed.map((c, i) => [String(i), c]) : isArr(listed) ? Object.entries(listed) : [];
        for (const [i, c] of entries) {
            const call = (isArr(c) ? c : {}) as Record<string, unknown>;
            const fn = (isArr(call.function) ? call.function : {}) as Record<string, unknown>;
            const name = toStr(fn.name ?? '');
            if (name === '') continue;
            const args = decode(toStr(fn.arguments ?? '{}'));
            calls.push({ id: toStr(call.id ?? 'call_' + i), name, arguments: isArr(args) ? asObject(args) : {} });
        }

        return { text: toStr(message.content ?? '').trim(), calls, model: toStr(elvis(response.json('model'), model)) };
    }

    private static readAnthropic(response: Response, model: string): Turn {
        let text = '';
        const calls: ToolCall[] = [];
        for (const b of listOf(response.json('content', []))) {
            const block = (isArr(b) ? b : {}) as Record<string, unknown>;
            if (block.type === 'text') text += toStr(block.text ?? '');
            else if (block.type === 'tool_use') calls.push({ id: toStr(block.id), name: toStr(block.name), arguments: isArr(block.input) ? asObject(block.input) : {} });
        }

        return { text: text.trim(), calls, model: toStr(elvis(response.json('model'), model)) };
    }
}
