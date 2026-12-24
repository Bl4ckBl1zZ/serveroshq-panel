/** resources/js/components/home/HomeInfra.vue */
import type { MouseEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import IconTip from '@/ui/components/workspace/IconTip';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

// The new dashboard's Home opens on everything you run: one row per machine with how it's
// doing, what runs on it, and whether it's patched and backed up.

export type InfraService = {
    key: string;
    name: string;
    logo: string;
    icon: string | null;
};

export type InfraMachine = {
    id: number;
    name: string;
    provider: string | null;
    region: string | null;
    environment: string;
    connection: string;
    cpu: number | null;
    memory: number | null;
    disk: number | null;
    services: InfraService[];
    total: number;
    running: number;
    failing: number;
    securityUpdates: number;
    lastBackupAt: string | null;
};

function connection(machine: InfraMachine): { dot: string; label: string } {
    switch (machine.connection) {
        case 'online':
        case 'demo':
            return { dot: 'bg-status-live', label: trans('Online') };
        case 'degraded':
            return { dot: 'bg-status-pending', label: trans('Degraded') };
        case 'offline':
            return { dot: 'bg-status-down', label: trans('Offline') };
        default:
            return { dot: 'bg-fg-faint', label: trans('Connecting') };
    }
}

function meterTone(value: number): string {
    if (value >= 90) return 'bg-status-down';
    if (value >= 75) return 'bg-status-pending';

    return 'bg-fg-tertiary';
}

const grid =
    'grid grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(220px,1fr)_minmax(240px,1.2fr)_140px_80px] items-center gap-4 px-4 max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:gap-y-3 max-lg:py-3.5';

export default function HomeInfra({ infra, slug }: { infra: { machines: InfraMachine[]; more: number }; slug: string }) {
    const allMachines = onWorkspace(machinesRoutes.index(slug)).url;

    function machineHref(id: number): string {
        return onWorkspace(machinesRoutes.show({ workspace: slug, machine: id })).url;
    }

    function open(id: number, event: MouseEvent): void {
        if (event.metaKey || event.ctrlKey) {
            window.open(machineHref(id), '_blank');

            return;
        }
        router.visit(machineHref(id));
    }

    return (
        <DashTray
            icon="machines-fill"
            title={trans('Infrastructure')}
            actions={
                <Link
                    href={allMachines}
                    className="flex items-center gap-[9px] rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-secondary transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                >
                    {trans('All machines')}
                    <FilledIcon name="chevron-right" size={14} className="text-fg-muted" />
                </Link>
            }
        >
            <div role="table">
                <div className={cn(grid, 'h-9 border-b-[0.5px] border-edge-row text-[12px]/4 text-fg-muted max-lg:hidden')} role="row">
                    <span role="columnheader">{trans('Machine')}</span>
                    <span role="columnheader">{trans('Where')}</span>
                    <span role="columnheader">{trans('Load')}</span>
                    <span role="columnheader">{trans('Services')}</span>
                    <span role="columnheader">{trans('Updates')}</span>
                    <span role="columnheader" className="text-right">
                        {trans('Backup')}
                    </span>
                </div>

                {infra.machines.map((machine) => {
                    const state = connection(machine);

                    return (
                        <div
                            key={machine.id}
                            className={cn(grid, 'min-h-[60px] cursor-pointer border-edge-row py-3 transition-colors not-last:border-b-[0.5px] hover:bg-surface-hover')}
                            role="row"
                            onClick={(event) => open(machine.id, event)}
                        >
                            <Link
                                href={machineHref(machine.id)}
                                className="flex min-w-0 items-center gap-2.5 rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                role="cell"
                                onClick={(event: MouseEvent) => event.stopPropagation()}
                            >
                                <span className={cn('size-2 shrink-0 rounded-full', state.dot)} title={state.label} />
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-[13.5px]/5 font-medium tracking-[-0.01em] text-fg-primary">{machine.name}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{state.label}</span>
                                </span>
                            </Link>

                            <span className="flex min-w-0 items-center gap-2 text-[13px]/5 text-fg-secondary max-lg:justify-end" role="cell">
                                {machine.provider ? <BrandLogo name={machine.provider} size={16} /> : null}
                                <span className="truncate">{machine.region ?? machine.provider ?? '–'}</span>
                            </span>

                            <span className="grid grid-cols-3 gap-2 max-lg:col-span-2" role="cell">
                                {(
                                    [
                                        [trans('CPU'), machine.cpu],
                                        [trans('Memory'), machine.memory],
                                        [trans('Disk'), machine.disk],
                                    ] as const
                                ).map(([label, value]) => (
                                    <span key={label} className="flex min-w-0 flex-col gap-1" title={value === null ? label : `${label} ${value}%`}>
                                        <span className="flex items-baseline justify-between text-[11px]/3.5 text-fg-muted">
                                            <span>{label}</span>
                                            <span className="text-fg-secondary tabular-nums">{value === null ? '–' : `${value}%`}</span>
                                        </span>
                                        <span className="h-1 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.07]">
                                            {value !== null ? <span className={cn('block h-full rounded-full', meterTone(value))} style={{ width: `${Math.max(2, value)}%` }} /> : null}
                                        </span>
                                    </span>
                                ))}
                            </span>

                            <span className="flex min-w-0 items-center gap-2.5 max-lg:col-span-2" role="cell">
                                {machine.services.length ? (
                                    <span className="flex shrink-0 items-center">
                                        {machine.services.map((service, index) => (
                                            <IconTip key={service.key} label={service.name} side="top">
                                                <span
                                                    className="flex size-6 shrink-0 items-center justify-center overflow-clip rounded-full border-[1.5px] border-surface-tray-panel bg-surface-tile not-last:-mr-1.5"
                                                    style={{ zIndex: machine.services.length - index }}
                                                >
                                                    <BrandLogo name={service.logo} src={service.icon} size={13} titled={false} />
                                                </span>
                                            </IconTip>
                                        ))}
                                    </span>
                                ) : null}
                                <span className="min-w-0 truncate text-[12.5px]/4">
                                    {machine.failing ? (
                                        <span className="font-medium text-status-down">{trans(':count failing', { count: String(machine.failing) })}</span>
                                    ) : machine.total ? (
                                        <span className="text-fg-tertiary">{trans(':running of :total running', { running: String(machine.running), total: String(machine.total) })}</span>
                                    ) : (
                                        <span className="text-fg-muted">{trans('No services yet')}</span>
                                    )}
                                </span>
                            </span>

                            <span className="text-[12.5px]/4" role="cell">
                                {machine.securityUpdates ? (
                                    <span className="text-status-pending">
                                        {machine.securityUpdates === 1 ? trans('1 security update') : trans(':count security updates', { count: String(machine.securityUpdates) })}
                                    </span>
                                ) : (
                                    <span className="text-fg-muted">{trans('Up to date')}</span>
                                )}
                            </span>

                            <span className="text-right text-[12.5px]/4 tabular-nums" role="cell">
                                <span className="mr-1 text-fg-muted lg:hidden">{trans('Backup')}</span>
                                {machine.lastBackupAt ? (
                                    <span className="text-fg-tertiary" suppressHydrationWarning>
                                        {timeAgo(machine.lastBackupAt)}
                                    </span>
                                ) : (
                                    <span className="text-status-pending">{trans('Never')}</span>
                                )}
                            </span>
                        </div>
                    );
                })}
            </div>

            {infra.more ? (
                <Link
                    href={allMachines}
                    className="border-t-[0.5px] border-edge-row px-4 py-2.5 text-[12px]/4 font-medium text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                >
                    {trans('+:count more', { count: String(infra.more) })}
                </Link>
            ) : null}
        </DashTray>
    );
}
