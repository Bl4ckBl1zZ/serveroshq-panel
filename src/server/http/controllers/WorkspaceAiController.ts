/**
 * App\Http\Controllers\WorkspaceAiController (app/Http/Controllers/WorkspaceAiController.php):
 * the workspace's own AI keys in Settings › AI and MCP.
 *
 *   update   PUT     {workspace}/settings/ai/{provider}       workspace.settings.ai.update   #[Audited]
 *   destroy  DELETE  {workspace}/settings/ai/{provider}       workspace.settings.ai.destroy  #[Audited]
 *   models   PUT     {workspace}/settings/ai/models           workspace.settings.ai.models   #[Audited]
 *   test     POST    {workspace}/settings/ai/{provider}/test  workspace.settings.ai.test     #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders, PROVIDERS } from '@/server/support/Ai/AiProviders';
import { CompatibleEndpoint } from '@/server/support/Ai/CompatibleEndpoint';
import { codeOf, elvis } from '@/server/support/Ai/php';
import { AssistantAllowance } from '@/server/support/Assistant/AssistantAllowance';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AiAccounts } from '@/server/support/Integrations/Ai/AiAccounts';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abort, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, destroy: Audited, models: Audited, test: Audited };

/** WorkspaceAiController::props($workspace, $canManage): the AI providers block of Settings › AI and MCP. */
export async function props(workspace: Workspace, canManage: boolean): Promise<{ providers: Record<string, unknown>[]; agentUses: string; canManage: boolean }> {
    await AiAccounts.sync(workspace);
    const keys = new Map<string, WorkspaceAiKey>();
    for (const key of await WorkspaceAiKey.query().where('workspace_id', workspace.id).with('user').get()) keys.set(key.provider, key);
    const accounts = new Map<string, number>();
    for (const row of await workspace.integrations().whereIn('provider', AiAccounts.PROVIDERS).get()) accounts.set(row.provider, row.id);
    const uses = await AiProviders.make().forFeature(workspace, AiFeatures.FIXES);

    const providers: Record<string, unknown>[] = [];
    for (const [provider, p] of Object.entries(PROVIDERS)) {
        const key = keys.get(provider) ?? null;
        const user = key === null ? null : await key.related<User | null>('user');
        providers.push({
            provider,
            label: p.label,
            defaultModel: p.model,
            connected: key !== null,
            hint: key?.hint ?? null,
            model: key?.model ?? null,
            baseUrl: key?.base_url ?? null,
            by: user?.name ?? null,
            connectedAt: key?.created_at?.toIso8601String() ?? null,
            accountId: accounts.get(provider) ?? null,
            fallbacks: canManage && key !== null ? await AiFeatures.fallbacks(workspace, provider) : [],
        });
    }

    return {
        providers,
        agentUses: uses.own ? PROVIDERS[uses.provider].label + ' · ' + uses.model : 'ServerOS',
        canManage,
    };
}

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const provider = String(req.routeParameter('provider'));
    const ai = AiProviders.make();
    await Gate.authorize('manageSettings', workspace);
    abortUnless(PROVIDERS[provider] !== undefined, 404);
    const existing = await ai.key(workspace, provider);
    const custom = provider === 'custom';
    const ollama = provider === 'ollama';
    const addressed = custom || ollama;
    const data = await req.validate(
        {
            key: [existing !== null || ollama ? 'nullable' : 'required', 'string', addressed ? 'min:1' : 'min:20', 'max:300', 'regex:/^\\S+$/'],
            model: [custom ? 'required' : 'nullable', 'string', 'max:80', 'regex:/^[A-Za-z0-9._:\\/\\[\\]-]+$/'],
            url: addressed ? ['required', 'string', 'max:255'] : ['prohibited'],
        },
        {
            'key.regex': 'Paste the key on its own, with no spaces.',
            'model.regex': 'That isn’t a model name.',
            'model.required': 'Name the model to use, like deepseek-chat.',
            'url.required': ollama ? 'Add the address Ollama listens on, like https://ollama.example.com.' : 'Add the API address, like https://openrouter.ai/api/v1.',
        },
    );

    const key = String(data.key ?? '').trim();
    let url: string | null = null;
    if (addressed) {
        url = ollama ? AiProviders.ollamaBase(String(data.url)) : CompatibleEndpoint.normalise(String(data.url));
        if (url === null) {
            throw ValidationException.withMessages({ url: 'That isn’t a web address. It starts with https://.' });
        }
    }
    const moved = addressed && existing !== null && url !== existing.base_url;
    // A saved key is never sent to a new address: moving needs the key again.
    if (moved && key === '' && String(existing?.key ?? '') !== '') {
        throw ValidationException.withMessages({ key: 'Paste the key again to use it at a new address.' });
    }
    const checks = key !== '' || moved || existing === null;
    let found: Awaited<ReturnType<AiProviders['account']>> | null = null;
    if (checks) {
        try {
            found = await ai.account(provider, key !== '' ? key : String(existing?.key ?? ''), url);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw ValidationException.withMessages({ [addressed && codeOf(e) !== 401 ? 'url' : 'key']: e.message });
        }
    }

    let model: string | null = elvis(String(data.model ?? '').trim(), null);
    if (ollama && model === null) {
        model = existing?.model ?? found?.models[0]?.id ?? null;
    }
    const fresh = key !== '' || existing === null;
    const user = req.user<User>() as User;
    await WorkspaceAiKey.query().updateOrCreate(
        { workspace_id: workspace.id, provider },
        {
            ...(fresh
                ? {
                      key,
                      // A short key, like a local Ollama's, would be shown almost whole: keep no hint.
                      hint: Buffer.byteLength(key) >= 8 ? '…' + key.slice(-4) : '',
                      user_id: user.id,
                  }
                : {}),
            ...(url !== null ? { base_url: url } : {}),
            ...(checks ? { verified_at: now() } : {}),
            model,
        },
    );
    if ((AiAccounts.PROVIDERS as readonly string[]).includes(provider)) {
        await AiAccounts.linked(workspace, provider, found?.meta ?? {}, user);
    }
    await Activity.record(workspace, existing !== null ? 'ai.update' : 'ai.connect', PROVIDERS[provider].label, null, user);

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const provider = String(req.routeParameter('provider'));
    await Gate.authorize('manageSettings', workspace);
    await req.merge({ provider }).validate({ provider: [Rule.in(Object.keys(PROVIDERS))] });
    await AiFeatures.forget(workspace, provider);
    const deleted = await WorkspaceAiKey.query().where('workspace_id', workspace.id).where('provider', provider).delete();
    await AiAccounts.unlinked(workspace, provider);
    if (deleted > 0) {
        await Activity.record(workspace, 'ai.disconnect', PROVIDERS[provider].label, null, req.user<User>());
        Inertia.flash('toast', { type: 'success', message: 'Removed the ' + PROVIDERS[provider].label + ' key.' });
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

/** Picks the provider and model one feature runs on, or puts it back to the first key. */
export const models: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const ai = AiProviders.make();
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({
        feature: ['required', 'string', Rule.in(Object.keys(AiFeatures.ALL))],
        choice: ['nullable', 'string', 'max:110'],
    });
    const feature = String(data.feature);
    const choice = String(data.choice ?? '').trim();
    let provider: string | null = null;
    let model: string | null = null;
    if (choice !== '') {
        const at = choice.indexOf(':');
        provider = at === -1 ? choice : choice.slice(0, at);
        model = at === -1 ? '' : choice.slice(at + 1);
        if (!AiFeatures.ALL[feature].includes(provider) || (await ai.key(workspace, provider)) === null) {
            throw ValidationException.withMessages({ choice: __('Connect that provider first.') });
        }
        if (!AiProviders.MODEL_PATTERN.test(model)) {
            throw ValidationException.withMessages({ choice: __('That isn’t a model name.') });
        }
    }

    const before = await AiFeatures.choice(workspace, feature);
    const after = provider === null ? null : { provider, model: model as string };
    if (before === null ? after === null : after !== null && before.provider === after.provider && before.model === after.model) {
        AuditContext.nothingChanged();

        return back();
    }
    await AiFeatures.choose(workspace, feature, provider, model, req.user<User>());
    await Activity.record(workspace, 'ai.models', AiFeatures.label(feature), null, req.user<User>(), {
        model: provider === null ? null : PROVIDERS[provider].label + ' · ' + model,
    });

    return back();
};

