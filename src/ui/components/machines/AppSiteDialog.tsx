/** resources/js/components/machines/AppSiteDialog.vue */
import { ArrowRight, Plus, X } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, networkMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

export type SiteSwitches = {
    maintenance: boolean;
    customPage: boolean;
    password: boolean;
    user: string | null;
    wwwRedirect: boolean;
    wwwName: string | null;
    domain: string | null;
    redirects: { from: string; to: string; permanent: boolean }[];
    supported: boolean;
    job: { id: string; state: string; error: string | null } | null;
};

type Redirect = { from: string; to: string; permanent: boolean };

/** v-model:open → open / onOpenChange; emit('saved') → onSaved(). */
type Props = {
    machineId: number;
    app: string;
    site: SiteSwitches;
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    onSaved?: () => void;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function AppSiteDialog({ machineId, app, site, open, onOpenChange, onSaved }: Props) {
    const inertia = usePage<{ workspace: { slug: string } }>();

    const [maintenance, setMaintenance] = useState(site.maintenance);
    const [ownPage, setOwnPage] = useState(site.customPage);
    const [page, setPage] = useState('');
    const [protect, setProtect] = useState(site.password);
    const [username, setUsername] = useState(site.user ?? 'admin');
    const [password, setPassword] = useState('');
    const [www, setWww] = useState(site.wwwRedirect);
    const [redirects, setRedirects] = useState<Redirect[]>(() => site.redirects.map((r) => ({ ...r })));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const statusOptions = [
        { value: '301', label: trans('Permanent') },
        { value: '302', label: trans('Temporary') },
    ];

    const onOpen = useEffectEvent(() => {
        setMaintenance(site.maintenance);
        setOwnPage(site.customPage);
        setPage('');
        setProtect(site.password);
        setUsername(site.user ?? 'admin');
        setPassword('');
        setWww(site.wwwRedirect);
        setRedirects(site.redirects.map((r) => ({ ...r })));
        setError(null);
    });

    useEffect(() => {
        if (!open) return;
        const start = setTimeout(onOpen);

        return () => clearTimeout(start);
    }, [open]);

    const needsPassword = protect && !site.password && password.length < 8;
    const needsPage = maintenance && ownPage && !site.customPage && !page.trim();
    const filledRedirects = redirects
        .filter((r) => r.from.trim() || r.to.trim())
        .map((r) => ({
            from: r.from.trim(),
            to: r.to.trim(),
            permanent: r.permanent,
        }));
    const dirty =
        maintenance !== site.maintenance ||
        ownPage !== site.customPage ||
        page.trim() !== '' ||
        protect !== site.password ||
        (protect && (username.trim() || 'admin') !== (site.user ?? 'admin')) ||
        password !== '' ||
        www !== site.wwwRedirect ||
        JSON.stringify(filledRedirects) !== JSON.stringify(site.redirects);

    function addRedirect(): void {
        setRedirects([...redirects, { from: '', to: '', permanent: true }]);
    }

    function setRedirect(index: number, change: Partial<Redirect>): void {
        setRedirects(redirects.map((r, at) => (at === index ? { ...r, ...change } : r)));
    }

    function body(): Record<string, unknown> {
        const out: Record<string, unknown> = {
            maintenance,
            password_protect: protect,
            www_redirect: www,
            redirects: filledRedirects,
        };
        if (!ownPage && site.customPage) out.maintenance_page = '';
        if (ownPage && page.trim()) out.maintenance_page = page;
        if (protect) {
            out.username = username.trim() || 'admin';
            if (password) out.password = password;
        }

        return out;
    }

    async function save(): Promise<void> {
        setBusy(true);
        setError(null);
        const response = await fetch(
            onWorkspace(
                appsRoutes.site({
                    workspace: inertia.props.workspace.slug,
                    machine: machineId,
                    service: app,
                }),
            ).url,
            {
                method: 'PUT',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify(body()),
            },
        ).catch(() => null);
        setBusy(false);
        const json = (await response?.json().catch(() => null)) as {
            message?: string;
            error?: string;
            errors?: Record<string, string[]>;
        } | null;
        if (!response?.ok) {
            setError(response ? (json?.error ?? describe(response.status, json)) : networkMessage());

            return;
        }
        onOpenChange?.(false);
        toast.success(trans('Changing the site. It takes a few seconds.'));
        onSaved?.();
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-2xl">
                <form
                    className="flex max-h-[85dvh] flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <div className="flex flex-col gap-1 border-b border-(--ds-divider) px-5 pt-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{trans('Site settings')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">{' ' + trans('Changes apply in a few seconds, without a redeploy.') + ' '}</DialogDescription>
                    </div>

                    <div className="flex min-h-0 flex-1 flex-col divide-y divide-(--ds-divider) overflow-y-auto">
                        <section className="flex flex-col gap-3 px-5 py-4">
                            <div className="flex items-start gap-4">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <span className="text-[13px] font-medium">{trans('Maintenance page')}</span>
                                    <span className="text-xs/4 text-(--ds-text-faint)">{trans('Visitors see a “back soon” page while the app keeps running.')}</span>
                                </div>
                                <ToggleSwitch value={maintenance} onValueChange={setMaintenance} className="mt-0.5" label={trans('Maintenance page')} />
                            </div>
                            {maintenance ? (
                                <div className="flex flex-col gap-2 rounded-[8px] bg-(--ds-active) p-3">
                                    <div className="flex items-center gap-3">
                                        <span className="grow text-xs text-(--ds-text-muted)">{ownPage ? trans('Your own page') : trans('A plain page with the site’s name')}</span>
                                        <button type="button" className={appButtonClasses('quiet', 'xs')} onClick={() => setOwnPage(!ownPage)}>
                                            {ownPage ? trans('Use the plain page') : trans('Use my own HTML')}
                                        </button>
                                    </div>
                                    {ownPage ? (
                                        <textarea
                                            value={page}
                                            onChange={(event) => setPage(event.target.value)}
                                            rows={5}
                                            spellCheck={false}
                                            aria-label={trans('Maintenance page HTML')}
                                            placeholder={site.customPage ? trans('Your page is saved. Paste new HTML to replace it.') : '<h1>Back soon</h1>'}
                                            className="rounded-md border border-input bg-(--ds-card) px-3 py-2 font-ui-mono text-xs/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                                        />
                                    ) : null}
                                </div>
                            ) : null}
                        </section>

                        <section className="flex flex-col gap-3 px-5 py-4">
                            <div className="flex items-start gap-4">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <span className="text-[13px] font-medium">{trans('Password')}</span>
                                    <span className="text-xs/4 text-(--ds-text-faint)">{trans('Ask for a username and password before showing the site.')}</span>
                                </div>
                                <ToggleSwitch value={protect} onValueChange={setProtect} className="mt-0.5" label={trans('Password')} />
                            </div>
                            {protect ? (
                                <div className="grid gap-3 rounded-[8px] bg-(--ds-active) p-3 sm:grid-cols-2">
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-xs font-medium text-(--ds-text-muted)">{trans('Username')}</span>
                                        <Input value={username} onChange={(event) => setUsername(event.target.value)} className="h-8 bg-(--ds-card) text-[13px]" autoComplete="off" spellCheck={false} />
                                    </label>
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-xs font-medium text-(--ds-text-muted)">{site.password ? trans('New password') : trans('Password')}</span>
                                        <Input value={password} onChange={(event) => setPassword(event.target.value)} type="password" className="h-8 bg-(--ds-card) text-[13px]" autoComplete="new-password" />
                                        <span className="text-xs/4 text-(--ds-text-faint)">{site.password ? trans('Leave empty to keep the current one.') : trans('At least 8 characters.')}</span>
                                    </label>
                                </div>
                            ) : null}
                        </section>

                        {site.wwwName && site.domain ? (
                            <section className="flex items-start gap-4 px-5 py-4">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <span className="text-[13px] font-medium">{trans('www redirect')}</span>
                                    <span className="text-xs/4 text-(--ds-text-faint)">
                                        {' ' + trans('Send') + ' '}
                                        <span className="font-ui-mono text-(--ds-text-muted)">{site.wwwName}</span>
                                        {' ' + trans('to') + ' '}
                                        <span className="font-ui-mono text-(--ds-text-muted)">{site.domain}</span>.{' ' + trans('Point its DNS at this machine too.')}
                                    </span>
                                </div>
                                <ToggleSwitch value={www} onValueChange={setWww} className="mt-0.5" label={trans('www redirect')} />
                            </section>
                        ) : null}

                        <section className="flex flex-col gap-3 px-5 py-4">
                            <div className="flex items-start gap-4">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <span className="text-[13px] font-medium">{trans('Redirects')}</span>
                                    <span className="text-xs/4 text-(--ds-text-faint)">{trans('Send an exact path to another path or a full address.')}</span>
                                </div>
                                <button type="button" className={cn('shrink-0', appButtonClasses('secondary', 'sm'))} onClick={addRedirect}>
                                    <Plus className="size-3.5" />
                                    {trans('Add')}
                                </button>
                            </div>
                            {redirects.length ? (
                                <div className="overflow-hidden rounded-[8px] border border-(--ds-divider)">
                                    <div className="hidden grid-cols-[minmax(0,1fr)_16px_minmax(0,1.4fr)_8.5rem_28px] items-center gap-2 border-b border-(--ds-divider) bg-(--ds-active) px-3 py-1.5 text-xs font-medium text-(--ds-text-muted) sm:grid">
                                        <span>{trans('From')}</span>
                                        <span />
                                        <span>{trans('To')}</span>
                                        <span>{trans('Type')}</span>
                                        <span />
                                    </div>
                                    <ul className="divide-y divide-(--ds-divider)">
                                        {redirects.map((redirect, index) => (
                                            <li key={index} className="grid grid-cols-[minmax(0,1fr)_16px_minmax(0,1.4fr)] items-center gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_16px_minmax(0,1.4fr)_8.5rem_28px]">
                                                <Input
                                                    value={redirect.from}
                                                    onChange={(event) => setRedirect(index, { from: event.target.value })}
                                                    className="h-8 font-ui-mono text-xs"
                                                    placeholder="/old-page"
                                                    aria-label={trans('From')}
                                                    spellCheck={false}
                                                />
                                                <ArrowRight className="size-3.5 text-(--ds-text-faint)" aria-hidden="true" />
                                                <Input
                                                    value={redirect.to}
                                                    onChange={(event) => setRedirect(index, { to: event.target.value })}
                                                    className="h-8 font-ui-mono text-xs"
                                                    placeholder="/new-page"
                                                    aria-label={trans('To')}
                                                    title={redirect.to}
                                                    spellCheck={false}
                                                />
                                                <SelectMenu
                                                    value={redirect.permanent ? '301' : '302'}
                                                    className="ds-raised-button col-span-2 h-8 w-full text-xs sm:col-span-1"
                                                    options={statusOptions}
                                                    onValueChange={(value) => setRedirect(index, { permanent: value === '301' })}
                                                />
                                                <button
                                                    type="button"
                                                    className={cn('justify-self-end', appButtonClasses('quiet', 'xs'))}
                                                    aria-label={trans('Remove this redirect')}
                                                    onClick={() => setRedirects(redirects.filter((_, at) => at !== index))}
                                                >
                                                    <X className="size-3.5" />
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ) : null}
                        </section>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-divider) px-5 py-4">
                        {error ? (
                            <p className="mr-auto text-[13px] text-(--ds-red)" role="alert">
                                {error}
                            </p>
                        ) : null}
                        <button type="button" className={appButtonClasses('secondary')} onClick={() => onOpenChange?.(false)}>
                            {trans('Cancel')}
                        </button>
                        <button type="submit" className={appButtonClasses('primary')} disabled={busy || needsPassword || needsPage || !dirty}>
                            {trans('Save')}
                        </button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
