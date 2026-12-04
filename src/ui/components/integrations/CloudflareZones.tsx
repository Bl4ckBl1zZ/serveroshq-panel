/** resources/js/components/integrations/CloudflareZones.vue */
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { CloudflareAccount } from '@/ui/components/integrations/cloudflare';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export default function CloudflareZones({ account }: { account?: CloudflareAccount }) {
    const zonesMeta = account ? (account.zones.length === 1 ? trans('1 zone') : trans(':count zones', { count: String(account.zones.length) })) : null;
    const recordsMeta = account ? String(account.records.length) : null;
    const zoneStatus: Record<string, string> = {
        pending: trans('Waiting for nameservers'),
        initializing: trans('Setting up'),
        moved: trans('Moved away'),
        deactivated: trans('Turned off'),
        read_only: trans('Read only'),
    };

    return (
        <>
            <DashTray icon="globe-fill" title={trans('Zones')} meta={zonesMeta} panelClass="py-0.5">
                {!account ? (
                    <div className="flex flex-col" role="status" aria-label={trans('Loading zones')}>
                        {[1, 2, 3].map((n) => (
                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                <span className="h-3 w-32 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                <span className="ml-auto h-3 w-24 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        {account.error ? (
                            <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                {account.error}
                            </p>
                        ) : null}
                        {account.zones.length ? (
                            <ul className="flex flex-col">
                                {account.zones.map((zone) => (
                                    <li key={zone.id} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                        <span className={cn('size-1.5 shrink-0 rounded-full', zone.status === 'active' ? 'bg-status-live' : 'bg-status-stopped')} />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{zone.name}</span>
                                            {zone.status !== 'active' ? <span className="truncate text-[12px]/4 text-fg-muted">{zoneStatus[zone.status] ?? zone.status}</span> : null}
                                        </span>
                                        <span className={cn('shrink-0 text-[12px]/4 tabular-nums', zone.managed ? 'text-fg-secondary' : 'text-fg-muted')}>
                                            {zone.managed === 0
                                                ? trans('No records from ServerOS')
                                                : zone.managed === 1
                                                  ? trans('1 record from ServerOS')
                                                  : trans(':count records from ServerOS', { count: String(zone.managed) })}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : !account.error ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('This token can’t see any zones. Give it Zone Read for the zones ServerOS may change.')}</p>
                        ) : null}
                    </>
                )}
            </DashTray>

            {account ? (
                <DashTray icon="layers-fill" title={trans('Records ServerOS manages')} meta={recordsMeta} panelClass="py-0.5">
                    {account.records.length ? (
                        <ul className="flex flex-col">
                            {account.records.map((record) => (
                                <li key={record.hostname} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate font-ui-mono text-[12.5px]/5 text-fg-primary">{record.hostname}</span>
                                        {record.status === 'failed' ? (
                                            <span className="truncate text-[12px]/4 text-status-pending" title={record.error ?? undefined}>
                                                {record.error}
                                            </span>
                                        ) : (
                                            <span className="truncate text-[12px]/4 text-fg-muted">
                                                {record.type} → <span className="font-ui-mono">{record.content}</span>
                                                {!record.created ? ` · ${trans('was there before ServerOS')}` : null}
                                            </span>
                                        )}
                                    </span>
                                    {record.status !== 'failed' ? (
                                        <span
                                            className={cn(
                                                'flex h-[22px] shrink-0 items-center rounded-full border-[0.5px] px-2 text-[11.5px]/4 font-medium whitespace-nowrap',
                                                record.proxied
                                                    ? 'border-[rgba(240,148,60,0.3)] bg-[rgba(240,148,60,0.1)] text-status-pending'
                                                    : 'border-edge-tray-panel bg-surface-badge text-fg-tertiary',
                                            )}
                                        >
                                            {record.proxied ? trans('Proxied') : trans('DNS only')}
                                        </span>
                                    ) : null}
                                    <Link
                                        href={workspacePath(`/machines/${record.machineId}/services/app:${record.app}`)}
                                        className="flex w-[170px] shrink-0 items-center justify-end gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[13px]/5 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) max-sm:w-auto"
                                        title={trans(':app on :machine', { app: record.app, machine: record.machine ?? '' })}
                                    >
                                        <span className="truncate">
                                            {record.app}
                                            <span className="text-fg-muted"> · {record.machine}</span>
                                        </span>
                                        <FilledIcon name="chevron-right" size={13} className="shrink-0 text-fg-muted" />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">
                            {trans('None yet. Deploy an app with a domain in one of these zones and ServerOS points it at the machine.')}
                        </p>
                    )}
                </DashTray>
            ) : null}
        </>
    );
}
