/** resources/js/pages/workspace/settings/Domains.vue */
import { Check, ExternalLink } from 'lucide-react';
import { Fragment, useEffect, useEffectEvent, useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { licenseSettingsPath, useSelfHosted } from '@/ui/composables/useSelfHosted';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarGlobe as Globe, SolarRotateCw as RotateCw } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import domainRoutes from '@/ui/routes/workspace/settings/domains';
import type { Workspace } from '@/ui/types';

type Domain = {
    id: number;
    hostname: string | null;
    path: string | null;
    page: string | null;
    state: 'pending' | 'active' | 'failed';
    records: { type: string; name: string; value: string }[];
    error: string | null;
    checkedAt: string | null;
    url: string | null;
};

type Kind = 'dashboard' | 'status';

type Props = {
    workspace: Workspace;
    allowed: boolean;
    ready: boolean;
    canChange: boolean;
    cnameTarget: string;
    subdomain: string;
    dashboard: Domain | null;
    status: Domain | null;
    statusPages: {
        slug: string;
        name: string;
        live: boolean;
        fleet: boolean;
        public: boolean;
        settingsUrl: string;
    }[];
    goUrl: string;
    docsUrl: string;
    billingUrl: string | null;
    direct?: boolean;
};

const pill = {
    pending: 'bg-(--ds-amber-bg) text-(--ds-amber)',
    active: 'bg-(--ds-green-bg) text-(--ds-green)',
    failed: 'bg-(--ds-red-bg) text-(--ds-red)',
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';
const th = 'px-3 py-2.5 text-left text-[12px]/4 font-medium';

export default function Domains({
    workspace,
    allowed,
    ready,
    canChange,
    cnameTarget,
    subdomain,
    dashboard,
    status,
    statusPages,
    goUrl,
    docsUrl,
    billingUrl,
    direct,
}: Props) {
    const selfHosted = useSelfHosted();

    const usable = allowed && ready && canChange;

    const rows: { kind: Kind; label: string; domain: Domain | null; shown: (d: Domain) => string }[] = [
        {
            kind: 'dashboard',
            label: trans('Dashboard'),
            domain: dashboard,
            shown: (d) => d.hostname ?? '',
        },
        {
            kind: 'status',
            label: trans('Status page'),
            domain: status,
            shown: (d) => d.hostname ?? `${dashboard?.hostname ?? subdomain}/${d.path}`,
        },
    ];

    const privateStatusPage = (() => {
        const slug = status?.page;
        const page = statusPages.find((p) => (slug ? p.slug === slug : p.fleet));

        return page && !page.public ? page : null;
    })();

    const statusPageOptions = statusPages.map((page) => ({
        value: page.slug,
        label: page.name + (page.live ? '' : ' ' + trans('(off)')),
    }));

    const [connecting, setConnecting] = useState<Kind | null>(null);
    const [statusMode, setStatusMode] = useState<'host' | 'path'>('host');
    const form = useForm({
        purpose: 'dashboard' as Kind,
        hostname: '',
        path: 'status',
        page: statusPages[0]?.slug ?? '',
    });

    const pickedPrivate = statusPages.find((p) => p.slug === form.data.page)?.public === false;

    function openConnect(kind: Kind): void {
        form.reset();
        form.clearErrors();
        form.setData('purpose', kind);
        setStatusMode('host');
        setConnecting(kind);
    }

    function connect(e: FormEvent): void {
        e.preventDefault();
        form.transform((data) =>
            (data.purpose === 'status' && statusMode === 'path' ? { ...data, hostname: null } : { ...data, path: null }) as unknown as typeof data,
        );
        form.post(onWorkspace(domainRoutes.store(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => setConnecting(null),
        });
    }

    const [checking, setChecking] = useState<number | null>(null);
    function check(domain: Domain): void {
        router.post(
            onWorkspace(domainRoutes.check({ workspace: workspace.slug, domain: domain.id })).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setChecking(domain.id),
                onFinish: () => setChecking(null),
            },
        );
    }

    const [removing, setRemoving] = useState<Domain | null>(null);
    const [removeBusy, setRemoveBusy] = useState(false);
    function disconnect(e: FormEvent): void {
        e.preventDefault();
        if (!removing) return;
        const route = domainRoutes.destroy({ workspace: workspace.slug, domain: removing.id });
        router.delete(onWorkspace(route).url, {
            preserveScroll: true,
            onStart: () => setRemoveBusy(true),
            onFinish: () => {
                setRemoveBusy(false);
                setRemoving(null);
            },
        });
    }

    const tick = useEffectEvent(() => {
        const waiting = [dashboard, status].some((d) => d?.state === 'pending');
        if (waiting && document.visibilityState === 'visible') {
            router.reload({ only: ['dashboard', 'status'] });
        }
    });

    useEffect(() => {
        const timer = setInterval(() => tick(), 10_000);
        return () => clearInterval(timer);
    }, []);

    const [copied, setCopied] = useState<string | null>(null);
    async function copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(text);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    const pillLabel = {
        pending: trans('Waiting for DNS'),
        active: trans('Live'),
        failed: trans('Failed'),
    };

    const modeOptions = [
        { value: 'host' as const, label: trans('Its own subdomain'), example: 'status.example.com', disabled: false },
        { value: 'path' as const, label: trans('A path'), example: `${dashboard?.hostname ?? 'ops.example.com'}/status`, disabled: !dashboard },
    ];

    return (
        <>
            <Head title={trans('Domains')} />

            <Tile
                wide
                title={trans('Your own domains')}
                description={trans('Your own domain for the dashboard and the status page, instead of :subdomain. MCP and the API stay where they are.', { subdomain })}
                icon={Globe}
                padded={false}
            >
                {!allowed || !ready ? (
                    <p className="border-b border-(--ds-divider) px-5 py-3 text-[13px]/5 text-(--ds-text-muted)">
                        {!allowed && selfHosted ? (
                            <>
                                {trans('Your own domains need a ServerOS license.') + ' '}
                                <Link href={licenseSettingsPath()} className="text-(--ds-text) underline underline-offset-2">
                                    {trans('Add one in Settings › License')}
                                </Link>
                            </>
                        ) : !allowed ? (
                            <>
                                {trans('Your own domains aren’t included in this workspace’s plan.') + ' '}
                                {billingUrl ? (
                                    <a href={billingUrl} className="text-(--ds-text) underline underline-offset-2">
                                        {trans('See plans')}
                                    </a>
                                ) : null}
                            </>
                        ) : (
                            trans('Custom domains aren’t switched on for this panel yet.')
                        )}
                    </p>
                ) : null}

                <div className="overflow-x-auto">
                    <table className="w-full min-w-[620px] text-[13px]/5">
                        <thead>
                            <tr className="text-(--ds-text-muted)">
                                <th className={cn(th, 'w-40 pl-5')}>{trans('For')}</th>
                                <th className={th}>{trans('Domain')}</th>
                                <th className={th}>{trans('Status')}</th>
                                <th className={cn(th, 'pr-5')} />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <Fragment key={row.kind}>
                                    <tr className="border-t border-(--ds-divider)">
                                        <td className="px-3 py-3 pl-5 font-medium">{row.label}</td>
                                        <td className="px-3 py-3">
                                            {row.domain ? (
                                                <span className="font-ui-mono text-[12.5px]">{row.shown(row.domain)}</span>
                                            ) : (
                                                <span className="text-(--ds-text-faint)">{trans('Not connected')}</span>
                                            )}
                                        </td>
                                        <td className="px-3 py-3">
                                            {row.domain ? (
                                                <span className={cn('rounded-full px-2 py-px text-[11.5px]/4 font-medium', pill[row.domain.state])}>{pillLabel[row.domain.state]}</span>
                                            ) : null}
                                        </td>
                                        <td className="px-3 py-3 pr-5">
                                            <div className="flex justify-end gap-1.5">
                                                {row.domain ? (
                                                    <>
                                                        {row.domain.state === 'active' && row.domain.url ? (
                                                            <a href={row.kind === 'dashboard' ? goUrl : row.domain.url} className="inline-flex">
                                                                <AppButton size="xs">
                                                                    <ExternalLink className="size-3" />
                                                                    {trans('Open')}
                                                                </AppButton>
                                                            </a>
                                                        ) : null}
                                                        {row.domain.state !== 'active' && row.domain.hostname ? (
                                                            <AppButton size="xs" disabled={checking === row.domain.id || !usable} onClick={() => check(row.domain as Domain)}>
                                                                <RotateCw className={cn('size-3', checking === row.domain.id && 'animate-spin')} />
                                                                {trans('Check now')}
                                                            </AppButton>
                                                        ) : null}
                                                        {canChange ? (
                                                            <AppButton size="xs" variant="quiet" onClick={() => setRemoving(row.domain)}>
                                                                {trans('Disconnect')}
                                                            </AppButton>
                                                        ) : null}
                                                    </>
                                                ) : (
                                                    <AppButton size="xs" disabled={!usable || (row.kind === 'status' && !statusPages.length)} onClick={() => openConnect(row.kind)}>
                                                        {trans('Connect')}
                                                    </AppButton>
                                                )}
                                            </div>
                                        </td>
                                    </tr>

                                    {row.domain && row.domain.state !== 'active' && row.domain.records.length ? (
                                        <tr>
                                            <td colSpan={4} className="px-5 pb-4">
                                                <div className="rounded-lg border border-(--ds-border) bg-(--ds-field)">
                                                    <p className="px-3.5 pt-3 pb-2 text-[12.5px]/5 text-(--ds-text-muted)">
                                                        {trans(
                                                            'Add these where the domain’s DNS is managed. This page checks again by itself and moves on once it’s live, usually within minutes.',
                                                        ) + ' '}
                                                        <span className="text-(--ds-text)">
                                                            {direct
                                                                ? trans('On Cloudflare, keep the record DNS only (grey cloud), so this panel can get its certificate.')
                                                                : trans('On Cloudflare, the CNAME can be proxied (orange cloud) or DNS only: both work.')}
                                                        </span>
                                                    </p>
                                                    <table className="w-full text-[12px]/5">
                                                        <tbody>
                                                            {row.domain.records.map((record) => (
                                                                <tr key={record.type + record.name} className="border-t border-(--ds-divider)">
                                                                    <td className="w-16 px-3.5 py-2 font-ui-mono text-(--ds-text-muted)">{record.type}</td>
                                                                    {[record.name, record.value].map((part) => {
                                                                        const Icon = copied === part ? Check : Copy;
                                                                        return (
                                                                            <td key={part} className="px-3.5 py-2">
                                                                                <button
                                                                                    type="button"
                                                                                    className={cn(
                                                                                        'flex cursor-pointer items-center gap-1.5 text-left font-ui-mono break-all hover:text-(--ds-text)',
                                                                                        focusRing,
                                                                                    )}
                                                                                    title={trans('Copy')}
                                                                                    onClick={() => void copy(part)}
                                                                                >
                                                                                    {part}
                                                                                    <Icon className="size-3 shrink-0 text-(--ds-text-faint)" />
                                                                                </button>
                                                                            </td>
                                                                        );
                                                                    })}
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                    {row.domain.error ? (
                                                        <p className="border-t border-(--ds-divider) px-3.5 py-2 text-[12px]/5 text-(--ds-amber)">
                                                            {direct ? row.domain.error : trans('Cloudflare says: :error', { error: row.domain.error })}
                                                        </p>
                                                    ) : null}
                                                </div>
                                            </td>
                                        </tr>
                                    ) : null}
                                    {row.kind === 'status' && row.domain && privateStatusPage ? (
                                        <tr>
                                            <td colSpan={4} className="px-5 pb-4">
                                                <p className="rounded-lg border border-(--ds-amber-border) bg-(--ds-amber-bg) px-3.5 py-2.5 text-[12.5px]/5 text-(--ds-amber-strong)">
                                                    {trans(':page is private, so only members can open it. Visitors to this domain see that it’s private, with a link to sign in.', {
                                                        page: privateStatusPage.name,
                                                    })}{' '}
                                                    <a href={privateStatusPage.settingsUrl} className={cn('font-medium underline underline-offset-2', focusRing)}>
                                                        {trans('Make it public')}
                                                    </a>
                                                </p>
                                            </td>
                                        </tr>
                                    ) : null}
                                </Fragment>
                            ))}
                        </tbody>
                    </table>
                </div>

                <p className="border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">
                    {(direct
                        ? trans(
                              'Use a subdomain you own, pointed at :target with a CNAME record, or an A record to the same address. This panel gets its certificate the first time someone visits. Root domains like example.com can’t be used.',
                              { target: cnameTarget },
                          )
                        : trans('Use a subdomain you own, pointed at :target with a CNAME record. Root domains like example.com can’t be used.', { target: cnameTarget })) + ' '}
                    <a href={docsUrl} className="text-(--ds-text) underline underline-offset-2">
                        {trans('How it works')}
                    </a>
                </p>
            </Tile>

            <Dialog open={connecting !== null} onOpenChange={(open) => !open && setConnecting(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    <form className="flex min-w-0 flex-col" onSubmit={connect}>
                        <div className="flex flex-col gap-1 px-5 pt-5">
                            <DialogTitle className="text-base/6 font-semibold">
                                {connecting === 'status' ? trans('Connect a domain for the status page') : trans('Connect a domain for the dashboard')}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Next you’ll add a DNS record pointing it at :target.', { target: cnameTarget })}
                            </DialogDescription>
                        </div>

                        <div className="flex flex-col gap-4 p-5">
                            {connecting === 'status' ? (
                                <div className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('Where')}</span>
                                    <div className="grid grid-cols-2 gap-1.5" role="radiogroup">
                                        {modeOptions.map((option) => (
                                            <button
                                                key={option.value}
                                                type="button"
                                                role="radio"
                                                aria-checked={statusMode === option.value}
                                                disabled={option.disabled}
                                                className={cn(
                                                    'ds-choice flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50',
                                                    focusRing,
                                                )}
                                                onClick={() => setStatusMode(option.value)}
                                            >
                                                <span className="text-[13px]/5 font-medium">{option.label}</span>
                                                <span className="truncate font-ui-mono text-[11.5px]/4 text-(--ds-text-muted)">{option.example}</span>
                                            </button>
                                        ))}
                                    </div>
                                    {!dashboard ? <span className="text-[12px]/4 text-(--ds-text-faint)">{trans('A path needs the dashboard’s domain connected first.')}</span> : null}
                                </div>
                            ) : null}

                            {connecting !== 'status' || statusMode === 'host' ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="domain-hostname" className={labelClass}>
                                        {trans('Domain')}
                                    </label>
                                    <Input
                                        id="domain-hostname"
                                        value={form.data.hostname}
                                        onChange={(e) => form.setData('hostname', e.target.value)}
                                        className="font-ui-mono md:text-[13px]"
                                        placeholder={connecting === 'status' ? 'status.example.com' : 'ops.example.com'}
                                        spellCheck="false"
                                        autoComplete="off"
                                        required
                                    />
                                    <InputError message={form.errors.hostname} />
                                </div>
                            ) : (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="domain-path" className={labelClass}>
                                        {trans('Path')}
                                    </label>
                                    <div className="flex h-9 items-center rounded-md border border-input bg-(--ds-field) pl-3 font-ui-mono text-[13px] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
                                        <span className="shrink-0 text-(--ds-text-muted)">{dashboard?.hostname}/</span>
                                        <input
                                            id="domain-path"
                                            value={form.data.path}
                                            onChange={(e) => form.setData('path', e.target.value)}
                                            className="h-full min-w-0 grow bg-transparent outline-none"
                                            spellCheck="false"
                                            autoComplete="off"
                                            required
                                        />
                                    </div>
                                    <InputError message={form.errors.path} />
                                </div>
                            )}

                            {connecting === 'status' ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="domain-page" className={labelClass}>
                                        {trans('Which status page')}
                                    </label>
                                    <SelectMenu<string>
                                        id="domain-page"
                                        value={form.data.page}
                                        onValueChange={(v) => form.setData('page', v)}
                                        options={statusPageOptions}
                                        className="h-9 w-full rounded-md border border-input bg-(--ds-field) px-2.5 text-[13px] outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50"
                                    />
                                    {pickedPrivate ? (
                                        <p className="text-xs/4 text-(--ds-amber)">
                                            {trans('This page is private: only members can open it. Make it public in its settings so visitors can see it.')}
                                        </p>
                                    ) : null}
                                    <InputError message={form.errors.page} />
                                </div>
                            ) : null}
                        </div>

                        <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                            <AppButton size="sm" variant="quiet" onClick={() => setConnecting(null)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={trans('Connect')} busyLabel={trans('Connecting…')} processing={form.processing} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">
                            {trans('Disconnect')} {removing?.hostname ?? `/${removing?.path}`}?
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {trans('It stops working at once, and :subdomain is home again. You can connect it again later.', { subdomain })}
                        </DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setRemoving(null)}>
                            {trans('Cancel')}
                        </AppButton>
                        <form onSubmit={disconnect}>
                            <DangerButton label={trans('Disconnect')} busyLabel={trans('Disconnecting…')} processing={removeBusy} />
                        </form>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
