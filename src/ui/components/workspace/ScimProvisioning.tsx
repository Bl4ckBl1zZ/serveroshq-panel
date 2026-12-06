/** resources/js/components/workspace/ScimProvisioning.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type ScimToken = {
    id: number;
    name: string;
    prefix: string;
    createdBy: string | null;
    createdAt: string | null;
    lastUsedAt: string | null;
};

export type ScimEvent = {
    id: number;
    text: string;
    tone: string;
    at: string;
};

export type ScimSettings = {
    available: boolean;
    baseUrl: string;
    tokens: ScimToken[];
    defaultRole: string;
    verifiedDomains: string[];
    users: number;
    groups: number;
    events: ScimEvent[];
};

type Guide = 'okta' | 'entra';

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.getAttribute('content') ?? '';
}

const tones: Record<string, string> = {
    good: 'bg-(--ds-green)',
    warn: 'bg-(--ds-amber)',
    bad: 'bg-(--ds-red)',
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium';
const code = 'rounded bg-(--ds-hover) px-1 py-px font-ui-mono text-[12px] text-(--ds-text)';
const field = 'h-9 min-w-0 grow rounded-md border border-(--ds-border) bg-(--ds-field) px-3 font-ui-mono text-[12px]/5';

export default function ScimProvisioning({ workspaceName, scim, roleOptions }: { workspaceName: string; scim: ScimSettings; roleOptions: PickerOption<string>[] }) {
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

    const [role, setRole] = useState(scim.defaultRole);
    useWatch(scim.defaultRole, (value) => setRole(value));
    const [roleError, setRoleError] = useState<string | null>(null);
    function saveRole(value: string): void {
        setRoleError(null);
        router.put(
            workspacePath('/settings/scim/role'),
            { role: value },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setRoleError(errors.role ?? null);
                    setRole(scim.defaultRole);
                },
            },
        );
    }

    const [tokenOpen, setTokenOpen] = useState(false);
    const [tokenName, setTokenName] = useState('');
    const [creating, setCreating] = useState(false);
    const [tokenError, setTokenError] = useState<string | null>(null);
    const [created, setCreated] = useState<string | null>(null);

    function newToken(): void {
        setTokenName('');
        setTokenError(null);
        setCreated(null);
        setTokenOpen(true);
    }

    async function createToken(e: FormEvent): Promise<void> {
        e.preventDefault();
        if (!tokenName.trim() || creating) return;
        setCreating(true);
        setTokenError(null);
        try {
            const response = await fetch(workspacePath('/settings/scim/tokens'), {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ name: tokenName.trim() }),
            });
            const body = (await response.json().catch(() => ({}))) as {
                secret?: string;
                message?: string;
                errors?: Record<string, string[]>;
            };
            if (!response.ok || !body.secret) {
                setTokenError(body.errors?.name?.[0] ?? body.message ?? trans('Couldn’t make the token.'));
                return;
            }
            setCreated(body.secret);
            router.reload({ only: ['scim'] });
        } finally {
            setCreating(false);
        }
    }

    const [revoking, setRevoking] = useState<ScimToken | null>(null);
    const [revokeBusy, setRevokeBusy] = useState(false);
    function revoke(e: FormEvent): void {
        e.preventDefault();
        if (!revoking) return;
        router.delete(workspacePath(`/settings/scim/tokens/${revoking.id}`), {
            preserveScroll: true,
            onStart: () => setRevokeBusy(true),
            onFinish: () => {
                setRevokeBusy(false);
                setRevoking(null);
            },
        });
    }

    const [guide, setGuide] = useState<Guide>('okta');
    const guides: { value: Guide; label: string }[] = [
        { value: 'okta', label: 'Okta' },
        { value: 'entra', label: trans('Microsoft Entra ID') },
    ];

    const UrlIcon = copied === 'url' ? Check : Copy;
    const TokenIcon = copied === 'token' ? Check : Copy;
    const DialogUrlIcon = copied === 'dialog-url' ? Check : Copy;

    return (
        <>
            <section id="scim" className="flex flex-col gap-3" aria-labelledby="scim-heading">
                <div className="flex flex-col gap-0.5">
                    <h2 id="scim-heading" className="text-[15px]/6 font-semibold tracking-[-0.01em]">
                        {trans('Provisioning (SCIM)')}
                    </h2>
                    <p className="text-[13px]/5 text-(--ds-text-muted)">
                        {trans(
                            'Let your identity provider add, update and remove people in :name. Works with Okta, Microsoft Entra ID, OneLogin, JumpCloud and others that speak SCIM 2.0.',
                            { name: workspaceName },
                        )}
                    </p>
                </div>

                <div className="flex flex-col gap-3">
                    <div className="ds-tile ds-tile-rows flex flex-col">
                        <div className="ds-tile-row flex flex-col gap-2 px-5 py-3.5">
                            <span className={labelClass}>{trans('SCIM base URL')}</span>
                            <div className="flex gap-2">
                                <input className={cn(field, focusRing)} value={scim.baseUrl} readOnly aria-label={trans('SCIM base URL')} onFocus={(e) => e.target.select()} />
                                <AppButton onClick={() => void copy(scim.baseUrl, 'url')}>
                                    <UrlIcon className="size-3.5" strokeWidth={1.75} />
                                    {copied === 'url' ? trans('Copied') : trans('Copy')}
                                </AppButton>
                            </div>
                            {scim.verifiedDomains.length ? (
                                <p className="text-[12.5px]/5 text-(--ds-text-muted)">
                                    {trans('It adds people with an email on :domains. People already in the workspace can be on any domain.', {
                                        domains: scim.verifiedDomains.join(', '),
                                    })}
                                </p>
                            ) : (
                                <p className="text-[12.5px]/5 text-(--ds-amber)">
                                    {trans('Verify your company’s email domain first. SCIM only adds people on a verified domain.') + ' '}
                                    <Link href={workspacePath('/settings/security#verified-domains')} className="underline underline-offset-2">
                                        {trans('Verify a domain')}
                                    </Link>
                                </p>
                            )}
                        </div>

                        <div className="ds-tile-row flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3.5">
                            <div className="flex min-w-0 flex-col gap-0.5">
                                <span className="text-[13.5px]/5 font-medium">{trans('Role for new people')}</span>
                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('What people added by SCIM join as, unless their groups give them a role.')}
                                </span>
                            </div>
                            <div className="w-full sm:w-44">
                                <PickerMenu<string>
                                    id="scim-role"
                                    value={role}
                                    options={roleOptions}
                                    onValueChange={(value) => {
                                        setRole(value);
                                        saveRole(value);
                                    }}
                                />
                            </div>
                            <InputError className="w-full" message={roleError ?? undefined} />
                        </div>
                    </div>

                    <div className="ds-tile flex flex-col">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                            <div className="flex min-w-0 flex-col">
                                <span className="text-[13.5px]/5 font-medium">{trans('Tokens')}</span>
                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('Your identity provider sends one with every request. Revoking stops it at once.')}
                                </span>
                            </div>
                            <AppButton size="sm" onClick={newToken}>
                                {trans('New token')}
                            </AppButton>
                        </div>
                        {scim.tokens.length ? (
                            <div className="overflow-x-auto border-t border-(--ds-divider)">
                                <table className="w-full min-w-[560px] text-[13px]/5">
                                    <thead>
                                        <tr className="text-(--ds-text-muted)">
                                            <th className={cn(th, 'pl-5')}>{trans('Name')}</th>
                                            <th className={th}>{trans('Token')}</th>
                                            <th className={th}>{trans('Made')}</th>
                                            <th className={th}>{trans('Last used')}</th>
                                            <th className={cn(th, 'pr-5')} />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {scim.tokens.map((token) => (
                                            <tr key={token.id} className="border-t border-(--ds-divider)">
                                                <td className="px-3 py-2.5 pl-5 font-medium">{token.name}</td>
                                                <td className="px-3 py-2.5 font-ui-mono text-[12px] text-(--ds-text-muted)">{token.prefix}…</td>
                                                <td className="px-3 py-2.5 text-(--ds-text-muted)" suppressHydrationWarning>
                                                    {timeAgo(token.createdAt)}
                                                    {token.createdBy ? ' ' + trans('by :name', { name: token.createdBy }) : null}
                                                </td>
                                                <td className="px-3 py-2.5 text-(--ds-text-muted)" suppressHydrationWarning>
                                                    {token.lastUsedAt ? timeAgo(token.lastUsedAt) : trans('Never')}
                                                </td>
                                                <td className="px-3 py-2.5 pr-5 text-right">
                                                    <AppButton size="xs" onClick={() => setRevoking(token)}>
                                                        {trans('Revoke')}
                                                    </AppButton>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className="border-t border-(--ds-divider) px-5 py-5 text-center text-[13px]/5 text-(--ds-text-muted)">{trans('No tokens yet.')}</p>
                        )}
                    </div>

                    <div className="ds-tile flex flex-col">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                            <span className="text-[13.5px]/5 font-medium">{trans('Set it up')}</span>
                            <div className="ds-segments ds-segments--sm" role="group" aria-label={trans('Identity provider')}>
                                {guides.map((option) => (
                                    <button key={option.value} type="button" aria-pressed={guide === option.value} className={focusRing} onClick={() => setGuide(option.value)}>
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {guide === 'okta' ? (
                            <ol className="flex list-decimal flex-col gap-2 border-t border-(--ds-divider) py-4 pr-5 pl-10 text-[13px]/5 text-(--ds-text-secondary)">
                                <li>
                                    {trans(
                                        'In Okta, open the app you use for ServerOS, or make one under Applications. In its General tab, edit App Settings and turn on SCIM provisioning.',
                                    )}
                                </li>
                                <li>
                                    {trans('In the Provisioning tab, paste the base URL as')} <span className={code}>SCIM connector base URL</span>. {trans('Set')}{' '}
                                    <span className={code}>Unique identifier field for users</span> {trans('to')} <span className={code}>userName</span>.
                                </li>
                                <li>
                                    {trans('Tick')} <span className={code}>Push New Users</span>, <span className={code}>Push Profile Updates</span> {trans('and')}{' '}
                                    <span className={code}>Push Groups</span>. {trans('For Authentication Mode pick')} <span className={code}>HTTP Header</span>{' '}
                                    {trans('and paste a token from here. Test the connection, then save.')}
                                </li>
                                <li>
                                    {trans('Under To App, turn on')} <span className={code}>Create Users</span>, <span className={code}>Update User Attributes</span> {trans('and')}{' '}
                                    <span className={code}>Deactivate Users</span>.
                                </li>
                                <li>
                                    {trans('Assign people or groups to the app. Okta’s userName should be their work email. To send groups, add them in Push Groups.')}
                                </li>
                            </ol>
                        ) : (
                            <ol className="flex list-decimal flex-col gap-2 border-t border-(--ds-divider) py-4 pr-5 pl-10 text-[13px]/5 text-(--ds-text-secondary)">
                                <li>
                                    {trans('In Entra ID, go to')} <span className={code}>Enterprise applications</span> {trans('and open your ServerOS app, or make one with')}{' '}
                                    <span className={code}>Create your own application</span> ({trans('a non-gallery app')}).
                                </li>
                                <li>
                                    {trans('Open')} <span className={code}>Provisioning</span> {trans('and set the mode to')} <span className={code}>Automatic</span>.
                                </li>
                                <li>
                                    {trans('Paste the base URL as')} <span className={code}>Tenant URL</span> {trans('and a token from here as')} <span className={code}>Secret Token</span>.{' '}
                                    {trans('Test the connection, then save.')}
                                </li>
                                <li>
                                    {trans(
                                        'The default attribute mappings work. Make sure userName gets the person’s email, usually from userPrincipalName or mail.',
                                    )}
                                </li>
                                <li>
                                    {trans(
                                        'Assign users and groups to the app, then start provisioning. Entra ID syncs on its own schedule, about every 40 minutes.',
                                    )}
                                </li>
                            </ol>
                        )}

                        <p className="border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">
                            {trans(
                                'Deactivating or unassigning someone removes them from :name and stops Google sign-in on your domain letting them back in. Their ServerOS account stays, since they may be in other workspaces. The owner is never removed.',
                                { name: workspaceName },
                            )}
                        </p>
                    </div>

                    <div className="ds-tile flex flex-col">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                            <div className="flex min-w-0 flex-col">
                                <span className="text-[13.5px]/5 font-medium">{trans('Recent provisioning')}</span>
                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans(':users people and :groups groups managed by SCIM.', {
                                        users: String(scim.users),
                                        groups: String(scim.groups),
                                    })}
                                </span>
                            </div>
                            <AppButton size="sm" variant="quiet" href={workspacePath('/activity')}>
                                {trans('All activity')}
                            </AppButton>
                        </div>
                        {scim.events.length ? (
                            <ul className="ds-tile-rows flex flex-col border-t border-(--ds-divider)">
                                {scim.events.map((event) => (
                                    <li key={event.id} className="ds-tile-row flex items-start gap-3 px-5 py-2.5 text-[13px]/5">
                                        <span className={cn('mt-1.75 size-1.5 shrink-0 rounded-full', tones[event.tone] ?? 'bg-(--ds-text-faint)')} aria-hidden="true" />
                                        <span className="min-w-0 grow text-(--ds-text-secondary)">{event.text}</span>
                                        <span className="shrink-0 text-[12.5px] text-(--ds-text-muted)" suppressHydrationWarning>
                                            {timeAgo(event.at)}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="border-t border-(--ds-divider) px-5 py-5 text-center text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Nothing yet. What your identity provider does shows here.')}
                            </p>
                        )}
                    </div>
                </div>
            </section>

            <Dialog open={tokenOpen} onOpenChange={setTokenOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    {!created ? (
                        <form className="flex min-w-0 flex-col" onSubmit={(e) => void createToken(e)}>
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{trans('New SCIM token')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('For your identity provider. It can add, change and remove people in :name, so keep it as safe as a password.', { name: workspaceName })}
                                </DialogDescription>
                            </div>
                            <div className="flex flex-col gap-1.5 p-5">
                                <label htmlFor="scim-token-name" className={labelClass}>
                                    {trans('Name')}
                                </label>
                                <Input
                                    id="scim-token-name"
                                    value={tokenName}
                                    onChange={(e) => setTokenName(e.target.value)}
                                    maxLength={80}
                                    placeholder={trans('Okta')}
                                    autoComplete="off"
                                    required
                                />
                                <InputError message={tokenError ?? undefined} />
                            </div>
                            <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                <AppButton size="sm" variant="quiet" onClick={() => setTokenOpen(false)}>
                                    {trans('Cancel')}
                                </AppButton>
                                <SubmitButton label={trans('Make token')} busyLabel={trans('Making…')} processing={creating} disabled={tokenName.trim() === ''} />
                            </div>
                        </form>
                    ) : (
                        <div className="flex min-w-0 flex-col">
                            <div className="flex flex-col gap-1 px-5 pt-5">
                                <DialogTitle className="text-base/6 font-semibold">{trans('Copy your token now')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('You won’t see it again. Paste it into your identity provider with the base URL.')}
                                </DialogDescription>
                            </div>
                            <div className="flex flex-col gap-3 p-5">
                                <div className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('Token')}</span>
                                    <div className="flex gap-2">
                                        <input className={cn(field, focusRing)} value={created} readOnly aria-label={trans('New SCIM token')} onFocus={(e) => e.target.select()} />
                                        <AppButton onClick={() => void copy(created, 'token')}>
                                            <TokenIcon className="size-3.5" strokeWidth={1.75} />
                                            {copied === 'token' ? trans('Copied') : trans('Copy')}
                                        </AppButton>
                                    </div>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('SCIM base URL')}</span>
                                    <div className="flex gap-2">
                                        <input className={cn(field, focusRing)} value={scim.baseUrl} readOnly aria-label={trans('SCIM base URL')} onFocus={(e) => e.target.select()} />
                                        <AppButton onClick={() => void copy(scim.baseUrl, 'dialog-url')}>
                                            <DialogUrlIcon className="size-3.5" strokeWidth={1.75} />
                                            {copied === 'dialog-url' ? trans('Copied') : trans('Copy')}
                                        </AppButton>
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                                <AppButton size="sm" variant="primary" onClick={() => setTokenOpen(false)}>
                                    {trans('Done')}
                                </AppButton>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Revoke :name?', { name: String(revoking?.name ?? '') })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans('Provisioning with it stops at once. Nobody is removed; your identity provider needs a new token to carry on.')}
                        </DialogDescription>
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
