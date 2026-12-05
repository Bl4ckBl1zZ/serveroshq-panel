/** resources/js/components/machines/ServiceRow.vue */
import { ChevronRight } from 'lucide-react';
import CpuBar from '@/ui/components/machines/CpuBar';
import { bytes, memLimit, serviceColumns, serviceColumnsWithMachine, status, uptime } from '@/ui/components/machines/serviceFormat';
import type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';
import ServiceLogo from '@/ui/components/machines/ServiceLogo';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { SolarRotateCcw as RotateCcw } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { show as serviceShow } from '@/ui/routes/workspace/machines/services';

export default function ServiceRow({
    selectable,
    selected,
    service,
    stat,
    machineId,
    nested,
    depth,
    machineName,
    className,
    onToggle,
}: {
    selectable?: boolean;
    selected?: boolean;
    service: Service;
    stat: ServiceStat | null;
    machineId: number;
    nested?: boolean;
    /** How many groups deep the row sits; `nested` is one. */
    depth?: number;
    machineName?: string;
    className?: string;
    onToggle?: () => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const href = onWorkspace(
        serviceShow({
            workspace: page.props.workspace.slug,
            machine: machineId,
            service: service.app ? `app:${service.app}` : service.key,
        }),
    ).url;

    const limit = memLimit(stat);

    return (
        <Link
            href={href}
            className={cn(
                'w-full px-4 py-2.5 text-left text-[13px]/4 transition-colors hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)',
                machineName === undefined ? serviceColumns : serviceColumnsWithMachine,
                className,
            )}
            aria-selected={selectable ? selected : undefined}
            role="row"
        >
            <span
                className={cn('flex min-w-0 items-center gap-3', service.hidden && 'opacity-60')}
                style={(depth ?? (nested ? 1 : 0)) > 0 ? { paddingLeft: 22 * (depth ?? 1) } : undefined}
                role="cell"
            >
                {selectable ? (
                    <button
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        aria-label={trans('Select :value', {
                            value: String(service.label ?? service.app ?? service.found ?? service.name),
                        })}
                        className={cn(
                            'flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                            selected ? 'bg-(--ds-inverse)' : 'border-[1.5px] border-(--ds-border-hover) hover:border-(--ds-border-focus)',
                        )}
                        onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            onToggle?.();
                        }}
                    >
                        {selected ? (
                            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                                <path d="M2 5.2L4.2 7.2L8 3" fill="none" className="stroke-(--ds-inverse-text)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        ) : null}
                    </button>
                ) : null}
                <ServiceLogo name={service.name} kind={service.kind} serviceKey={service.key} image={service.details?.image} iconUrl={service.icon} />
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium">{service.label ?? service.app ?? service.found ?? service.name}</span>
                    <span className="truncate text-xs text-(--ds-text-muted)">
                        {service.label ? `${service.app ?? service.name} · ` : null}
                        {service.manager} · {service.kind}
                        {service.confidence < 60 ? ` ${' ' + trans('· tentative')}` : null}
                        {service.hidden ? ` ${' ' + trans('· hidden')}` : null}
                    </span>
                </span>
            </span>

            {machineName !== undefined ? (
                <span className="hidden truncate text-(--ds-text-secondary) md:block" role="cell">
                    {machineName}
                </span>
            ) : null}

            <span className="hidden items-center gap-1.75 md:flex" role="cell">
                <span className={cn('size-1.5 shrink-0 rounded-full', status(service).dot)} />
                {status(service).label}
            </span>

            <span className="hidden min-w-0 items-center gap-2 md:flex" role="cell">
                {stat?.cpu !== undefined && stat?.cpu !== null ? (
                    <CpuBar cpu={Math.round(stat.cpu)} themed className="min-w-0 grow" />
                ) : (
                    <span className="text-(--ds-text-faint)">—</span>
                )}
            </span>

            <span className="hidden flex-col md:flex" role="cell">
                <span className="tabular-nums">{bytes(stat?.memUsed)}</span>
                {limit ? <span className="text-xs text-(--ds-text-faint) tabular-nums">{' ' + trans('of :value', { value: bytes(limit) })}</span> : null}
            </span>

            <span className="hidden items-center gap-1.5 tabular-nums md:flex" role="cell" suppressHydrationWarning>
                {uptime(stat?.startedAt)}
                {(stat?.restarts ?? 0) > 0 ? (
                    <span
                        className="inline-flex items-center gap-0.5 rounded-[4px] bg-(--ds-amber)/12 px-1 text-[11px]/4 text-(--ds-amber)"
                        title={trans('Restarted :restarts times', {
                            restarts: String(stat?.restarts),
                        })}
                    >
                        <RotateCcw className="size-2.5" strokeWidth={2.2} />
                        {stat?.restarts}
                    </span>
                ) : null}
            </span>

            <span className="hidden truncate font-ui-mono text-xs text-(--ds-text-secondary) md:block" role="cell">
                {service.ports?.length ? service.ports.map((p) => `:${p}`).join(' ') : '—'}
            </span>

            <ChevronRight className="size-4 justify-self-end text-(--ds-text-muted)" role="cell" />
        </Link>
    );
}
