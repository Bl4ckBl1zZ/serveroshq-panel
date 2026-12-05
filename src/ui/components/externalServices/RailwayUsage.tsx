/**
 * A service imported from Railway, charted over a range from Railway's metrics (`railwayHistory`):
 * CPU in vCPU and memory against their limits, what went in and out over each sample, and the
 * volume when it has one.
 */
import { Check } from 'lucide-react';
import DashTray from '@/ui/components/dash/DashTray';
import { vcpus } from '@/ui/components/externalServices/externalServices';
import { RAILWAY_RANGES, railwayBytes, railwayGbLabel, railwayMbBytes, railwayNetworkTitle, railwayRangeLabel } from '@/ui/components/externalServices/railway';
import type { RailwayHistory, RailwayLimits, RailwayRange, RailwayVolume } from '@/ui/components/externalServices/railway';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import TimeSeriesChart from '@/ui/components/machines/TimeSeriesChart';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { themeColour } from '@/ui/lib/themeColour';
import { cn } from '@/ui/lib/utils';

type Props = {
    /** Undefined until it's read. */
    history: RailwayHistory | null | undefined;
    range: RailwayRange;
    loading: boolean;
    /** The limits Railway has now, for when the samples carry none. */
    limits: RailwayLimits | null;
    volumes: RailwayVolume[];
    onRange: (range: RailwayRange) => void;
};

const cpuLabel = (value: number): string => trans(':count vCPU', { count: vcpus(value) });

/** The highest of the values, or null without any. */
function highest(values: (number | null)[]): number | null {
    const known = values.filter((value): value is number => value !== null && value > 0);

    return known.length ? Math.max(...known) : null;
}

function withLimit(metric: string, limit: string | null): string {
    return limit === null ? metric : trans(':metric, limit :limit', { metric, limit });
}

export default function RailwayUsage({ history, range, loading, limits, volumes, onRange }: Props) {
    const points = history?.points ?? [];
    const timestamps = points.map((point) => point.ts);
    const cpuLimit = highest(points.map((point) => point.cpuLimit)) ?? limits?.vcpus ?? null;
    const memoryLimitGb = highest(points.map((point) => point.memoryLimitGb)) ?? limits?.memoryGb ?? null;
    const hasDisk = points.some((point) => point.diskGb !== null);
    const volumeSize = volumes.reduce<number | null>((sum, volume) => (volume.sizeMb === null || volume.sizeMb <= 0 ? sum : (sum ?? 0) + (railwayMbBytes(volume.sizeMb) ?? 0)), null);

    return (
        <DashTray
            icon="monitors-fill"
            title={trans('Usage')}
            panelClass="gap-3 p-3"
            meta={
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            className="flex cursor-pointer items-center gap-1 rounded-md text-[13px]/5 text-fg-tertiary hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            aria-label={trans('Time range')}
                            aria-busy={loading || undefined}
                        >
                            {railwayRangeLabel(range)}
                            <FilledIcon name="chevron-down" size={12} className="text-fg-muted" />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="start">
                        {RAILWAY_RANGES.map((option) => (
                            <DropdownMenuItem key={option} onSelect={() => onRange(option)}>
                                {railwayRangeLabel(option)}
                                {range === option ? <Check className="ml-auto size-3.5" /> : null}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            }
        >
            {history?.error ? (
                <p className="px-1 text-[12.5px]/[18px] text-status-down" role="alert">
                    {history.error}
                </p>
            ) : null}
            {history === undefined || history === null ? (
                <div className="grid gap-3 lg:grid-cols-2" role="status" aria-label={trans('Loading…')}>
                    {[1, 2, 3].map((n) => (
                        <div key={n} className={cn('ds-tile flex h-[226px] flex-col gap-3 p-4', n === 3 && 'lg:col-span-2')}>
                            <span className="h-3 w-24 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="grow animate-pulse rounded bg-surface-badge opacity-60 motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : history.error && points.length === 0 ? null : (
                <div className={cn('grid gap-3 transition-opacity lg:grid-cols-2', loading && 'opacity-60')} aria-busy={loading || undefined}>
                    <TimeSeriesChart
                        title={withLimit(trans('CPU'), cpuLimit === null ? null : cpuLabel(cpuLimit))}
                        timestamps={timestamps}
                        series={[{ label: trans('CPU'), color: themeColour('--ds-chart', '#60A5FA'), values: points.map((point) => point.cpu) }]}
                        format={cpuLabel}
                        minMax={Math.min(0.1, cpuLimit ?? 0.1)}
                        max={cpuLimit ?? undefined}
                    />
                    <TimeSeriesChart
                        title={withLimit(trans('Memory'), memoryLimitGb === null ? null : railwayGbLabel(memoryLimitGb))}
                        timestamps={timestamps}
                        series={[{ label: trans('Memory'), color: '#34D399', values: points.map((point) => railwayBytes(point.memoryGb)) }]}
                        format={bytesLabel}
                        minMax={64 * 1024 ** 2}
                        max={railwayBytes(memoryLimitGb) ?? undefined}
                    />
                    <TimeSeriesChart
                        className={hasDisk ? undefined : 'lg:col-span-2'}
                        title={railwayNetworkTitle(history.range)}
                        timestamps={timestamps}
                        series={[
                            { label: trans('In'), color: '#A78BFA', values: points.map((point) => railwayBytes(point.networkRxGb)) },
                            { label: trans('Out'), color: '#FBBF24', values: points.map((point) => railwayBytes(point.networkTxGb)) },
                        ]}
                        format={bytesLabel}
                        minMax={1024}
                    />
                    {hasDisk ? (
                        <TimeSeriesChart
                            title={withLimit(trans('Disk'), volumeSize === null ? null : bytesLabel(volumeSize))}
                            timestamps={timestamps}
                            series={[{ label: trans('Disk'), color: '#F0943C', values: points.map((point) => railwayBytes(point.diskGb)) }]}
                            format={bytesLabel}
                            minMax={1024 ** 2}
                            max={volumeSize ?? undefined}
                        />
                    ) : null}
                </div>
            )}
        </DashTray>
    );
}