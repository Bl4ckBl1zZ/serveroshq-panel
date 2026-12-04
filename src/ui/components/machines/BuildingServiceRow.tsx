/** resources/js/components/machines/BuildingServiceRow.vue */
import { LoaderCircle } from 'lucide-react';
import type { BuildingService } from '@/ui/components/machines/buildingServices';
import { serviceColumns, serviceColumnsWithMachine } from '@/ui/components/machines/serviceFormat';
import ServiceLogo from '@/ui/components/machines/ServiceLogo';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function BuildingServiceRow({
    entry,
    canManage,
    machineName,
    onOpen,
}: {
    entry: BuildingService;
    canManage?: boolean;
    machineName?: string;
    onOpen?: () => void;
}) {
    const stateLabel = (
        {
            queued: trans('Queued'),
            building: trans('Building'),
            starting: trans('Starting'),
            failed: trans('Failed'),
        } as Record<string, string>
    )[entry.state];

    const { phase, progress, state } = entry;
    const phaseLabel = [trans('Deploy'), phase ? phase.charAt(0).toUpperCase() + phase.slice(1) : null, progress !== null && state === 'building' ? `${Math.round(progress)}%` : null]
        .filter(Boolean)
        .join(' · ');

    return (
        <button
            type="button"
            className={cn(
                'w-full cursor-pointer px-4 py-2.5 text-left text-[13px]/4 transition-colors hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)',
                machineName === undefined ? serviceColumns : serviceColumnsWithMachine,
            )}
            role="row"
            aria-label={trans(':service: :state. Open the deploy log', {
                service: entry.name,
                state: stateLabel,
            })}
            onClick={() => onOpen?.()}
        >
            <span className="flex min-w-0 items-center gap-3" role="cell">
                {canManage ? <span className="size-4 shrink-0 rounded-sm border-[1.5px] border-(--ds-border-hover) opacity-50" aria-hidden="true" /> : null}
                <ServiceLogo name={entry.name} kind="" />
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium">{entry.name}</span>
                    <span className="truncate text-xs text-(--ds-text-muted)">{phaseLabel}</span>
                </span>
            </span>
            {machineName !== undefined ? (
                <span className="hidden truncate text-(--ds-text-secondary) md:block" role="cell">
                    {machineName}
                </span>
            ) : null}
            <span className={cn('flex items-center gap-1.75', machineName === undefined ? 'md:col-start-2' : '')} role="cell">
                {entry.state !== 'failed' ? (
                    <LoaderCircle className="size-3 shrink-0 animate-spin text-(--ds-amber)" strokeWidth={2.4} />
                ) : (
                    <span className="size-1.5 shrink-0 rounded-full bg-(--ds-red)" />
                )}
                {stateLabel}
            </span>
            {[1, 2, 3, 4].map((n) => (
                <span key={n} className="hidden text-(--ds-text-faint) md:block" role="cell">
                    —
                </span>
            ))}
            <span role="cell" className="hidden md:block" />
        </button>
    );
}
