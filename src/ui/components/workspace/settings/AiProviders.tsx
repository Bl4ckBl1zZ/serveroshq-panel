/** resources/js/components/workspace/settings/AiProviders.vue */
import { ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import Tile from '@/ui/components/workspace/Tile';
import { useSelfHosted } from '@/ui/composables/useSelfHosted';
import type { AiBrand } from '@/ui/lib/aiBrands';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Link, router, useForm, usePage } from '@/ui/lib/inertia';
import { SolarPlug as Plug, SolarSparkles as Sparkles } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import aiRoutes from '@/ui/routes/workspace/settings/ai';

export type AiProvider = {
    provider: 'anthropic' | 'openai' | 'custom' | 'openrouter' | 'ollama';
    label: string;
    defaultModel: string;
    connected: boolean;
    hint: string | null;
    model: string | null;
    baseUrl: string | null;
    by: string | null;
    connectedAt: string | null;
    accountId?: number | null;
    fallbacks?: string[];
};

const ORDER: AiProvider['provider'][] = ['anthropic', 'openai', 'openrouter', 'ollama', 'custom'];

const logos: Partial<Record<AiProvider['provider'], string>> = {
    openrouter: 'openrouter',
    ollama: 'ollama',
};

const brands: Partial<Record<AiProvider['provider'], AiBrand>> = {
    anthropic: 'claude',
    openai: 'openai',
};

// English source strings; translated where they're shown, like the Vue $t() calls.
const about: Record<
    AiProvider['provider'],
    {
        name: string;
        uses: string;
        keysUrl: string | null;
        placeholder: string;
        model: string;
    }
> = {
    anthropic: {
        name: 'Anthropic',
        uses: 'Server fixes and Claude Code',
        keysUrl: 'https://console.anthropic.com/settings/keys',
        placeholder: 'sk-ant-api03-…',
        model: 'Model for server fixes',
    },
    openai: {
        name: 'OpenAI',
        uses: 'Server fixes and Codex',
        keysUrl: 'https://platform.openai.com/api-keys',
        placeholder: 'sk-proj-…',
        model: 'Model for server fixes',
    },
    custom: {
        name: 'OpenAI-compatible',
        uses: 'Server fixes and Ask AI',
        keysUrl: null,
        placeholder: 'sk-or-v1-…',
        model: 'Model',
    },
    openrouter: {
        name: 'OpenRouter',
        uses: 'Ask AI, server fixes and OpenCode',
        keysUrl: 'https://openrouter.ai/settings/keys',
        placeholder: 'sk-or-v1-…',
        model: 'Default model',
    },
    ollama: {
        name: 'Ollama',
        uses: 'Ask AI, server fixes and OpenCode on your models',
        keysUrl: null,
        placeholder: 'Optional',
        model: 'Default model',
    },
};

const addressed = (p: AiProvider | null): boolean => p?.provider === 'custom' || p?.provider === 'ollama';

function host(url: string | null): string {
    try {
        return url ? new URL(url).host : '';
    } catch {
        return url ?? '';
    }
}

function added(p: AiProvider): string {
    return p.connectedAt
        ? new Date(p.connectedAt).toLocaleDateString(undefined, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
          })
        : '';
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const field =
    'h-10 w-full rounded-lg border border-(--ds-border) bg-transparent px-3 font-ui-mono text-[13px]/5 placeholder:text-(--ds-text-faint) focus:border-(--ds-border-hover) focus:outline-none';

type Props = {
    providers: AiProvider[];
    agentUses: string;
    canManage: boolean;
};

