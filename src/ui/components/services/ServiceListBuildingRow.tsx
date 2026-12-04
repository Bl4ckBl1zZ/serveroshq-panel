/** resources/js/components/services/ServiceListBuildingRow.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTd from '@/ui/components/dash/DashTd';
import DashTr from '@/ui/components/dash/DashTr';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { BuildingService } from '@/ui/components/machines/buildingServices';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function ServiceListBuildingRow({ entry, machineName, onOpen }: { entry: BuildingService; machineName: string; onOpen?: () => void }) {
    const status = (() => {
        switch (entry.state) {
            case 'queued':
                return { dot: 'bg-status-deploying', label: trans('Queued') };
            case 'starting':
                return { dot: 'bg-status-deploying', label: trans('Starting') };
            case 'failed':
                return { dot: 'bg-status-down', label: trans('Deploy failed') };
            default:
                return { dot: 'bg-status-deploying', label: trans('Building') };
        }
    })();

    const progress = entry.state === 'building' && entry.progress !== null ? `${Math.round(entry.progress)}%` : null;

    const phase = [trans('Deploy'), entry.phase ? entry.phase.charAt(0).toUpperCase() + entry.phase.slice(1) : null].filter(Boolean).join(' · ');

    return (
        <DashTr
            clickable
            aria-label={trans(':service: :state. Open the deploy log', {
                service: entry.name,
                state: status.label,
            })}
            onClick={() => onOpen?.()}
        >
            <DashTd first height={51.5}>
                <span className="flex min-w-0 items-center gap-2">
                    <BrandLogo name={entry.name} size={20} />
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate tracking-[-0.005em] text-fg-primary">{entry.name}</span>
                        <span className="truncate font-ui-mono text-[11px]/3.5 text-fg-faint">{phase}</span>
                    </span>
                </span>
            </DashTd>
            <DashTd height={51.5}>
                <span className={cn('size-1.5 shrink-0 rounded-full', status.dot, entry.state !== 'failed' && 'animate-pulse')} />
                <span className={cn('tracking-[-0.005em]', entry.state === 'failed' && 'text-status-down')}>
                    {status.label}
                    {progress ? <span className="text-fg-muted">{' ' + progress}</span> : null}
                </span>
            </DashTd>
            <DashTd height={51.5}>
                <span className="truncate tracking-[-0.005em]">{machineName}</span>
            </DashTd>
            {[1, 2, 3].map((n) => (
                <DashTd key={n} height={51.5}>
                    <span className="text-fg-faint">–</span>
                </DashTd>
            ))}
            <DashTd height={51.5} className="border-r-0!">
                <FilledIcon name="chevron-right" className="ml-auto text-fg-tertiary opacity-0 group-hover/row:opacity-100" />
            </DashTd>
        </DashTr>
    );
}
