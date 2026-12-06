/** A Railway account's services, grouped by project and environment, to pick and import into Services, or to make a new one. */
import { Plus } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { RailwayAccount, RailwayService } from '@/ui/components/integrations/railway';
import { railwayKey, railwaySource, railwayStatus } from '@/ui/components/integrations/railway';
import RailwayNewServiceDialog from '@/ui/components/integrations/RailwayNewServiceDialog';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import railwayRoutes from '@/ui/routes/workspace/integrations/railway';
import type { Workspace } from '@/ui/types';

type Props = {
    account: RailwayAccount | undefined;
    integrationId: number;
    disabled?: boolean;
};

export default function RailwayServices({ account, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };

    const [picked, setPicked] = useState<string[]>([]);
    const [sending, setSending] = useState(false);
    const [importError, setImportError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [making, setMaking] = useState(false);

    const inventory = account?.inventory ?? null;
    const imported = account?.imported ?? {};
    const canImport = account?.canImport ?? false;
    const createOptions = canImport && !disabled ? (account?.create ?? null) : null;
    const projects = inventory?.projects ?? [];
    const severalWorkspaces = (inventory?.workspaces.length ?? 0) > 1;
    const listed = projects.flatMap((project) => project.environments.flatMap((environment) => (environment.canAccess ? environment.services : [])));
    const byKey = new Map(listed.map((service) => [railwayKey(service.environmentId, service.serviceId), service]));
    const importable = [...byKey.keys()].filter((key) => !Object.hasOwn(imported, key));
    const chosen = picked.filter((key) => importable.includes(key));
    const allChosen = importable.length > 0 && chosen.length === importable.length;

    const meta = !inventory
        ? null
        : listed.length === 1
          ? trans('1 service in 1 project')
          : projects.length === 1
            ? trans(':count services in 1 project', { count: String(listed.length) })
            : trans(':count services in :projects projects', { count: String(listed.length), projects: String(projects.length) });

    function toggle(key: string, on: boolean): void {
        setPicked((current) => (on ? [...new Set([...current, key])] : current.filter((value) => value !== key)));
    }

    function toggleAll(): void {
        setPicked(allChosen ? [] : importable);
    }

    // Reads Railway again (the server keeps a read for two minutes), unless it did in the last 30 seconds.
    function refresh(): void {
        router.reload({
            only: ['account'],
            headers: { 'X-ServerOS-Refresh': 'account' },
            onStart: () => setRefreshing(true),
            onFinish: () => setRefreshing(false),
        });
    }

    function submit(): void {
        if (sending || chosen.length === 0) return;
        setImportError(null);
        router.post(
            onWorkspace(railwayRoutes.import(args)).url,
            {
                services: chosen.flatMap((key) => {
                    const service = byKey.get(key);
                    return service ? [{ environment_id: service.environmentId, service_id: service.serviceId }] : [];
                }),
            },
            {
                preserveScroll: true,
                only: ['account', 'usage', 'dependents', 'disconnectChoices', 'flash'],
                onStart: () => setSending(true),
                onSuccess: () => setPicked([]),
                onError: (errors) => setImportError(errors.services ?? Object.values(errors)[0] ?? trans('That didn’t work. Try again.')),
                onFinish: () => setSending(false),
            },
        );
    }

    const importLabel =
        chosen.length === 0 ? trans('Import') : chosen.length === 1 ? trans('Import 1 service') : trans('Import :count services', { count: String(chosen.length) });

    function row(service: RailwayService) {
        const key = railwayKey(service.environmentId, service.serviceId);
        const done = imported[key] ?? null;
        const status = railwayStatus(service);
        const source = railwaySource(service);
        const locked = done !== null || !canImport || disabled;

        return (
            <li key={key} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2">
                <DashCheckbox
                    className={cn(locked && 'pointer-events-none opacity-40')}
                    value={done === null && chosen.includes(key)}
                    label={trans('Import :name', { name: service.name })}
                    disabled={locked}
                    onValueChange={(on) => {
                        if (!locked) toggle(key, on);
                    }}
                />
                <span className="min-w-0 flex-1 truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{service.name}</span>
                <StatusBadge status={status.status} label={status.label} />
                <span className="w-[180px] shrink-0 truncate font-ui-mono text-[11.5px]/4 text-fg-tertiary max-lg:hidden" title={source ?? undefined}>
                    {source ?? '–'}
                </span>
                <span className="w-[200px] shrink-0 truncate text-[12px]/4 text-fg-muted max-md:hidden" title={service.domains[0]}>
                    {service.domains[0] ?? '–'}
                </span>
                <span className="flex w-[96px] shrink-0 justify-end max-sm:w-auto">
                    {done ? (
                        <Link
                            href={done.href}
                            className="flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[12.5px]/4 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            title={trans('Open it in Services')}
                        >
                            {trans('Imported')}
                            <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                        </Link>
                    ) : null}
                </span>
            </li>
        );
    }

    return (
        <DashTray
            icon="layers-fill"
            title={trans('Railway services')}
            meta={meta}
            panelClass="py-0.5"
            actions={
                account ? (
                    <>
                        <DashButton size="sm" icon="history" aria-label={trans('Refresh')} title={trans('Refresh')} loading={refreshing} onClick={refresh} />
                        {createOptions ? <DashButton size="sm" icon={Plus} label={trans('New service')} onClick={() => setMaking(true)} /> : null}
                        {canImport && inventory ? (
                            <>
                                <DashButton
                                    size="sm"
                                    className="max-sm:hidden"
                                    label={allChosen ? trans('Clear selection') : trans('Select all not imported')}
                                    disabled={importable.length === 0 || disabled}
                                    onClick={toggleAll}
                                />
                                <DashButton size="sm" variant="primary" label={importLabel} loading={sending} disabled={chosen.length === 0 || disabled} onClick={submit} />
                            </>
                        ) : null}
                    </>
                ) : undefined
            }
        >
            {account === undefined ? (
                <div className="flex flex-col" role="status" aria-label={trans('Loading services')}>
                    {[1, 2, 3].map((n) => (
                        <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                            <span className="h-3 w-36 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="h-3 w-24 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : (
                <>
                    {account.error ? (
                        <p className="px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                            {account.error}
                        </p>
                    ) : null}
                    {importError ? (
                        <p className="px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                            {importError}
                        </p>
                    ) : null}
                    {inventory && projects.length === 0 ? <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('This token can’t see any projects yet.')}</p> : null}
                    {projects.map((project) => (
                        <section key={project.id} aria-label={project.name} className="flex flex-col border-t-[0.5px] border-edge-tray-panel first-of-type:border-t-0">
                            <div className="flex min-w-0 items-center gap-2 bg-surface-card-footer px-3.5 py-2">
                                <h3 className="min-w-0 truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{project.name}</h3>
                                {severalWorkspaces ? <span className="min-w-0 truncate text-[12px]/4 text-fg-muted">{project.workspace.name}</span> : null}
                                <span className="grow" />
                                <a
                                    href={project.url}
                                    target="_blank"
                                    rel="noopener"
                                    className="flex shrink-0 items-center gap-1 text-[12px]/4 text-fg-tertiary hover:text-fg-primary hover:underline"
                                >
                                    {trans('Open in Railway')}
                                    <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                                </a>
                            </div>
                            {project.environments.map((environment) => (
                                <div key={environment.id} className="flex flex-col">
                                    <div className="flex min-w-0 items-center gap-2 border-t-[0.5px] border-edge-tray-panel px-3.5 py-1.5 text-[12px]/4">
                                        <span className="min-w-0 truncate font-medium text-fg-secondary">{environment.name}</span>
                                        {environment.ephemeral ? (
                                            <span
                                                className="rounded-[5px] border-[0.5px] border-edge-strong bg-surface-badge px-1.5 text-[11px]/4 font-medium text-fg-tertiary"
                                                title={trans('A pull request environment')}
                                            >
                                                {trans('PR')}
                                            </span>
                                        ) : null}
                                        {!environment.canAccess ? (
                                            <span className="text-fg-muted" title={trans('This token can’t open this environment.')}>
                                                {trans('No access')}
                                            </span>
                                        ) : null}
                                    </div>
                                    {environment.canAccess && environment.services.length ? (
                                        <ul className="flex flex-col">{environment.services.map((service) => row(service))}</ul>
                                    ) : environment.canAccess ? (
                                        <p className="px-3.5 pb-2 text-[12px]/4 text-fg-muted">{trans('No services here.')}</p>
                                    ) : null}
                                </div>
                            ))}
                        </section>
                    ))}
                    {inventory ? (
                        <p className="border-t-[0.5px] border-edge-tray-panel px-3.5 py-2 text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                            {inventory.more ? `${trans('Railway has more than ServerOS lists at once, so some projects or services aren’t here.')} ` : ''}
                            {trans('Refreshed :when', { when: timeAgo(inventory.fetchedAt) })}
                        </p>
                    ) : null}
                </>
            )}
            {createOptions ? <RailwayNewServiceDialog integrationId={integrationId} options={createOptions} open={making} onOpenChange={setMaking} /> : null}
        </DashTray>
    );
}
