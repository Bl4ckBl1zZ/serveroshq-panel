/** resources/js/pages/workspace/settings/Api.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { SolarCode as Code, SolarCopy as Copy, SolarHistory as History, SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import keyRoutes from '@/ui/routes/workspace/settings/api/keys';
import type { Workspace } from '@/ui/types';

type Key = {
    id: number;
    name: string;
    prefix: string;
    scopes: string[];
    owner: { id: number; name: string; you: boolean };
    lastUsedAt: string | null;
    createdAt: string;
};

type ApiRequest = {
    id: number;
    tool: string;
    status: number | null;
    error: string | null;
    key: string | null;
    durationMs: number;
    at: string;
};

type Props = {
    workspace: Workspace;
    baseUrl: string;
    openapiUrl: string;
    guideUrl: string;
    referenceUrl: string;
    rateLimit: number | null;
    twoFactor: boolean;
    consoleUnlocked: boolean;
    canChange: boolean;
    seesAll: boolean;
    keys: Key[];
    requests: ApiRequest[];
};

type Access = 'read' | 'write' | 'commands';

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

function tone(status: number | null): string {
    if (status === null) return 'bg-(--ds-hover) text-(--ds-text-muted)';
    if (status < 300) return 'bg-(--ds-green-bg) text-(--ds-green)';
    if (status < 500) return 'bg-(--ds-amber-bg) text-(--ds-amber)';

    return 'bg-(--ds-red-bg) text-(--ds-red)';
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium';

export default function Api({ workspace, baseUrl, openapiUrl, guideUrl, referenceUrl, rateLimit, twoFactor, consoleUnlocked, canChange, seesAll, keys, requests }: Props) {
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
    const [created, setCreated] = useState<string | null>(null);
    const [keyOpen, setKeyOpen] = useState(false);

    function newKey(): void {
        setKeyName('');
        setKeyErrors({});
        setKeyCode('');
        setCodeAsked(false);
        setCreated(null);
        setKeyOpen(true);
    }

    async function createKey(e?: FormEvent): Promise<void> {
        e?.preventDefault();
        if (!keyName.trim() || creating) return;
        setCreating(true);
        setKeyErrors({});
        try {
            const url = onWorkspace(keyRoutes.store(workspace.slug)).url;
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
            setCreated(body.secret);
            router.reload({ only: ['keys', 'consoleUnlocked'] });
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

    const [revoking, setRevoking] = useState<Key | null>(null);
    const [revokeBusy, setRevokeBusy] = useState(false);

    function revoke(e: FormEvent): void {
        e.preventDefault();
        if (!revoking) return;
        const route = keyRoutes.destroy({ workspace: workspace.slug, key: revoking.id });
        router.delete(onWorkspace(route).url, {
            preserveScroll: true,
            onStart: () => setRevokeBusy(true),
            onFinish: () => {
                setRevokeBusy(false);
                setRevoking(null);
            },
        });
    }

    const example = `curl ${baseUrl}/machines \\\n  -H "Authorization: Bearer ${created ?? 'sos_…'}"`;

    const UrlIcon = copied === 'url' ? Check : Copy;
    const ExampleIcon = copied === 'example' ? Check : Copy;
    const KeyIcon = copied === 'key' ? Check : Copy;

    return (
        <>
            <Head title={trans('API')} />

            <div className="flex flex-col">
                <Tile
                    title={trans('REST API')}
                    description={trans('Everything in :name, from your own scripts and CI: machines, services, deploys, monitors, workflows, backups, logs and the team.', {
                        name: String(workspace.name),
                    })}
                    icon={Code}
                >
                    <div className="flex flex-col gap-4">
                        <div className="flex flex-col gap-1.5">
                            <span className={labelClass}>{trans('Base URL')}</span>
                            <div className="flex gap-2">
                                <input
                                    className={cn('h-9 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-field) px-3 font-ui-mono text-[12px]/5', focusRing)}
                                    value={baseUrl}
                                    readOnly
                                    aria-label={trans('Base URL')}
                                    onFocus={(e) => e.target.select()}
                                />
                                <AppButton onClick={() => void copy(baseUrl, 'url')}>
                                    <UrlIcon className="size-3.5" strokeWidth={1.75} />
                                    {copied === 'url' ? trans('Copied') : trans('Copy')}
                                </AppButton>
                            </div>
                        </div>

                        <div className="relative">
                            <pre className="overflow-x-auto rounded-lg border border-(--ds-border) bg-(--ds-field) py-3 pr-11 pl-3.5 font-ui-mono text-[12px]/5 max-sm:break-all max-sm:whitespace-pre-wrap">{example}</pre>
                            <button
                                type="button"
                                className={cn(
                                    'absolute top-2 right-2 flex size-7 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)',
                                    focusRing,
                                )}
                                aria-label={trans('Copy')}
                                onClick={() => void copy(example, 'example')}
                            >
                                <ExampleIcon className="size-3.5" />
                            </button>
                        </div>

                        <p className="text-[13px]/5 text-(--ds-text-muted)">
                            {rateLimit !== null
                                ? trans('Each key may make :count requests a minute on this plan. API requests don’t use AI tool calls.', { count: String(rateLimit) }) + ' '
                                : trans('The API needs a plan.') + ' '}
                            <a href={guideUrl} className="text-(--ds-text) underline underline-offset-2">
                                {trans('Guide')}
                            </a>{' '}
                            ·{' '}
                            <a href={referenceUrl} className="text-(--ds-text) underline underline-offset-2">
                                {trans('Reference')}
                            </a>{' '}
                            ·{' '}
                            <a href={openapiUrl} className="text-(--ds-text) underline underline-offset-2">
                                {trans('OpenAPI spec')}
                            </a>
                        </p>
                    </div>
                </Tile>

                <Tile
                    id="api-keys"
                    title={trans('API keys')}
                    description={
                        seesAll
                            ? trans('Every key that can reach :name. Each acts as the person who made it, with their role. Revoking stops it at once.', { name: String(workspace.name) })
                            : trans('Your keys. Each acts as you, with your role. Revoking stops it at once.')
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
                    {keys.length ? (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[640px] text-[13px]/5">
                                <thead>
                                    <tr className="text-(--ds-text-muted)">
                                        <th className={cn(th, 'pl-5')}>{trans('Name')}</th>
                                        <th className={th}>{trans('Access')}</th>
                                        <th className={th}>{trans('Key')}</th>
                                        {seesAll ? <th className={th}>{trans('Owner')}</th> : null}
                                        <th className={th}>{trans('Last used')}</th>
                                        <th className={cn(th, 'pr-5')} />
                                    </tr>
                                </thead>
                                <tbody>
                                    {keys.map((key) => (
                                        <tr key={key.id} className="border-t border-(--ds-divider)">
                                            <td className="px-3 py-2.5 pl-5 font-medium">{key.name}</td>
                                            <td className="px-3 py-2.5">
                                                <span className="flex flex-wrap gap-1">
                                                    {key.scopes.map((scope) => (
                                                        <span key={scope} className="rounded-full bg-(--ds-hover) px-1.5 py-px text-[11px]/4 text-(--ds-text-secondary)">
                                                            {scopeLabel(scope)}
                                                        </span>
                                                    ))}
                                                </span>
                                            </td>
                                            <td className="px-3 py-2.5 font-ui-mono text-[12px] text-(--ds-text-muted)">{key.prefix}…</td>
                                            {seesAll ? <td className="px-3 py-2.5 text-(--ds-text-secondary)">{key.owner.you ? trans('You') : key.owner.name}</td> : null}
                                            <td className="px-3 py-2.5 text-(--ds-text-muted)" suppressHydrationWarning>
                                                {key.lastUsedAt ? timeAgo(key.lastUsedAt) : trans('Never')}
                                            </td>
                                            <td className="px-3 py-2.5 pr-5 text-right">
                                                <AppButton size="xs" onClick={() => setRevoking(key)}>
                                                    {trans('Revoke')}
                                                </AppButton>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="px-5 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{` ${trans('No API keys yet.')} `}</p>
                    )}
                </Tile>

                <Tile
                    id="requests"
                    title={trans('Recent requests')}
                    description={trans('The last 50 requests made with these keys, newest first. Changes also show in the workspace’s activity.')}
                    icon={History}
                    padded={false}
                >
                    {requests.length ? (
                        <div className="overflow-x-auto">
                            <table className="w-full text-[13px]/5 sm:min-w-[640px]">
                                <thead>
                                    <tr className="text-(--ds-text-muted)">
                                        <th className={cn(th, 'pl-5')}>{trans('Status')}</th>
                                        <th className={th}>{trans('Tool')}</th>
                                        <th className={cn(th, 'max-sm:hidden')}>{trans('Key')}</th>
                                        <th className={cn(th, 'text-right max-sm:hidden')}>{trans('Took')}</th>
                                        <th className={cn(th, 'pr-5 text-right')}>{trans('When')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {requests.map((request) => (
                                        <tr key={request.id} className="border-t border-(--ds-divider) align-top">
                                            <td className="px-3 py-2.5 pl-5">
                                                <span className={cn('rounded-full px-1.5 py-px font-ui-mono text-[11px]/4 tabular-nums', tone(request.status))}>{request.status ?? '–'}</span>
                                            </td>
                                            <td className="px-3 py-2.5">
                                                <span className="font-ui-mono text-[12.5px]">{request.tool}</span>
                                                {request.error ? <span className="block text-[12.5px]/5 text-(--ds-text-muted)">{request.error}</span> : null}
                                            </td>
                                            <td className="px-3 py-2.5 text-(--ds-text-secondary) max-sm:hidden">{request.key ?? '–'}</td>
                                            <td className="px-3 py-2.5 text-right text-(--ds-text-muted) tabular-nums max-sm:hidden">{request.durationMs} ms</td>
                                            <td className="px-3 py-2.5 pr-5 text-right whitespace-nowrap text-(--ds-text-muted)" suppressHydrationWarning>
                                                {timeAgo(request.at)}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="px-5 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{` ${trans('No requests yet.')} `}</p>
                    )}
                </Tile>
            </div>

            <Dialog open={keyOpen} onOpenChange={setKeyOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    {!created ? (
                        <form className="flex min-w-0 flex-col" onSubmit={(e) => void createKey(e)}>
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{` ${trans('New API key')} `}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {` ${trans('For scripts and CI. It acts as you, with your role in :name, and only works here.', { name: workspace.name })} `}
                                </DialogDescription>
                            </div>

                            <div className="flex flex-col gap-4 p-5">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="api-key-name" className={labelClass}>
                                        {` ${trans('Name')} `}
                                    </label>
                                    <Input
                                        id="api-key-name"
                                        value={keyName}
                                        onChange={(e) => setKeyName(e.target.value)}
                                        maxLength={80}
                                        placeholder={trans('GitHub Actions')}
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
                    ) : (
                        <div className="flex min-w-0 flex-col">
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{` ${trans('Copy your key now')} `}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {` ${trans('You won’t see it again. It’s also filled into the example, ready to try.')} `}
                                </DialogDescription>
                            </div>
                            <div className="flex gap-2 p-5">
                                <input
                                    className={cn('h-9 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-field) px-3 font-ui-mono text-[12px]/5', focusRing)}
                                    value={created}
                                    readOnly
                                    aria-label={trans('New API key')}
                                    onFocus={(e) => e.target.select()}
                                />
                                <AppButton onClick={() => void copy(created, 'key')}>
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
                    )}
                </DialogContent>
            </Dialog>

            <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">
                            {trans('Revoke')} {revoking?.name}?
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{` ${trans('It stops working at once. Anything using it needs a new key.')} `}</DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setRevoking(null)}>
                            {trans('Cancel')}
                        </AppButton>
                        <form onSubmit={revoke}>
                            <DangerButton label={trans('Revoke')} busyLabel={trans('Revoking…')} processing={revokeBusy} />
                        </form>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
