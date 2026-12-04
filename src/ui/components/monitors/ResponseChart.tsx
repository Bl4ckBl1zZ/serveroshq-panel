/** resources/js/components/monitors/ResponseChart.vue */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import DashTray from '@/ui/components/dash/DashTray';
import { cadence, dayAndTime, ms, shortDay } from '@/ui/components/monitors/monitors';
import type { MonitorChart } from '@/ui/components/monitors/monitors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Range = '24h' | '7d';

export default function ResponseChart({ chart, now, range, onRangeChange }: { chart: MonitorChart; now?: number; range: Range; onRangeChange?: (value: Range) => void }) {
    const [hovered, setHovered] = useState<number | null>(null);
    // Dates are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();

    const ranges: { value: Range; label: string }[] = [
        { value: '24h', label: trans('24 hours') },
        { value: '7d', label: trans('7 days') },
    ];

    const count = chart.bars.length;

    const slowest = (() => {
        let index: number | null = null;
        let max = -1;
        for (let i = 0; i < chart.bars.length; i++) {
            const value = chart.bars[i].ms;
            if (value !== null && value > max) {
                max = value;
                index = i;
            }
        }

        return index;
    })();

    const top = (() => {
        const max = slowest === null ? 0 : chart.bars[slowest].ms;

        return max ? max / 0.914 : 0;
    })();

    const hasData = chart.bars.some((bar) => bar.ms !== null || bar.failed > 0);

    function height(value: number | null, failed: number): string {
        if (value === null) return failed > 0 ? '12px' : '0px';
        if (!top) return '2px';

        return `max(2px, ${((value / top) * 100).toFixed(2)}%)`;
    }

    const averageAt = chart.averageMs !== null && top ? `${((chart.averageMs / top) * 100).toFixed(2)}%` : null;

    const shown = hovered ?? slowest;

    const labelHidden = shown !== null && shown >= count - Math.ceil(count * 0.08);

    function tone(i: number): string {
        const bar = chart.bars[i];
        if (bar.failed > 0) {
            return hovered === i ? 'bg-[#f48b7f]' : 'bg-status-down';
        }
        if (i === slowest) return 'bg-[#151515] dark:bg-[#d9d9d9]';
        if (i === hovered) return 'bg-[#8c8c8c] dark:bg-[#6b6b6b]';

        return 'bg-[#d6d6d6] dark:bg-[#3d3d3d]';
    }

    const tooltip = (() => {
        const i = shown;
        if (i === null || !chart.bars[i]) return null;
        const bar = chart.bars[i];
        if (bar.ms === null && bar.failed === 0) return null;
        const ratio = bar.ms !== null && top ? bar.ms / top : 0;
        const flip = i > count * 0.82;
        const style: CSSProperties = {
            top: `min(${((1 - ratio) * 100).toFixed(2)}%, calc(100% - 52px))`,
            ...(flip ? { right: `calc(${((count - i) / count) * 100}% + 8px)` } : { left: `calc(${((i + 1) / count) * 100}% + 8px)` }),
        };

        return {
            value: bar.ms === null ? trans('No response') : ms(bar.ms),
            failed: bar.failed === 0 ? null : trans(bar.failed === 1 ? '1 failed check' : ':count failed checks', { count: String(bar.failed) }),
            when: mounted ? dayAndTime(bar.at, now) : '',
            style,
        };
    })();

    const axis = (() => {
        if (range === '24h') {
            return [trans('24 hours ago'), trans('12 hours ago'), trans('Now')];
        }
        const middle = chart.bars[Math.floor(count / 2)];

        return [trans('7 days ago'), middle && mounted ? shortDay(middle.at) : '', trans('Now')];
    })();

    const summary = trans('Response time, :average average, slowest :slowest', {
        average: ms(chart.averageMs),
        slowest: slowest === null ? ms(null) : ms(chart.bars[slowest].ms),
    });

    return (
        <DashTray
            icon="monitors-fill"
            title={trans('Response time')}
            meta={cadence(chart.step)}
            actions={
                <div
                    role="radiogroup"
                    aria-label={trans('Range')}
                    className="flex shrink-0 items-center gap-0.5 rounded-[8px] border-[0.5px] border-edge-row bg-[#ededed] p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.12)] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)]"
                >
                    {ranges.map((option) => (
                        <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={range === option.value}
                            className={cn(
                                'flex h-[30px] cursor-pointer items-center rounded-[6px] border-[0.5px] px-3 font-ui text-[12.5px]/[18px] font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                range === option.value
                                    ? 'border-[#d4d4d4] bg-white text-fg-primary shadow-[0_1px_2px_rgb(0_0_0/0.12)] dark:border-[#404040] dark:bg-[#2b2b2b] dark:shadow-[0_1px_2px_rgb(0_0_0/0.5)]'
                                    : 'border-transparent text-fg-muted hover:text-fg-secondary',
                            )}
                            onClick={() => onRangeChange?.(option.value)}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>
            }
        >
            <div className="flex flex-col gap-2 px-4 pt-7 pb-3">
                <div className="relative h-[150px]" role="img" aria-label={summary} onMouseLeave={() => setHovered(null)}>
                    {hasData ? (
                        <>
                            <div className="absolute inset-0 flex items-end gap-0.5">
                                {chart.bars.map((bar, i) => (
                                    <span key={bar.at} className="relative h-full min-w-0 flex-1" onMouseEnter={() => setHovered(i)}>
                                        <span className={cn('absolute inset-x-0 bottom-0 rounded-[1.5px] transition-colors duration-100', tone(i))} style={{ height: height(bar.ms, bar.failed) }} />
                                    </span>
                                ))}
                            </div>
                            {averageAt ? (
                                <>
                                    <span className="pointer-events-none absolute inset-x-0 h-px bg-black/15 dark:bg-white/18" style={{ bottom: averageAt }} aria-hidden="true" />
                                    {!labelHidden ? (
                                        <span
                                            className="pointer-events-none absolute right-0 text-[11px]/[14px] whitespace-nowrap text-fg-muted"
                                            style={{ bottom: `calc(${averageAt} + 4px)` }}
                                            aria-hidden="true"
                                        >
                                            {trans(':value average', { value: ms(chart.averageMs) })}
                                        </span>
                                    ) : null}
                                </>
                            ) : null}
                            {tooltip ? (
                                <div
                                    className="pointer-events-none absolute z-10 flex flex-col rounded-[7px] border-[0.5px] border-[#dcdcdc] bg-white px-2 py-1.5 text-[12px]/4 tracking-[-0.005em] whitespace-nowrap shadow-[0_4px_8px_-4px_rgb(0_0_0/0.25),0_1px_2px_rgb(0_0_0/0.15)] dark:border-[#3d3d3d] dark:bg-[#292929] dark:shadow-[0_4px_8px_-4px_rgb(0_0_0/0.4),0_1px_2px_rgb(0_0_0/0.5)]"
                                    style={tooltip.style}
                                    aria-hidden="true"
                                >
                                    <span className="font-medium text-fg-primary">{tooltip.value}</span>
                                    {tooltip.failed ? <span className="text-status-down">{tooltip.failed}</span> : null}
                                    <span className="text-fg-muted">{tooltip.when}</span>
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <p className="absolute inset-0 flex items-center justify-center text-[13px]/5 text-fg-muted">{trans('No checks in this range yet.')}</p>
                    )}
                </div>
                <div className="flex gap-2 text-[11px]/[14px] text-fg-faint" aria-hidden="true">
                    <span className="min-w-0 flex-1">{axis[0]}</span>
                    <span className="min-w-0 flex-1 text-center">{axis[1]}</span>
                    <span className="min-w-0 flex-1 text-right">{axis[2]}</span>
                </div>
            </div>
        </DashTray>
    );
}
