/** resources/js/components/service/ServiceCharts.vue */
import TimeSeriesChart from '@/ui/components/machines/TimeSeriesChart';
import type { UsagePoint } from '@/ui/components/service/serviceTypes';
import { size } from '@/ui/components/service/serviceTypes';
import { trans } from '@/ui/lib/i18n';
import { themeColour } from '@/ui/lib/themeColour';
import { cn } from '@/ui/lib/utils';

type Props = {
    history: UsagePoint[];
    range: string;
    network: boolean;
    onRange?: (range: string) => void;
};

const ranges = ['15m', '1h', '6h', '24h'];
const percent = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
const rate = (v: number) => `${size(v)}/s`;

export default function ServiceCharts({ history, range, network, onRange }: Props) {
    const timestamps = history.map((p) => p.ts);

    return (
        <section className="dash-card flex shrink-0 flex-col gap-3 border-edge-strong! px-[18px] pt-3 pb-3.5" aria-label={trans('Usage over time')}>
            <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Usage over time')}</h2>
                <div className="flex gap-0.5 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well p-0.5" role="group" aria-label={trans('Time range')}>
                    {ranges.map((option) => (
                        <button
                            key={option}
                            type="button"
                            className={cn(
                                'flex h-[22px] cursor-pointer items-center rounded-[5px] px-[9px] text-[12px]/4 font-medium tracking-[-0.01em] focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                range === option ? 'border-[0.5px] border-edge-control bg-surface-pill text-fg-primary' : 'text-fg-muted hover:text-fg-secondary',
                            )}
                            aria-pressed={range === option}
                            onClick={() => onRange?.(option)}
                        >
                            {option}
                        </button>
                    ))}
                </div>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
                <TimeSeriesChart
                    title={trans('CPU')}
                    timestamps={timestamps}
                    series={[
                        {
                            label: trans('CPU'),
                            color: themeColour('--ds-chart', '#60A5FA'),
                            values: history.map((p) => p.cpu),
                        },
                    ]}
                    format={percent}
                    minMax={1}
                    max={100}
                />
                <TimeSeriesChart
                    title={trans('Memory')}
                    timestamps={timestamps}
                    series={[
                        {
                            label: trans('Memory'),
                            color: '#34D399',
                            values: history.map((p) => p.mem),
                        },
                    ]}
                    format={size}
                    minMax={1024 * 1024}
                />
                {network ? (
                    <TimeSeriesChart
                        className="lg:col-span-2"
                        title={trans('Network')}
                        timestamps={timestamps}
                        series={[
                            {
                                label: trans('In'),
                                color: '#A78BFA',
                                values: history.map((p) => p.rx),
                            },
                            {
                                label: trans('Out'),
                                color: '#FBBF24',
                                values: history.map((p) => p.tx),
                            },
                        ]}
                        format={rate}
                        minMax={1024}
                    />
                ) : null}
            </div>
        </section>
    );
}
