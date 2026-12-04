/**
 * Mirrors tests/Support/FakeAiProviders.php.
 *
 * Stand-ins for the AI APIs the panel calls: Anthropic, OpenAI, OpenRouter
 * and one Ollama server. Each checks its key, lists its models, answers a
 * chat with token usage, records every call and can fail the next one.
 *
 *   const ai = FakeAiProviders.install();
 *   ai.failNext('anthropic', '/v1/messages', 529);
 *   expect(ai.callsTo('openai', '/v1/responses')).toHaveLength(1);
 */
import { type FakeResponse, Http, phpJsonEncode, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface AiCall {
    provider: string;
    method: string;
    url: string;
    path: string;
    headers: Record<string, string[]>;
    body: Json;
}

export interface OllamaModel {
    name: string;
    modified_at: string;
    details: Record<string, string>;
}

function isEmpty(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

export class FakeAiProviders {
    static readonly ANTHROPIC = 'fake-anthropic-key-for-tests';

    static readonly OPENAI = 'fake-openai-key-for-tests';

    static readonly OPENROUTER = 'fake-openrouter-key-for-tests';

    static readonly OLLAMA_TOKEN = 'fake-ollama-token-for-tests';

    static readonly OLLAMA = 'https://ollama.acme.dev';

    calls: AiCall[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    /** Whether the fake Ollama asks for a token, like one behind a proxy. */
    ollamaToken = false;

    ollamaModels: OllamaModel[] = [
        { name: 'qwen3-coder:30b', modified_at: '2026-11-20T10:00:00Z', details: { parameter_size: '30.5B' } },
        { name: 'llama3.3:latest', modified_at: '2026-10-01T10:00:00Z', details: { parameter_size: '70.6B' } },
        { name: 'nomic-embed-text:latest', modified_at: '2026-09-01T10:00:00Z', details: { parameter_size: '137M' } },
    ];

    static install(strict = true): FakeAiProviders {
        const fake = new FakeAiProviders();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({
            'api.anthropic.com/*': (r: Request) => fake.handle('anthropic', r),
            'api.openai.com/*': (r: Request) => fake.handle('openai', r),
            'openrouter.ai/*': (r: Request) => fake.handle('openrouter', r),
            'ollama.acme.dev/*': (r: Request) => fake.handle('ollama', r),
            'ollama.internal:11434/*': (r: Request) => fake.handle('ollama', r),
        });

        return fake;
    }

    failNext(provider: string, path: string, status: number, body: Json = []): this {
        (this.failures[`${provider} ${path}`] ??= []).push({ status, body });

        return this;
    }

    callsTo(provider: string, path: string | null = null): AiCall[] {
        return this.calls.filter((c) => c.provider === provider && (path === null || c.path === path));
    }

    handle(provider: string, request: Request): FakeResponse {
        const path = parseUri(request.url()).path;
        const body = request.method() === 'GET' ? [] : toArray(request.data());
        this.calls.push({ provider, method: request.method(), url: request.url(), path, headers: request.headers(), body });

        if (!this.authorised(provider, request)) {
            switch (provider) {
                case 'anthropic':
                    return Http.response({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401);
                case 'openrouter':
                    return Http.response({ error: { code: 401, message: 'No auth credentials found' } }, 401);
                case 'ollama':
                    return Http.response('Unauthorized', 401);
                default:
                    return Http.response({ error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401);
            }
        }
        const key = `${provider} ${path}`;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Json };

            return Http.response(isEmpty(failure.body) ? { error: { message: 'Overloaded' } } : failure.body, failure.status);
        }

        switch (`${provider} ${request.method()} ${path}`) {
            case 'anthropic GET /v1/models':
                return Http.response(
                    {
                        data: [
                            { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-21T00:00:00Z' },
                            { type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', created_at: '2026-09-01T00:00:00Z' },
                            { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-08-01T00:00:00Z' },
                        ],
                        has_more: false,
                        first_id: 'claude-opus-5-5',
                        last_id: 'claude-haiku-5-5',
                    },
                    200,
                    { 'anthropic-organization-id': 'org-acme-1234', 'anthropic-workspace-id': 'wrkspc_acme_default', 'request-id': 'req_fake' },
                );
            case 'anthropic POST /v1/messages':
                return Http.response({
                    id: 'msg_fake',
                    type: 'message',
                    role: 'assistant',
                    model: toStr(body.model ?? ''),
                    content: [{ type: 'text', text: this.reply(body) }],
                    stop_reason: 'end_turn',
                    usage: { input_tokens: 120, cache_read_input_tokens: 30, output_tokens: 40 },
                });
            case 'openai GET /v1/models':
                return Http.response(
                    {
                        object: 'list',
                        data: [
                            { id: 'gpt-6.1-sol', object: 'model', created: 1790000000 },
                            { id: 'gpt-5', object: 'model', created: 1750000000 },
                            { id: 'text-embedding-3-large', object: 'model', created: 1700000000 },
                        ],
                    },
                    200,
                    { 'openai-organization': 'acme-labs', 'openai-version': '2020-10-01' },
                );
            case 'openai POST /v1/responses':
                return Http.response({
                    id: 'resp_fake',
                    status: 'completed',
                    model: toStr(body.model ?? ''),
                    output: [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: this.reply(body) }] }],
                    usage: { input_tokens: 200, output_tokens: 60, total_tokens: 260 },
                });
            case 'openrouter GET /api/v1/key':
                return Http.response({
                    data: {
                        label: 'ServerOS panel',
                        limit: 25,
                        limit_reset: 'monthly',
                        limit_remaining: 18.5,
                        usage: 6.5,
                        usage_daily: 0.5,
                        usage_weekly: 2,
                        usage_monthly: 6.5,
                        is_free_tier: false,
                    },
                });
            case 'openrouter GET /api/v1/models':
                return Http.response({
                    data: [
                        { id: 'qwen/qwen3-coder', name: 'Qwen: Qwen3 Coder', created: 1785000000 },
                        { id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5', created: 1790000000 },
                        { id: 'openrouter/auto', name: 'Auto Router', created: 1700000000 },
                    ],
                });
            case 'openrouter POST /api/v1/chat/completions':
            case 'ollama POST /v1/chat/completions':
                return Http.response(this.completion(body));
            case 'ollama GET /api/tags':
                return Http.response({ models: this.ollamaModels.map((m) => ({ ...m, model: m.name, size: 1000, digest: 'abc' })) });
            case 'ollama GET /api/version':
                return Http.response({ version: '0.13.0' });
            default:
                return Http.response({ error: { message: 'Not found' } }, 404);
        }
    }

    private authorised(provider: string, request: Request): boolean {
        const bearer = request.header('Authorization')[0] ?? null;

        switch (provider) {
            case 'anthropic':
                return (request.header('x-api-key')[0] ?? null) === FakeAiProviders.ANTHROPIC;
            case 'openai':
                return bearer === 'Bearer ' + FakeAiProviders.OPENAI;
            case 'openrouter':
                return (parseUri(request.url()).path.endsWith('/models') && bearer === null) || bearer === 'Bearer ' + FakeAiProviders.OPENROUTER;
            default:
                return !this.ollamaToken || bearer === 'Bearer ' + FakeAiProviders.OLLAMA_TOKEN;
        }
    }

    private reply(body: Json): string {
        const asked = phpJsonEncode(body);

        return asked.includes('readme') || asked.includes('JSON') ? '{"title":"ok"}' : 'Hello ServerOS, this is the model.';
    }

    private completion(body: Json): Json {
        return {
            id: 'chatcmpl-fake',
            object: 'chat.completion',
            model: toStr(body.model ?? ''),
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: this.reply(body) } }],
            usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
        };
    }
}
