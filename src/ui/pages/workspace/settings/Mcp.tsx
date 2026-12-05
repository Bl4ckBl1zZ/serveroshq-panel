/** resources/js/pages/workspace/settings/Mcp.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import AiModelChoices from '@/ui/components/integrations/AiModelChoices';
import type { AiFeatureRow, AiProviderModels } from '@/ui/components/integrations/ai';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import Tile from '@/ui/components/workspace/Tile';
import AiProviders from '@/ui/components/workspace/settings/AiProviders';
import type { AiProvider } from '@/ui/components/workspace/settings/AiProviders';
import type { AiBrand } from '@/ui/lib/aiBrands';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router } from '@/ui/lib/inertia';
import { MCP_CLIENTS } from '@/ui/lib/mcpClients';
import {
    SolarBug as Bug,
    SolarChartNoAxesColumn as ChartNoAxesColumn,
    SolarCopy as Copy,
    SolarDatabaseBackup as DatabaseBackup,
    SolarHistory as History,
    SolarKeyRound as KeyRound,
    SolarPlug as Plug,
    SolarTriangleAlert as TriangleAlert,
    SolarUserRoundCog as UserRoundCog,
} from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import mcpTerms from '@/ui/routes/mcp-terms';
import connectionRoutes from '@/ui/routes/workspace/settings/mcp/connections';
import mcpKeyRoutes from '@/ui/routes/workspace/settings/mcp/keys';
import type { McpCallsUsage, Workspace } from '@/ui/types';

type Connection = {
    id: number;
    kind: 'key' | 'oauth';
    name: string;
    known: AiBrand | null;
    prefix: string | null;
    scopes: string[];
    owner: { id: number; name: string; email: string; you: boolean };
    lastUsedAt: string | null;
    createdAt: string;
};

type Call = {
    id: number;
    tool: string;
    ok: boolean;
    error: string | null;
    arguments: Record<string, unknown> | null;
    via: string | null;
    durationMs: number;
    at: string;
};

type Props = {
    workspace: Workspace;
    ai: { providers: AiProvider[]; agentUses: string; canManage: boolean };
    aiModels?: { features: AiFeatureRow[]; options: AiProviderModels[] };
    mcpUrl: string;
    guideUrl: string;
    termsAccepted: boolean;
    twoFactor: boolean;
    consoleUnlocked: boolean;
    canChange: boolean;
    seesAll: boolean;
    scopes: Record<string, { label: string; description: string }>;
    connections: Connection[];
    calls: Call[];
    mcpCalls: McpCallsUsage;
    billingUrl: string | null;
    canManageBilling: boolean;
};

type Access = 'read' | 'write' | 'commands';

const number = (n: number) => n.toLocaleString('en-GB');

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.getAttribute('content') ?? '';
}

function scopeLabel(scope: string): string {
    return (
        (
            {
                'workspace:read': trans('Read'),
                'workspace:write': trans('Changes'),
                'workspace:commands': trans('Commands'),
            } as Record<string, string>
        )[scope] ?? scope
    );
}

function summary(args: Record<string, unknown> | null): string {
    if (!args) return '';
    return Object.entries(args)
        .filter(([, v]) => v !== null && v !== '' && typeof v !== 'object')
        .slice(0, 4)
        .map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`)
        .join(' · ');
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function Mcp({
    workspace,
    ai,
    aiModels,
    mcpUrl,
    guideUrl,
    termsAccepted,
    twoFactor,
    consoleUnlocked,
    canChange,
    seesAll,
    connections,
    calls,
    mcpCalls,
    billingUrl,
    canManageBilling,
}: Props) {
    const resetsOn = new Date(mcpCalls.resetsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const usedShare = (() => {
        const { used, limit } = mcpCalls;
        if (limit === null) return 0;

        return limit === 0 ? 1 : Math.min(1, used / limit);
    })();

    const [agreed, setAgreed] = useState(false);
    const [accepting, setAccepting] = useState(false);
    const [termsError, setTermsError] = useState<string | null>(null);

    function accept(e: FormEvent): void {
        e.preventDefault();
        if (!agreed) return;
        router.post(
            mcpTerms.accept().url,
            { accepted: true },
            {
                preserveScroll: true,
                onStart: () => setAccepting(true),
                onFinish: () => setAccepting(false),
                onError: (errors) => setTermsError(errors.accepted ?? trans('Couldn’t save that.')),
            },
        );
    }

    const risks = [
        {
            icon: UserRoundCog,
            title: trans('It acts as you'),
            body: trans('A connected app has your role here, so it can stop services, redeploy, reboot or remove machines.'),
        },
        {
            icon: Bug,
            title: trans('It may cause issues'),
            body: trans('MCP is experimental. Actions can fail halfway, an AI can misread what you asked, and you could lose data.'),
        },
        {
            icon: DatabaseBackup,
            title: trans('Start somewhere safe'),
            body: trans('Try it on machines you don’t mind breaking, keep backups, and read what the AI is about to do before you let it.'),
        },
    ];

    const [clientId, setClientId] = useState(MCP_CLIENTS[0].id);
    const client = MCP_CLIENTS.find((c) => c.id === clientId) ?? MCP_CLIENTS[0];
    const [withKey, setWithKey] = useState(false);

    const [copied, setCopied] = useState<string | null>(null);
    async function copy(text: string, what: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(what);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    const [keyName, setKeyName] = useState('');
    const [keyAccess, setKeyAccess] = useState<Access>(canChange ? 'write' : 'read');
    const [creating, setCreating] = useState(false);
    const [keyErrors, setKeyErrors] = useState<Record<string, string>>({});
    const [keyCode, setKeyCode] = useState('');
    const [codeAsked, setCodeAsked] = useState(false);
    const needsCode = keyAccess === 'commands' && (!consoleUnlocked || codeAsked);
    const [created, setCreated] = useState<{ secret: string; scopes: string[] } | null>(null);
    const [keyOpen, setKeyOpen] = useState(false);
    const [keyStep, setKeyStep] = useState<'form' | 'secret'>('form');

    function newKey(): void {
        setKeyName('');
        setKeyErrors({});
        setKeyCode('');
        setCodeAsked(false);
        setKeyStep('form');
        setKeyOpen(true);
    }

    async function createKey(e?: FormEvent): Promise<void> {
        e?.preventDefault();
        if (!keyName.trim() || creating) return;
        setCreating(true);
        setKeyErrors({});
        try {
            const url = onWorkspace(mcpKeyRoutes.store(workspace.slug)).url;
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({
                    name: keyName.trim(),
                    access: keyAccess,
                    code: needsCode ? keyCode : undefined,
                }),
            });
            const body = (await response.json().catch(() => ({}))) as {
                secret?: string;
                scopes?: string[];
                message?: string;
                errors?: Record<string, string[]>;
            };
            if (!response.ok || !body.secret) {
                const errors: Record<string, string> = Object.fromEntries(Object.entries(body.errors ?? {}).map(([k, v]) => [k, v[0]]));
                if (!body.errors) errors.name = describe(response.status, body);
                setKeyErrors(errors);
                if (errors.code) setCodeAsked(true);
                setKeyCode('');
                return;
            }
            setCreated({ secret: body.secret, scopes: body.scopes ?? [] });
            setKeyName('');
            setKeyStep('secret');
            setWithKey(true);
            router.reload({ only: ['connections', 'consoleUnlocked'] });
        } catch (cause) {
            setKeyErrors({ name: errorMessage(cause) });
        } finally {
            setCreating(false);
        }
    }

    const accessOptions = [
        { value: 'read' as const, label: trans('Read only'), description: trans('Look, never change anything.'), disabled: false },
        {
            value: 'write' as const,
            label: trans('Read and make changes'),
            description: trans('Deploy, restart, rename, organise, as your role allows.'),
            disabled: !canChange,
        },
        {
            value: 'commands' as const,
            label: trans('Changes and commands'),
            description: twoFactor ? trans('Also run shell commands inside containers.') : trans('Needs two-factor authentication on your account.'),
            disabled: !canChange || !twoFactor,
        },
    ];

    const [revoking, setRevoking] = useState<Connection | null>(null);
    const [revokeBusy, setRevokeBusy] = useState(false);

    function revoke(e: FormEvent): void {
        e.preventDefault();
        if (!revoking) return;
        const route = connectionRoutes.destroy({ workspace: workspace.slug, token: revoking.id });
        router.delete(onWorkspace(route).url, {
            preserveScroll: true,
            onStart: () => setRevokeBusy(true),
            onFinish: () => {
                setRevokeBusy(false);
                setRevoking(null);
            },
        });
    }

    const snippet = client.snippet ? client.snippet(mcpUrl, withKey || !client.oauth ? (created?.secret ?? null) : null) : null;

    const UrlIcon = copied === 'url' ? Check : Copy;
    const SnippetIcon = copied === 'snippet' ? Check : Copy;
    const KeyIcon = copied === 'key' ? Check : Copy;

    const experimental = <span className="rounded-full bg-(--ds-amber)/12 px-2 py-px text-[11px]/4 font-medium text-(--ds-amber)">{trans('Experimental')}</span>;

    return (
        <>
            <Head title={trans('AI and MCP')} />

            <div className="flex flex-col">
                <AiProviders {...ai} />
                <Tile
                    title={trans('Model for each feature')}
                    description={trans('Pick which of your keys and models each feature runs on. Automatic uses the first key connected, or ServerOS’s own model.')}
                    icon="sliders"
                    padded={false}
                >
                    {aiModels ? (
                        <AiModelChoices features={aiModels.features} options={aiModels.options} workspaceSlug={workspace.slug} canManage={ai.canManage} />
                    ) : (
                        <div className="px-5 py-4 text-[13px]/5 text-(--ds-text-muted)" role="status">
                            {trans('Loading the models of your keys…')}
                        </div>
                    )}
                </Tile>

                {!termsAccepted ? (
                    <Tile
                        title={trans('Before you connect an AI app')}
                        description={trans('AI apps can work in :name for you: check what’s running, deploy, fix and organise. Read this first.', { name: String(workspace.name) })}
                        icon={Plug}
                        padded={false}
                        actions={experimental}
                        footer={
                            <form className="flex w-full flex-wrap items-center gap-3" onSubmit={accept}>
                                <label className="mr-auto flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-(--ds-text-secondary) select-none">
                                    <TickBox value={agreed} onValueChange={setAgreed} className="mt-0.5" />
                                    <span>{` ${trans('I understand MCP is experimental, may cause data loss, and I accept the ServerOS MCP terms.')} `}</span>
                                </label>
                                <SubmitButton label={trans('Accept and continue')} busyLabel={trans('Saving…')} processing={accepting} disabled={!agreed} />
                                <InputError className="w-full" message={termsError ?? undefined} />
                            </form>
                        }
                    >
                        <ul aria-label={trans('Before you connect anything')}>
                            {risks.map((risk, index) => {
                                const Icon = risk.icon;
                                return (
                                    <li key={risk.title} className={cn('flex gap-3.5 px-5 py-4', index > 0 && 'border-t border-(--ds-divider)')}>
                                        <Icon className="mt-0.5 size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                                        <div className="flex min-w-0 flex-col gap-0.5">
                                            <p className="text-[13px]/5 font-medium">{risk.title}</p>
                                            <p className="text-[13px]/5 text-(--ds-text-muted)">{risk.body}</p>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </Tile>
                ) : (
                    <>
                        <Tile
                            id="connect"
                            title={trans('Connect an AI app')}
                            description={trans('Let Claude, ChatGPT, Cursor and other AI apps work in :name for you: check what’s running, deploy, fix and organise.', {
                                name: String(workspace.name),
                            })}
                            icon={Plug}
                            padded={false}
                            actions={experimental}
                        >
                            <div className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center md:justify-between">
                                <div className="flex flex-col gap-0.5">
                                    <p className="text-[13px]/5 font-medium">{trans('Server URL')}</p>
                                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                                        {' ' + trans('The address you give the app. It only reaches :name. New to this? Read the', { name: workspace.name })}{' '}
                                        <a href={guideUrl} target="_blank" rel="noopener" className="font-medium text-(--ds-text) underline underline-offset-2">
                                            {trans('step-by-step guide')}
                                        </a>
                                        .
                                    </p>
                                </div>
                                <div className="flex w-full gap-2 md:w-auto">
                                    <input
                                        className={cn('h-8 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-field) px-2.5 font-ui-mono text-[12px]/5 text-(--ds-text) md:w-80', focusRing)}
                                        value={mcpUrl}
                                        readOnly
                                        aria-label={trans('Server URL')}
                                        onFocus={(e) => e.target.select()}
                                    />
                                    <AppButton size="sm" onClick={() => void copy(mcpUrl, 'url')}>
                                        <UrlIcon className="size-3.5" strokeWidth={1.75} />
                                        {copied === 'url' ? trans('Copied') : trans('Copy')}
                                    </AppButton>
                                </div>
                            </div>

                            <div className="flex flex-col gap-4 border-t border-(--ds-divider) px-5 py-4">
                                <div className="flex flex-wrap items-center gap-2">
                                    <div className="max-w-full overflow-x-auto">
                                        <div className="ds-segments" role="group" aria-label={trans('AI app')}>
                                            {MCP_CLIENTS.map((option) => (
                                                <button
                                                    key={option.id}
                                                    type="button"
                                                    className={cn('cursor-pointer gap-1.5', focusRing)}
                                                    aria-pressed={clientId === option.id}
                                                    onClick={() => setClientId(option.id)}
                                                >
                                                    <AiBrandIcon brand={option.brand} className="size-3.5" />
                                                    {option.name}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    {client.snippet && client.oauth ? (
                                        <button
                                            type="button"
                                            className={cn('ml-auto cursor-pointer rounded text-[12.5px]/5 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                                            onClick={() => setWithKey(!withKey)}
                                        >
                                            {withKey ? trans('Sign in with OAuth instead') : trans('Use an API key instead')}
                                        </button>
                                    ) : null}
                                </div>

                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {client.oauth && !withKey
                                        ? trans('Signs in with OAuth: you approve it in ServerOS, no key to copy.')
                                        : trans('Uses an API key: make one with New API key, under Keys and connected apps.')}
                                </p>

                                <ol className="flex flex-col gap-2.5">
                                    {client.steps.map((step, index) => (
                                        <li key={step} className="flex gap-3 text-[13px]/5">
                                            <span className="sidebar-pill--active flex size-5 shrink-0 items-center justify-center rounded-full font-ui-mono text-[11px]/none text-(--ds-text)">
                                                {index + 1}
                                            </span>
                                            <span className="text-(--ds-text-secondary)">{step}</span>
                                        </li>
                                    ))}
                                </ol>

                                {snippet ? (
                                    <div className="flex flex-col gap-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[12px]/4 text-(--ds-text-faint)">{client.snippetLabel}</span>
                                            <button
                                                type="button"
                                                className={cn('flex cursor-pointer items-center gap-1 rounded text-[12px]/4 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                                                onClick={() => void copy(snippet, 'snippet')}
                                            >
                                                <SnippetIcon className="size-3" strokeWidth={1.75} />
                                                {copied === 'snippet' ? trans('Copied') : trans('Copy')}
                                            </button>
                                        </div>
                                        <pre className="overflow-x-auto rounded-lg border border-(--ds-border) bg-(--ds-code) px-3 py-2.5 font-ui-mono text-xs/5 text-(--ds-text-secondary)">{snippet}</pre>
                                        {(withKey || !client.oauth) && !created ? (
                                            <p className="text-[12px]/4 text-(--ds-text-faint)">{` ${trans('Make an API key and it’s filled in here.')} `}</p>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>

                            <p className="flex gap-2 border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">
                                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-(--ds-amber)" strokeWidth={1.75} />
                                {trans('AI apps make mistakes, and they act on your real machines. Keep backups, and read what they’re about to do before you let them.') + ' '}
                            </p>
                        </Tile>

                        <Tile
                            id="tool-calls"
                            title={trans('AI tool calls')}
                            description={
                                mcpCalls.unlimited
                                    ? trans('Each tool an AI app runs here is one call. This workspace has no limit.')
                                    : trans('Each tool an AI app runs here is one call. Resets on :resetsOn.', { resetsOn: String(resetsOn) })
                            }
                            icon={ChartNoAxesColumn}
                            actions={
                                canManageBilling && !mcpCalls.unlimited && billingUrl ? (
                                    <Link href={billingUrl} className={appButtonClasses('secondary', 'sm')}>
                                        {usedShare >= 0.8 ? trans('Add calls or upgrade') : trans('Add calls')}
                                    </Link>
                                ) : undefined
                            }
                        >
                            <div className="flex flex-col gap-3">
                                <p className="text-[13px]/5 text-(--ds-text-secondary)">
                                    <span className="text-[20px]/none font-semibold text-(--ds-text) tabular-nums">{number(mcpCalls.used)}</span>
                                    {mcpCalls.limit !== null ? ` ${trans('/ :value AI tool calls used', { value: number(mcpCalls.limit) })} ` : ' ' + trans('AI tool calls this month')}
                                </p>
                                {mcpCalls.limit !== null ? (
                                    <div
                                        className="h-1.5 overflow-hidden rounded-full bg-(--ds-hover)"
                                        role="progressbar"
                                        aria-valuenow={mcpCalls.used}
                                        aria-valuemin={0}
                                        aria-valuemax={mcpCalls.limit}
                                        aria-label={trans('AI tool calls used this month')}
                                    >
                                        <div
                                            className={cn('h-full rounded-full', usedShare >= 1 ? 'bg-(--ds-red)' : usedShare >= 0.8 ? 'bg-(--ds-amber)' : 'bg-(--ds-green)')}
                                            style={{ width: `${usedShare * 100}%` }}
                                        />
                                    </div>
                                ) : null}
                                {mcpCalls.limit !== null && usedShare >= 1 ? (
                                    <p className="text-[13px]/5 text-(--ds-red)">
                                        {trans("All used. AI apps can't run tools here until :resetsOn:value", {
                                            resetsOn,
                                            value: canManageBilling ? trans(', unless you add calls or upgrade.') : trans('. Ask the workspace owner to add more.'),
                                        })}
                                    </p>
                                ) : null}
                            </div>
                        </Tile>

                        <Tile
                            id="keys"
                            title={trans('Keys and connected apps')}
                            description={
                                seesAll
                                    ? trans('Everything that can reach :name over MCP. Revoking stops it at once.', { name: String(workspace.name) })
                                    : trans('Your keys and the apps you connected. Revoking stops them at once.')
                            }
                            icon={KeyRound}
                            padded={false}
                            actions={
                                <AppButton size="sm" onClick={newKey}>
                                    <KeyRound className="size-3.5" strokeWidth={1.75} />
                                    {trans('New API key') + ' '}
                                </AppButton>
                            }
                        >
                            {connections.length ? (
                                <ul className="text-[13px]/5">
                                    {connections.map((connection, index) => (
                                        <li key={connection.id} className={cn('flex items-center gap-3 px-5 py-3', index > 0 && 'border-t border-(--ds-divider)')}>
                                            <span className="ds-icon-chip size-8! rounded-[8px]!" aria-hidden="true">
                                                {connection.known ? (
                                                    <AiBrandIcon brand={connection.known} className="size-4" />
                                                ) : connection.kind === 'key' ? (
                                                    <KeyRound className="size-4 text-(--ds-text-muted)" strokeWidth={1.75} />
                                                ) : (
                                                    <AiBrandIcon brand="mcp" className="size-4" />
                                                )}
                                            </span>
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate font-medium">{connection.name}</span>
                                                    {connection.scopes.map((scope) => (
                                                        <span key={scope} className="rounded-full bg-(--ds-hover) px-1.5 py-px text-[11px]/4 text-(--ds-text-secondary)">
                                                            {scopeLabel(scope)}
                                                        </span>
                                                    ))}
                                                </span>
                                                <span className="truncate text-[12.5px]/5 text-(--ds-text-muted)" suppressHydrationWarning>
                                                    {connection.kind === 'key' ? trans('API key :prefix…', { prefix: connection.prefix }) : trans('Signed in with OAuth')}
                                                    {!connection.owner.you ? ` · ${connection.owner.name}` : null} ·{' '}
                                                    {connection.lastUsedAt ? trans('used :time', { time: timeAgo(connection.lastUsedAt) }) : trans('never used')}
                                                </span>
                                            </span>
                                            <AppButton size="sm" onClick={() => setRevoking(connection)}>
                                                {connection.kind === 'key' ? trans('Revoke') : trans('Disconnect')}
                                            </AppButton>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="px-5 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{` ${trans('Nothing is connected yet.')} `}</p>
                            )}
                        </Tile>

                        <Tile
                            title={trans('Recent activity')}
                            description={trans('Every tool an AI app called here, newest first. Changes also show in the workspace’s activity.')}
                            icon={History}
                            padded={false}
                        >
                            {calls.length ? (
                                <ul className="text-[13px]/5">
                                    {calls.map((call, index) => (
                                        <li key={call.id} className={cn('flex items-start gap-3 px-5 py-2.5', index > 0 && 'border-t border-(--ds-divider)')}>
                                            <span className={cn('mt-1.75 size-1.5 shrink-0 rounded-full', call.ok ? 'bg-(--ds-green)' : 'bg-(--ds-red)')} aria-label={call.ok ? trans('Worked') : trans('Failed')} />
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="flex min-w-0 items-baseline gap-x-2">
                                                    <span className="shrink-0 font-ui-mono text-[12.5px]">{call.tool}</span>
                                                    <span className="truncate text-[12.5px] text-(--ds-text-muted)">{summary(call.arguments)}</span>
                                                </span>
                                                {call.error ? <span className="text-[12.5px]/5 text-(--ds-red)">{call.error}</span> : null}
                                            </span>
                                            <span className="shrink-0 text-right text-[12px]/5 text-(--ds-text-faint)" suppressHydrationWarning>
                                                {call.via ? `${call.via} · ` : ''}
                                                {timeAgo(call.at)}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="px-5 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{` ${trans('No AI app has done anything here yet.')} `}</p>
                            )}
                        </Tile>
                    </>
                )}
            </div>

            <Dialog open={keyOpen} onOpenChange={setKeyOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    {keyStep === 'form' ? (
                        <form className="flex min-w-0 flex-col" onSubmit={(e) => void createKey(e)}>
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{` ${trans('New API key')} `}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {` ${trans('For apps that can’t sign in with OAuth. It acts as you, with your role in :name, and only works here.', { name: workspace.name })} `}
                                </DialogDescription>
                            </div>

                            <div className="flex flex-col gap-4 p-5">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="mcp-key-name" className={labelClass}>
                                        {` ${trans('Name')} `}
                                    </label>
                                    <Input
                                        id="mcp-key-name"
                                        value={keyName}
                                        onChange={(e) => setKeyName(e.target.value)}
                                        maxLength={80}
                                        placeholder={trans('Cursor on my laptop')}
                                        autoComplete="off"
                                        required
                                    />
                                    <InputError message={keyErrors.name} />
                                </div>

                                <div className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('What it may do')}</span>
                                    <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={trans('What the key may do')}>
                                        {accessOptions.map((option) => (
                                            <button
                                                key={option.value}
                                                type="button"
                                                role="radio"
                                                aria-checked={keyAccess === option.value}
                                                disabled={option.disabled}
                                                className={cn(
                                                    'ds-choice flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50',
                                                    focusRing,
                                                )}
                                                onClick={() => setKeyAccess(option.value)}
                                            >
                                                <span className="text-[13px]/5 font-medium">{option.label}</span>
                                                <span className="text-[12px]/4 text-(--ds-text-muted)">{option.description}</span>
                                            </button>
                                        ))}
                                    </div>
                                    <InputError message={keyErrors.access} />
                                </div>

                                {needsCode ? (
                                    <div className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Code')}</span>
                                        <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Enter the 6-digit code from your authenticator app')}</span>
                                        <InputOTP value={keyCode} onChange={setKeyCode} maxLength={6} disabled={creating}>
                                            <InputOTPGroup>
                                                {[0, 1, 2, 3, 4, 5].map((index) => (
                                                    <InputOTPSlot key={index} index={index} />
                                                ))}
                                            </InputOTPGroup>
                                        </InputOTP>
                                        <InputError message={keyErrors.code} />
                                    </div>
                                ) : null}
                            </div>

                            <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                <AppButton size="sm" variant="quiet" onClick={() => setKeyOpen(false)}>
                                    {` ${trans('Cancel')} `}
                                </AppButton>
                                <SubmitButton
                                    label={trans('Make key')}
                                    busyLabel={trans('Making…')}
                                    processing={creating}
                                    disabled={keyName.trim() === '' || (needsCode && keyCode.length !== 6)}
                                />
                            </div>
                        </form>
                    ) : created ? (
                        <div className="flex min-w-0 flex-col">
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{` ${trans('Copy your key now')} `}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {` ${trans('You won’t see it again. It’s also filled into the setup steps, ready to paste.')} `}
                                </DialogDescription>
                            </div>
                            <div className="flex gap-2 p-5">
                                <input
                                    className={cn('h-9 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-field) px-3 font-ui-mono text-[12px]/5', focusRing)}
                                    value={created.secret}
                                    readOnly
                                    aria-label={trans('New API key')}
                                    onFocus={(e) => e.target.select()}
                                />
                                <AppButton onClick={() => void copy(created.secret, 'key')}>
                                    <KeyIcon className="size-3.5" strokeWidth={1.75} />
                                    {copied === 'key' ? trans('Copied') : trans('Copy')}
                                </AppButton>
                            </div>
                            <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                <AppButton size="sm" variant="primary" onClick={() => setKeyOpen(false)}>
                                    {` ${trans('Done')} `}
                                </AppButton>
                            </div>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>

            <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">
                            {revoking?.kind === 'key' ? trans('Revoke') : trans('Disconnect')} {revoking?.name}?
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{` ${trans('It stops working at once. Anything using it has to be set up again.')} `}</DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setRevoking(null)}>
                            {trans('Cancel')}
                        </AppButton>
                        <form onSubmit={revoke}>
                            <DangerButton label={revoking?.kind === 'key' ? trans('Revoke') : trans('Disconnect')} busyLabel={trans('Revoking…')} processing={revokeBusy} />
                        </form>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
