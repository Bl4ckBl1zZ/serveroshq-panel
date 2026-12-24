/**
 * App\Support\Ai\AiProviders (app/Support/Ai/AiProviders.php): the workspace's own AI keys
 * and ServerOS's hosted model (Groq), and the calls every AI feature makes on them.
 *
 * Resolve it with `AiProviders.make()` (the container, under the PHP class name, so a test
 * can bind a fake). A refused call throws CodedRuntimeException (PHP's RuntimeException).
 */
import { ConnectionException, Http, type PendingRequest, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { createHash } from 'node:crypto';
import { AiFeatures } from './AiFeatures';
import { AiUsageLog } from './AiUsageLog';
import { CompatibleEndpoint } from './CompatibleEndpoint';
import { CodedRuntimeException, elvis, isArr, isNumeric, mbSubstr, round, toInt, toStr, ucfirst } from './php';

export interface Ai {
    provider: string;
    key: string;
    model: string;
    own: boolean;
    url?: string;
    workspace?: number;
    feature?: string;
}

export interface ModelOption {
    id: string;
    label: string;
}

export interface ModelOptions {
    provider: string;
    label: string;
    default: string;
    models: ModelOption[];
}

type Meta = Record<string, string | number | boolean | null>;

const PHP_MODEL_PATTERN = /^[A-Za-z0-9._:/[\]-]{1,80}\n?$/;

export const PROVIDERS: Record<string, { label: string; model: string; prefix: string }> = {
    anthropic: { label: 'Anthropic', model: 'claude-sonnet-5-5', prefix: 'sk-ant-' },
    openai: { label: 'OpenAI', model: 'gpt-5', prefix: 'sk-' },
    custom: { label: 'OpenAI-compatible', model: '', prefix: '' },
    openrouter: { label: 'OpenRouter', model: 'openrouter/auto', prefix: 'sk-or-' },
    ollama: { label: 'Ollama', model: '', prefix: '' },
};

function workspaceId(workspace: Workspace | number): number {
    // Not `instanceof`: the dev server can load the model class twice (proxy and route handler bundles).
    return typeof workspace === 'number' ? workspace : workspace.id;
}

/** strtotime() for the dates providers send (ISO 8601); 0 when it can't be read. */
function strtotime(value: string): number {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
}

export class AiProviders {
    static readonly phpClass = 'App\\Support\\Ai\\AiProviders';

    static readonly PROVIDERS = PROVIDERS;

    static readonly PREFERENCE = ['anthropic', 'openai', 'openrouter', 'ollama', 'custom'];

    /** Spoken to through the OpenAI-compatible Chat Completions API. */
    static readonly COMPATIBLE = ['custom', 'openrouter', 'ollama'];

    static readonly OPENROUTER = 'https://openrouter.ai/api/v1';

    static readonly FALLBACK_MODELS: Record<string, Record<string, string>> = {
        anthropic: { 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-fable-5-1': 'Claude Fable 5.1' },
        openai: { 'gpt-5': 'GPT-5', 'gpt-5-mini': 'GPT-5 mini' },
        custom: {},
        openrouter: { 'openrouter/auto': 'Auto router' },
        ollama: {},
    };

    /** PHP: '/^[A-Za-z0-9._:\/\[\]-]{1,80}$/' ($ also matches before a final newline). */
    static readonly MODEL_PATTERN = PHP_MODEL_PATTERN;

    /** The pattern as PHP writes it, for validation rules. */
    static readonly MODEL_PATTERN_PHP = '/^[A-Za-z0-9._:\\/\\[\\]-]{1,80}$/';

    private static readonly ANTHROPIC_VERSION = '2023-06-01';

    /** How many models of a provider's list are kept, newest first: all of OpenRouter's (about 500) with room to grow. */
    private static readonly MAX_MODELS: Record<string, number> = { openrouter: 1000, custom: 500, ollama: 200 };

    private static readonly MAX_MODELS_OTHER = 100;

    constructor(private readonly endpoint: CompatibleEndpoint = new CompatibleEndpoint()) {}

    static make(): AiProviders {
        return app.make(AiProviders.phpClass, () => new AiProviders());
    }

    private static own(provider: string, key: WorkspaceAiKey, model: string | null = null): Ai {
        const ai: Ai = { provider, key: key.key, model: model ?? elvis(key.model, PROVIDERS[provider].model) ?? '', own: true, workspace: key.workspace_id };
        if (AiProviders.COMPATIBLE.includes(provider)) ai.url = AiProviders.chatBase(provider, key.base_url);
        return ai;
    }

    /** A connected key with one of its models, or its default. */
    static using(key: WorkspaceAiKey, model: string | null = null): Ai {
        return AiProviders.own(key.provider, key, model);
    }

    /** Where a provider's Chat Completions API lives: OpenRouter's is fixed, Ollama's is /v1 on its address. */
    static chatBase(provider: string, base: string | null | undefined): string {
        switch (provider) {
            case 'openrouter':
                return AiProviders.OPENROUTER;
            case 'ollama':
                return toStr(base).replace(/\/+$/, '') + '/v1';
            default:
                return toStr(base);
        }
    }

    /** An Ollama address as it's kept: its root, without the /v1 or /api a pasted address may end in. */
    static ollamaBase(url: string): string | null {
        const normal = CompatibleEndpoint.normalise(url);
        return normal === null ? null : normal.replace(/\/(v1|api)$/, '');
    }

    static openRouterHeaders(): Record<string, string> {
        const title = toStr(elvis(config('services.openrouter.title'), config('app.name')));

        return {
            'HTTP-Referer': toStr(elvis(config('services.openrouter.referer'), config('app.url'))),
            'X-OpenRouter-Title': title,
            'X-Title': title,
        };
    }

    static seesImages(ai: { provider: string; model: string }): boolean {
        switch (ai.provider) {
            case 'anthropic':
                return true;
            case 'openai':
                // Every current OpenAI chat model reads images; only old text-only ones don't.
                return !/^(gpt-3\.5|gpt-4-|gpt-4$|o1-mini|o3-mini)/.test(ai.model);
            default:
                return ai.model === config('services.groq.vision_model') || /(llama-4|vision|qwen3\.[6-9])/i.test(ai.model);
        }
    }

    /** The model for a message with images: Ask AI's own model moves to one that can see them. */
    static forImages(ai: Ai): Ai {
        const vision = toStr(config('services.groq.vision_model'));

        return !ai.own && !AiProviders.seesImages(ai) && vision !== '' ? { ...ai, model: vision } : ai;
    }

    static who(ai: Ai, hosted: string): string {
        if (!ai.own) return hosted;

        return ai.provider === 'ollama' ? 'your Ollama' : 'your ' + (PROVIDERS[ai.provider]?.label ?? ai.provider) + ' key';
    }

    async key(workspace: Workspace | number, provider: string): Promise<WorkspaceAiKey | null> {
        return WorkspaceAiKey.query().where('workspace_id', workspaceId(workspace)).where('provider', provider).first();
    }

    /**
     * The first key in the order of preference, or the panel's own model:
     * what a feature uses when nobody picked a model for it.
     */
    async forAgent(workspace: Workspace | number): Promise<Ai> {
        for (const provider of AiProviders.PREFERENCE) {
            const key = await this.key(workspace, provider);
            if (key !== null) return AiProviders.own(provider, key);
        }

        return AiProviders.hosted(workspace);
    }

    static hosted(workspace: Workspace | number): Ai {
        return { provider: 'groq', key: toStr(config('services.groq.key')), model: toStr(config('services.groq.model')), own: false, workspace: workspaceId(workspace) };
    }

    /**
     * What one feature runs on: the provider and model picked for it while
     * that key is connected, otherwise the first key or the panel's model.
     */
    async forFeature(workspace: Workspace | number, feature: string): Promise<Ai> {
        const choice = await AiFeatures.choice(workspace, feature);
        const key = choice === null ? null : await this.key(workspace, choice.provider);
        const ai = choice !== null && key !== null ? AiProviders.own(choice.provider, key, choice.model) : await this.forAgent(workspace);

        return { ...ai, feature };
    }

    async forChat(workspace: Workspace | number, choice: string | null): Promise<Ai> {
        if (choice !== null && choice.includes(':')) {
            const at = choice.indexOf(':');
            const provider = choice.slice(0, at);
            const model = choice.slice(at + 1);
            const key = PROVIDERS[provider] !== undefined && PHP_MODEL_PATTERN.test(model) ? await this.key(workspace, provider) : null;
            if (key !== null) {
                return { ...AiProviders.own(provider, key, model), feature: AiFeatures.ASSISTANT };
            }
        }

        return this.forFeature(workspace, AiFeatures.ASSISTANT);
    }

    /** Each connected key with the models it can use, read live from the provider and kept for an hour. */
    async modelOptions(workspace: Workspace, only: string[] | null = null): Promise<ModelOptions[]> {
        const options: ModelOptions[] = [];
        for (const provider of AiProviders.PREFERENCE) {
            if (only !== null && !only.includes(provider)) continue;
            const key = await this.key(workspace, provider);
            if (key === null) continue;
            const fallback = elvis(key.model, PROVIDERS[provider].model) ?? '';
            const models = await this.models(key);
            if (fallback !== '' && !models.some((m) => m.id === fallback)) {
                models.unshift({ id: fallback, label: fallback });
            }
            options.push({ provider, label: PROVIDERS[provider].label, default: fallback, models });
        }

        return options;
    }

    async models(key: WorkspaceAiKey, fresh = false): Promise<ModelOption[]> {
        const provider = key.provider;
        const cacheKey = `ai-models:${key.workspace_id}:${provider}:` + createHash('sha256').update(`${key.key}|${toStr(key.base_url)}`).digest('hex').slice(0, 16);
        let models = fresh ? null : await Cache.get(cacheKey);
        if (!Array.isArray(models) || models.length === 0) {
            models = await this.listModels(provider, key.key, key.base_url);
            if ((models as ModelOption[]).length > 0) {
                await Cache.put(cacheKey, models, now().addHour());
            }
        }
        const list = models as ModelOption[];
        if (list.length > 0) return list.map((m) => ({ id: m.id, label: m.label }));

        return Object.entries(AiProviders.FALLBACK_MODELS[provider] ?? {}).map(([id, label]) => ({ id, label }));
    }

    private async listModels(provider: string, key: string, url: string | null): Promise<ModelOption[]> {
        let response: Response;
        try {
            switch (provider) {
                case 'anthropic':
                    response = await this.anthropic(key, 8).get('https://api.anthropic.com/v1/models', { limit: 100 });
                    break;
                case 'custom':
                    response = await (await this.endpoint.request(toStr(url), key, 8)).get(CompatibleEndpoint.url(toStr(url), 'models'));
                    break;
                case 'openrouter':
                    response = await this.openRouter(key, 8).get(AiProviders.OPENROUTER + '/models');
                    break;
                case 'ollama':
                    response = await (await this.endpoint.request(toStr(url), key, 8)).get(CompatibleEndpoint.url(toStr(url), 'api/tags'));
                    break;
                default:
                    response = await Http.withToken(key).timeout(8).get('https://api.openai.com/v1/models');
            }
        } catch (e) {
            if (e instanceof ConnectionException || e instanceof RuntimeException) return [];
            throw e;
        }
        if (!response.successful()) return [];

        return AiProviders.readModels(provider, response).slice(0, AiProviders.MAX_MODELS[provider] ?? AiProviders.MAX_MODELS_OTHER);
    }

    /** Every model a provider listed, newest first. */
    private static readModels(provider: string, response: Response): ModelOption[] {
        const models: (ModelOption & { created: number })[] = [];
        const raw = provider === 'ollama' ? response.json('models', []) : response.json('data', []);
        const listed: unknown[] = Array.isArray(raw) ? raw : isArr(raw) ? Object.values(raw) : raw === null ? [] : [raw];
        for (const entry of listed) {
            if (!isArr(entry)) continue;
            const model = entry as Record<string, unknown>;
            const id = toStr(provider === 'ollama' ? (model.name ?? model.model ?? '') : (model.id ?? ''));
            if (id === '' || !PHP_MODEL_PATTERN.test(id)) continue;
            if (provider === 'openai' && (!/^(gpt-|o\d|chatgpt-)/.test(id) || /(embedding|audio|realtime|transcribe|tts|image|search|instruct|moderation|dall-e|whisper)/.test(id))) continue;
            if (provider === 'ollama' && /embed/i.test(id)) continue;
            const details = isArr(model.details) ? (model.details as Record<string, unknown>) : {};
            let label: string;
            if (provider === 'ollama') {
                label = (id + (typeof details.parameter_size === 'string' ? ' · ' + details.parameter_size : '')).trim();
            } else if (provider === 'openrouter') {
                label = toStr(model.name ?? id);
            } else {
                label = toStr(model.display_name ?? id);
            }
            const when = model.created ?? model.created_at ?? model.modified_at ?? null;
            models.push({ id, label, created: isNumeric(when) ? toInt(Number(when)) : typeof when === 'string' ? strtotime(when) : 0 });
        }
        // usort is stable in PHP 8.
        models.sort((a, b) => b.created - a.created);

        return models.map((m) => ({ id: m.id, label: m.label }));
    }

    private anthropic(key: string, timeout: number): PendingRequest {
        return Http.withHeaders({ 'x-api-key': key, 'anthropic-version': AiProviders.ANTHROPIC_VERSION }).connectTimeout(10).timeout(timeout);
    }

    private openRouter(key: string, timeout: number): PendingRequest {
        return Http.withToken(key).withHeaders(AiProviders.openRouterHeaders()).connectTimeout(10).timeout(timeout);
    }

    /**
     * The request for an OpenAI-compatible provider: OpenRouter with its
     * app headers, anything else at its own address with that address pinned.
     */
    async compatible(ai: Ai, timeout: number): Promise<PendingRequest> {
        return ai.provider === 'openrouter' ? this.openRouter(ai.key, timeout) : this.endpoint.request(toStr(ai.url ?? ''), ai.key, timeout);
    }

    async json(ai: Ai, system: string, user: string, maxTokens = 1800): Promise<[Record<string, unknown>, string]> {
        const response = await this.call(ai, system, user, maxTokens, true);

        const text = ai.provider === 'openai' ? this.openaiJsonText(response) : ai.provider === 'anthropic' ? AiProviders.anthropicText(response) : toStr(response.json('choices.0.message.content'));

        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        let answer: unknown = null;
        if (start !== -1 && end !== -1) {
            try {
                answer = JSON.parse(ai.provider === 'openai' ? text : text.slice(start, end + 1));
            } catch {
                answer = null;
            }
        }
        if (!isArr(answer) || (ai.provider === 'openai' && !text.trimStart().startsWith('{'))) {
            throw new CodedRuntimeException('The model’s answer wasn’t in the shape it was asked for. Try again.');
        }

        return [answer as Record<string, unknown>, toStr(elvis(response.json('model'), ai.model))];
    }

    /** A short plain answer, like the reply to a test prompt. */
    async complete(ai: Ai, system: string, user: string, maxTokens = 200): Promise<{ text: string; model: string; input: number; output: number }> {
        const response = await this.call(ai, system, user, maxTokens, false);
        const text = ai.provider === 'openai' ? this.openaiJsonText(response) : ai.provider === 'anthropic' ? AiProviders.anthropicText(response) : toStr(response.json('choices.0.message.content'));
        const [input, output] = AiUsageLog.tokens(ai.provider, response);

        return { text: text.trim(), model: toStr(elvis(response.json('model'), ai.model)), input, output };
    }

    private async call(ai: Ai, system: string, user: string, maxTokens: number, json: boolean): Promise<Response> {
        if (ai.key === '' && !(ai.own && ai.provider === 'ollama')) {
            throw new CodedRuntimeException('The agent isn’t set up on this ServerOS: there’s no model key.');
        }
        const who = AiProviders.who(ai, 'the model');

        let response: Response;
        try {
            switch (ai.provider) {
                case 'custom':
                case 'openrouter':
                case 'ollama':
                    response = await (
                        await this.compatible(ai, 120)
                    ).post(CompatibleEndpoint.url(toStr(ai.url ?? AiProviders.chatBase(ai.provider, null)), 'chat/completions'), {
                        model: ai.model,
                        temperature: 0.2,
                        max_completion_tokens: maxTokens,
                        messages: [
                            { role: 'system', content: system },
                            { role: 'user', content: user },
                        ],
                    });
                    break;
                case 'anthropic':
                    response = await this.anthropic(ai.key, 120).post('https://api.anthropic.com/v1/messages', {
                        model: ai.model,
                        max_tokens: maxTokens,
                        // No temperature: newer Claude models (Haiku 5.5 and up) refuse it.
                        system,
                        messages: [{ role: 'user', content: user }],
                    });
                    break;
                case 'openai':
                    response = await Http.withToken(ai.key)
                        .connectTimeout(10)
                        .timeout(120)
                        .post('https://api.openai.com/v1/responses', {
                            model: ai.model,
                            instructions: system,
                            input: [{ role: 'user', content: user }],
                            max_output_tokens: maxTokens * 2,
                            ...(json ? { text: { format: { type: 'json_object' } } } : {}),
                            store: false,
                        });
                    break;
                default:
                    response = await Http.withToken(ai.key)
                        .connectTimeout(10)
                        .timeout(90)
                        .post('https://api.groq.com/openai/v1/chat/completions', {
                            model: ai.model,
                            temperature: 0.2,
                            max_completion_tokens: maxTokens,
                            reasoning_effort: 'medium',
                            include_reasoning: false,
                            ...(json ? { response_format: { type: 'json_object' } } : {}),
                            messages: [
                                { role: 'system', content: system },
                                { role: 'user', content: user },
                            ],
                        });
            }
        } catch (e) {
            if (e instanceof ConnectionException) throw new CodedRuntimeException(`Couldn’t reach ${who}. Try again in a minute.`);
            throw e;
        }

        if (!response.successful()) {
            const why = toStr(response.json('error.message') ?? '');
            const status = response.status();
            let message: string;
            if (status === 401 || status === 403) message = ucfirst(who) + ' was refused. Check it in Settings › AI and MCP.';
            else if (status === 404 && ai.own) message = `That model isn’t available to ${who}: ` + ai.model + '.';
            else if (status === 429) message = ucfirst(who) + ' is out of requests for now. Try again in a minute.';
            else message = ucfirst(who) + ' didn’t answer (' + status + ')' + (why !== '' ? ': ' + mbSubstr(why, 0, 160).replace(/\.+$/, '') : '') + '. Try again in a minute.';
            throw new CodedRuntimeException(message);
        }
        await AiUsageLog.record(ai, response);

        return response;
    }

    private static anthropicText(response: Response): string {
        const content = response.json('content', []);
        const parts: unknown[] = Array.isArray(content) ? content : isArr(content) ? Object.values(content) : [];
        return parts.map((c) => (isArr(c) && (c as Record<string, unknown>).type === 'text' ? toStr((c as Record<string, unknown>).text ?? '') : '')).join('');
    }

    private openaiJsonText(response: Response): string {
        if (response.json('status') !== 'completed') {
            throw new CodedRuntimeException('The model didn’t finish its answer. Try again.');
        }

        let text = '';
        const output = response.json('output', []);
        for (const item of Array.isArray(output) ? output : isArr(output) ? Object.values(output) : []) {
            if (!isArr(item) || (item as Record<string, unknown>).type !== 'message') continue;
            const message = item as Record<string, unknown>;
            if (message.status !== 'completed') {
                throw new CodedRuntimeException('The model didn’t finish its answer. Try again.');
            }
            const content = message.content;
            for (const part of Array.isArray(content) ? content : isArr(content) ? Object.values(content) : []) {
                if (!isArr(part)) continue;
                const p = part as Record<string, unknown>;
                if (p.type === 'refusal') {
                    throw new CodedRuntimeException('The model declined to answer. Try asking another way.');
                }
                if (p.type === 'output_text') text += toStr(p.text ?? '');
            }
        }

        return text;
    }

    async verify(provider: string, key: string, url: string | null = null): Promise<void> {
        await this.account(provider, key, url);
    }

    /**
     * Checks a key with its provider and says what the provider told us
     * about the account: names and counts only, never the key. A refused
     * key throws with code 401; a wrong address with code 422.
     */
    async account(provider: string, key: string, url: string | null = null): Promise<{ meta: Meta; models: ModelOption[] }> {
        const addressed = provider === 'custom' || provider === 'ollama';
        const name = addressed ? CompatibleEndpoint.host(toStr(url)) : PROVIDERS[provider].label;
        let response: Response;
        try {
            switch (provider) {
                case 'anthropic':
                    response = await this.anthropic(key, 15).get('https://api.anthropic.com/v1/models', { limit: 100 });
                    break;
                case 'custom':
                    response = await (await this.endpoint.request(toStr(url), key, 15)).get(CompatibleEndpoint.url(toStr(url), 'models'));
                    break;
                case 'openrouter':
                    response = await this.openRouter(key, 15).get(AiProviders.OPENROUTER + '/key');
                    break;
                case 'ollama':
                    response = await (await this.endpoint.request(toStr(url), key, 15)).get(CompatibleEndpoint.url(toStr(url), 'api/tags'));
                    break;
                default:
                    response = await Http.withToken(key).timeout(15).get('https://api.openai.com/v1/models');
            }
        } catch (e) {
            if (e instanceof ConnectionException) throw new CodedRuntimeException('Couldn’t reach ' + name + ' to check the key. Try again.', 422);
            if (e instanceof RuntimeException) throw new CodedRuntimeException(e.message, 422);
            throw e;
        }
        if (response.status() === 401 || response.status() === 403) {
            throw new CodedRuntimeException(provider === 'ollama' ? name + ' didn’t accept that token.' : name + ' didn’t accept that key.', 401);
        }
        if (addressed && response.redirect()) {
            throw new CodedRuntimeException(name + ' sent the request somewhere else. Use the address it ends up at.', 422);
        }
        const missing =
            provider === 'ollama'
                ? 'There’s no Ollama at that address. Use the address Ollama listens on, like https://ollama.example.com.'
                : 'There’s no OpenAI-compatible API at that address. It usually ends in /v1.';
        if (addressed && response.status() === 404) {
            throw new CodedRuntimeException(missing, 422);
        }
        if (!response.successful()) {
            throw new CodedRuntimeException(name + ' couldn’t check the key right now (' + response.status() + '). Try again.', 422);
        }
        // A site that serves a page for every path answers 200 too; an API lists its models.
        const list = provider === 'ollama' ? 'models' : 'data';
        if (addressed && (!isArr(response.json()) || !isArr(response.json(list)))) {
            throw new CodedRuntimeException(missing, 422);
        }

        const listed = provider === 'openrouter' || provider === 'ollama' ? [] : AiProviders.readModels(provider, response);
        let found: { meta: Meta; models: ModelOption[] };
        switch (provider) {
            case 'anthropic':
                found = {
                    meta: withoutNulls({
                        organization: AiProviders.header(response, 'anthropic-organization-id'),
                        workspace: AiProviders.header(response, 'anthropic-workspace-id'),
                        models: listed.length,
                    }),
                    models: listed,
                };
                break;
            case 'openai':
                found = { meta: withoutNulls({ organization: AiProviders.header(response, 'openai-organization'), models: listed.length }), models: listed };
                break;
            case 'openrouter':
                found = await this.openRouterAccount(key, response);
                break;
            case 'ollama':
                found = await this.ollamaAccount(key, toStr(url), response);
                break;
            default:
                found = { meta: { models: listed.length }, models: listed };
        }

        return { meta: found.meta, models: found.models.slice(0, AiProviders.MAX_MODELS[provider] ?? AiProviders.MAX_MODELS_OTHER) };
    }

    private async openRouterAccount(key: string, response: Response): Promise<{ meta: Meta; models: ModelOption[] }> {
        const raw = response.json('data', []);
        const data: Record<string, unknown> = isArr(raw) ? (raw as Record<string, unknown>) : {};
        const label = typeof data.label === 'string' && !data.label.includes('...') ? mbSubstr(data.label, 0, 80) : null;
        let models: ModelOption[] = [];
        try {
            const listed = await this.openRouter(key, 15).get(AiProviders.OPENROUTER + '/models');
            models = listed.successful() ? AiProviders.readModels('openrouter', listed) : [];
        } catch (e) {
            if (!(e instanceof ConnectionException)) throw e;
        }

        return {
            meta: withoutNulls({
                key_label: label,
                limit: isNumeric(data.limit) ? round(Number(data.limit), 2) : null,
                limit_remaining: isNumeric(data.limit_remaining) ? round(Number(data.limit_remaining), 2) : null,
                limit_reset: typeof data.limit_reset === 'string' ? mbSubstr(data.limit_reset, 0, 20) : null,
                usage_monthly: isNumeric(data.usage_monthly) ? round(Number(data.usage_monthly), 2) : null,
                free_tier: typeof data.is_free_tier === 'boolean' ? data.is_free_tier : null,
                models: models.length === 0 ? null : models.length,
            }),
            models,
        };
    }

    private async ollamaAccount(key: string, url: string, tags: Response): Promise<{ meta: Meta; models: ModelOption[] }> {
        const models = AiProviders.readModels('ollama', tags);
        if (models.length === 0) {
            throw new CodedRuntimeException('That Ollama has no models yet. Pull one first, like ollama pull qwen3.', 422);
        }
        let version: string | null = null;
        try {
            const answer = await (await this.endpoint.request(url, key, 10)).get(CompatibleEndpoint.url(url, 'api/version'));
            version = answer.successful() && typeof answer.json('version') === 'string' ? mbSubstr(toStr(answer.json('version')), 0, 20) : null;
        } catch (e) {
            if (!(e instanceof ConnectionException || e instanceof RuntimeException)) throw e;
        }

        return { meta: withoutNulls({ version, host: CompatibleEndpoint.host(url), models: models.length }), models };
    }

    private static header(response: Response, name: string): string | null {
        const value = response.header(name).trim();

        return value === '' ? null : mbSubstr(value, 0, 80);
    }
}

function withoutNulls(meta: Record<string, string | number | boolean | null>): Meta {
    return Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null));
}