/** Sends a tiny prompt on the key and says what came back and how long it took. */
export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const provider = String(req.routeParameter('provider'));
    const ai = AiProviders.make();
    await Gate.authorize('manageSettings', workspace);
    abortUnless(PROVIDERS[provider] !== undefined, 404);
    const key = (await ai.key(workspace, provider)) ?? abort(404);
    const data = await req.validate({ model: ['nullable', 'string', 'max:80', 'regex:' + AiProviders.MODEL_PATTERN_PHP] });
    const target = { ...AiProviders.using(key, elvis(String(data.model ?? '').trim(), null)), feature: AiFeatures.TEST };
    if (target.model === '') {
        AuditContext.nothingChanged();

        return json({ error: __('Pick a model to test first.') }, 422);
    }
    const refused = await AssistantAllowance.take(workspace);
    if (refused !== null) {
        AuditContext.nothingChanged();

        return json({ error: refused }, 429);
    }
    const started = process.hrtime.bigint();
    const ms = () => Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    let answer;
    try {
        answer = await ai.complete(target, 'You check that an API key works. Answer in one short sentence.', 'Say hello to ServerOS and name the model you are.', 120);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        await Activity.record(workspace, 'ai.test', PROVIDERS[provider].label, null, req.user<User>(), { ok: false, model: target.model });

        return json({ error: e.message, ms: ms() }, 422);
    }
    const took = ms();
    await Activity.record(workspace, 'ai.test', PROVIDERS[provider].label, null, req.user<User>(), { ok: true, model: answer.model });

    return json({
        reply: [...answer.text].slice(0, 600).join(''),
        model: answer.model,
        ms: took,
        input: answer.input,
        output: answer.output,
    });
};