export default function AiProviders({ providers, agentUses, canManage }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    const listed = [...providers].sort((a, b) => ORDER.indexOf(a.provider) - ORDER.indexOf(b.provider));

    const [openFor, setOpenFor] = useState<AiProvider['provider'] | null>(null);
    const current = providers.find((p) => p.provider === openFor) ?? null;

    const selfHosted = useSelfHosted();
    const form = useForm({ key: '', model: '', url: '' });
    const [confirmingRemove, setConfirmingRemove] = useState(false);

    function show(p: AiProvider): void {
        // form.reset() then the provider's model and address.
        form.setData({ key: '', model: p.model ?? '', url: p.baseUrl ?? '' });
        form.clearErrors();
        setConfirmingRemove(false);
        setOpenFor(p.provider);
    }

    function save(): void {
        const p = current;
        if (!p) return;
        form.transform((data) => (addressed(p) ? data : { key: data.key, model: data.model }) as typeof data);
        form.put(
            onWorkspace(
                aiRoutes.update({
                    workspace: page.props.workspace.slug,
                    provider: p.provider,
                }),
            ).url,
            {
                preserveScroll: true,
                onSuccess: () => setOpenFor(null),
            },
        );
    }

    function removeKey(): void {
        const p = current;
        if (!p) return;
        if (!confirmingRemove) {
            setConfirmingRemove(true);

            return;
        }
        router.delete(
            onWorkspace(
                aiRoutes.destroy({
                    workspace: page.props.workspace.slug,
                    provider: p.provider,
                }),
            ).url,
            {
                preserveScroll: true,
                onSuccess: () => setOpenFor(null),
            },
        );
    }

    return (
        <>
            <Tile
                title={trans('Your AI providers')}
                description={trans('Run the agents on your own account. Your logs and code go to your provider, and the usage is yours.')}
                icon={Sparkles}
                padded={false}
                footer={
                    <p className="text-[12.5px]/5 text-(--ds-text-muted)">
                        {trans('Server fixes run on')} <span className="font-medium text-(--ds-text)">{agentUses}</span>
                    </p>
                }
            >
                <ul>
                    {listed.map((p, i) => {
                        const brand = brands[p.provider];
                        const logo = logos[p.provider];
                        return (
                            <li key={p.provider} className={cn(i > 0 && 'border-t border-(--ds-divider)')}>
                                <button
                                    type="button"
                                    className={cn(
                                        'flex w-full items-center gap-3.5 px-5 py-3.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-(--ds-row-hover)',
                                        focusRing,
                                    )}
                                    disabled={!canManage}
                                    onClick={() => show(p)}
                                >
                                    <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-(--ds-border) bg-(--ds-hover)">
                                        {brand ? (
                                            <AiBrandIcon brand={brand} className="size-[18px]" />
                                        ) : logo ? (
                                            <BrandLogo name={logo} size={18} />
                                        ) : (
                                            <Plug className="size-[18px] text-(--ds-text-muted)" strokeWidth={1.75} />
                                        )}
                                    </span>
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="text-[13.5px]/5 font-medium">{trans(about[p.provider].name)}</span>
                                        <span className="truncate text-[12.5px]/5 text-(--ds-text-muted)">
                                            {p.connected ? (
                                                <>
                                                    {p.hint ? (
                                                        <>
                                                            <code className="font-ui-mono text-[12px]">{p.hint}</code> ·{' '}
                                                        </>
                                                    ) : null}
                                                    {p.model ?? p.defaultModel}
                                                    {p.baseUrl ? <> · {host(p.baseUrl)}</> : null}
                                                </>
                                            ) : (
                                                trans(about[p.provider].uses)
                                            )}
                                        </span>
                                    </span>
                                    {p.connected ? (
                                        <span className="flex items-center gap-1.5 text-[12.5px]/5 text-(--ds-green)">
                                            <span className="size-1.5 rounded-full bg-(--ds-green)" aria-hidden="true" />
                                            {trans('Connected')}
                                        </span>
                                    ) : canManage ? (
                                        <span className={appButtonClasses('secondary', 'sm')} aria-hidden="true">
                                            {trans('Connect')}
                                        </span>
                                    ) : null}
                                    {p.connected && canManage ? (
                                        <span className={appButtonClasses('secondary', 'sm')} aria-hidden="true">
                                            {trans('Manage')}
                                        </span>
                                    ) : null}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </Tile>

            <Dialog
                open={openFor !== null}
                onOpenChange={(v) => {
                    if (!v) setOpenFor(null);
                }}
            >
                {current ? (
                    <DialogContent className="ds-modal top-[16%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-(--ds-text) sm:max-w-md">
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                save();
                            }}
                        >
                            <div className="flex flex-col items-center gap-3 px-6 pt-7 pb-5 text-center">
                                <span className="grid size-12 place-items-center rounded-[14px] border border-(--ds-border) bg-(--ds-hover)">
                                    {brands[current.provider] ? (
                                        <AiBrandIcon brand={brands[current.provider]!} className="size-6" />
                                    ) : logos[current.provider] ? (
                                        <BrandLogo name={logos[current.provider]} size={24} />
                                    ) : (
                                        <Plug className="size-6 text-(--ds-text-muted)" strokeWidth={1.75} />
                                    )}
                                </span>
                                <div className="flex flex-col gap-1">
                                    <DialogTitle className="text-[15px]/6 font-semibold">
                                        {current.connected
                                            ? trans(about[current.provider].name)
                                            : trans('Connect :name', {
                                                  name: trans(about[current.provider].name),
                                              })}
                                    </DialogTitle>
                                    <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                        {current.connected
                                            ? trans(current.hint ? 'Key :hint, added :when:by.' : 'Key added :when:by.', {
                                                  hint: String(current.hint),
                                                  when: added(current),
                                                  by: current.by
                                                      ? ' ' +
                                                        trans('by :name', {
                                                            name: current.by,
                                                        })
                                                      : '',
                                              })
                                            : trans(':uses run on your :name account.', {
                                                  uses: about[current.provider].uses,
                                                  name: about[current.provider].name,
                                              })}
                                    </DialogDescription>
                                </div>
                            </div>

                            <div className="flex flex-col gap-4 px-6 pb-6">
                                {addressed(current) ? (
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-[12px]/5 font-medium text-(--ds-text-muted)">
                                            {current.provider === 'ollama' ? trans('Address') : trans('API address')}
                                        </span>
                                        <input
                                            value={form.data.url}
                                            onChange={(e) => form.setData('url', e.target.value)}
                                            type="url"
                                            inputMode="url"
                                            autoComplete="off"
                                            spellCheck="false"
                                            className={field}
                                            placeholder={current.provider === 'ollama' ? 'https://ollama.example.com' : 'https://openrouter.ai/api/v1'}
                                            required
                                            autoFocus={!current.connected}
                                        />
                                        {form.errors.url ? (
                                            <span className="text-[12px]/4 text-(--ds-red)">{form.errors.url}</span>
                                        ) : (
                                            <span className="text-[12px]/4 text-(--ds-text-faint)">
                                                {current.provider === 'ollama'
                                                    ? trans('Where Ollama listens. ServerOS lists its models from /api/tags to check it.')
                                                    : trans('Any API that works like OpenAI’s: DeepSeek, Groq, a vLLM server and more.')}
                                                {/* No space before it: the Vue template's leading whitespace is dropped. */}
                                                {selfHosted ? trans('For one on your own network, like Ollama, set MONITORS_ALLOW_PRIVATE=true.') : null}
                                            </span>
                                        )}
                                    </label>
                                ) : null}
                                <label className="flex flex-col gap-1.5">
                                    <span className="flex items-center justify-between text-[12px]/5 font-medium text-(--ds-text-muted)">
                                        {current.provider === 'ollama'
                                            ? trans('Token, if a proxy asks for one')
                                            : current.connected
                                              ? trans('Replace the key')
                                              : trans('API key')}
                                        {about[current.provider].keysUrl ? (
                                            <a
                                                href={about[current.provider].keysUrl ?? undefined}
                                                target="_blank"
                                                rel="noopener"
                                                className="inline-flex items-center gap-0.5 font-normal text-(--ds-text-faint) hover:text-(--ds-text)"
                                            >
                                                {trans('Get a key')}
                                                <ArrowUpRight className="size-3" />
                                            </a>
                                        ) : null}
                                    </span>
                                    <input
                                        value={form.data.key}
                                        onChange={(e) => form.setData('key', e.target.value)}
                                        type="password"
                                        autoComplete="off"
                                        spellCheck="false"
                                        className={field}
                                        placeholder={current.connected ? trans('Leave empty to keep it') : about[current.provider].placeholder}
                                        required={!current.connected && current.provider !== 'ollama'}
                                        autoFocus={!current.connected && !addressed(current)}
                                    />
                                    {form.errors.key ? <span className="text-[12px]/4 text-(--ds-red)">{form.errors.key}</span> : null}
                                </label>
                                <label className="flex flex-col gap-1.5">
                                    <span className="text-[12px]/5 font-medium text-(--ds-text-muted)">{trans(about[current.provider].model)}</span>
                                    <input
                                        value={form.data.model}
                                        onChange={(e) => form.setData('model', e.target.value)}
                                        type="text"
                                        spellCheck="false"
                                        className={field}
                                        placeholder={current.defaultModel || (current.provider === 'ollama' ? trans('The first model it lists') : 'deepseek/deepseek-chat')}
                                        required={current.provider === 'custom'}
                                    />
                                    {form.errors.model ? <span className="text-[12px]/4 text-(--ds-red)">{form.errors.model}</span> : null}
                                </label>
                                {confirmingRemove && current.fallbacks?.length ? (
                                    <ul
                                        className="flex flex-col gap-1 rounded-[8px] border-[0.5px] border-[rgba(240,148,60,0.25)] bg-[rgba(240,148,60,0.07)] px-3 py-2.5 text-[12.5px]/[18px] text-(--ds-text)"
                                        role="alert"
                                    >
                                        {current.fallbacks.map((line) => (
                                            <li key={line}>{line}</li>
                                        ))}
                                    </ul>
                                ) : null}
                                {current.accountId ? (
                                    <Link
                                        href={workspacePath(`/integrations/${current.accountId}`)}
                                        className="inline-flex items-center gap-0.5 self-start text-[12.5px]/5 text-(--ds-text-muted) hover:text-(--ds-text)"
                                    >
                                        {trans('Its models, token use and a test prompt')}
                                        <ArrowUpRight className="size-3" />
                                    </Link>
                                ) : null}
                                <p className="text-[12px]/4 text-(--ds-text-faint)">
                                    {trans('Checked with :name before it’s saved, then kept encrypted. It’s never shown again.', {
                                        name: addressed(current) ? host(form.data.url) || trans('the provider') : about[current.provider].name,
                                    })}
                                </p>
                            </div>

                            <div className="flex items-center gap-2 border-t border-(--ds-border) px-6 py-3.5">
                                {current.connected ? (
                                    <button type="button" className={appButtonClasses('danger', 'md', focusRing)} onClick={removeKey}>
                                        {confirmingRemove ? trans('Remove key, sure?') : trans('Remove key')}
                                    </button>
                                ) : null}
                                <button type="button" className={appButtonClasses('quiet', 'md', focusRing, 'ml-auto')} onClick={() => setOpenFor(null)}>
                                    {trans('Cancel')}
                                </button>
                                <button type="submit" className={appButtonClasses('primary', 'md', focusRing)} disabled={form.processing}>
                                    {form.processing ? trans('Checking…') : current.connected ? trans('Save') : trans('Connect')}
                                </button>
                            </div>
                        </form>
                    </DialogContent>
                ) : null}
            </Dialog>
        </>
    );
}
