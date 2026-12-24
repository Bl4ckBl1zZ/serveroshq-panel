/** resources/js/components/machines/TimeSeriesChart.vue */
import type { EChartsType } from 'echarts/core';
import { useEffect, useRef } from 'react';
import { bridgeGaps } from '@/ui/components/machines/chartGaps';
import type { echarts as LineCharts } from '@/ui/components/machines/lineCharts';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export type Series = {
    label: string;
    color: string;
    values: (number | null)[];
    peaks?: (number | null)[];
};

type Props = {
    title: string;
    timestamps: number[];
    series: Series[];
    format: (value: number) => string;
    minMax?: number;
    max?: number;
    /** One point a day: the tooltip names the day, without a time. */
    daily?: boolean;
    className?: string;
};

function escapeHtml(value: string): string {
    const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    };
    return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function tooltipRow(label: string, color: string, value: string): string {
    return (
        '<div style="display:flex;align-items:center;gap:8px;margin-top:5px">' +
        '<span style="width:7px;height:7px;border-radius:50%;background:' +
        color +
        '"></span>' +
        '<span style="color:#a1a1aa">' +
        escapeHtml(label) +
        '</span>' +
        '<strong style="margin-left:auto;font-weight:500">' +
        escapeHtml(value) +
        '</strong></div>'
    );
}

function topOf(series: Series[], minMax: number, max: number | undefined): number {
    const highest = Math.max(0, ...series.flatMap((item) => [...item.values, ...(item.peaks ?? [])].filter((value): value is number => value !== null)));
    const padded = Math.max(highest * 1.15, minMax);
    return max === undefined ? padded : Math.min(padded, max);
}

function isMultiDay(timestamps: number[]): boolean {
    return (timestamps.at(-1) ?? 0) - (timestamps[0] ?? 0) > 129600;
}

function clock(ts: number, multiDay: boolean): string {
    const date = new Date(ts * 1000);
    return multiDay ? date.toLocaleDateString([], { day: 'numeric', month: 'short' }) : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function stamp(ts: number, multiDay: boolean, daily = false): string {
    const date = new Date(ts * 1000);
    if (daily) return date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    const time = date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
    });
    return multiDay ? `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}` : time;
}

function draw(chart: EChartsType, lib: typeof LineCharts, props: Props): void {
    const { timestamps, series, format, minMax = 1, max, daily = false } = props;
    const top = topOf(series, minMax, max);
    const multiDay = isMultiDay(timestamps);
    const first = timestamps[0] ?? 0;
    const last = timestamps.at(-1) ?? first + 1;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function tooltip(raw: unknown): string {
        const items = Array.isArray(raw) ? raw : [raw];
        const index = (items[0] as { dataIndex?: number } | undefined)?.dataIndex;
        if (index === undefined) return '';
        const ts = timestamps[index];
        const show = (value: number | null | undefined) => (typeof value === 'number' ? format(value) : '—');
        const rows = series
            .map((item) => tooltipRow(item.label, item.color, show(item.values[index])) + (item.peaks ? tooltipRow(`${item.label} peak`, item.color + '66', show(item.peaks[index])) : ''))
            .join('');
        return '<div style="min-width:128px;font:12px/1.4 Inter,sans-serif;color:#f4f4f5">' + '<div style="color:#a1a1aa">' + escapeHtml(ts === undefined ? '' : stamp(ts, multiDay, daily)) + '</div>' + rows + '</div>';
    }

    function band(item: Series): object[] {
        if (!item.peaks) return [];
        const values = bridgeGaps(item.values);
        const peaks = bridgeGaps(item.peaks);
        const stack = `${item.label}-peak`;
        const point = (index: number, value: number | null) => [timestamps[index] * 1000, value];
        const quiet = {
            type: 'line',
            stack,
            silent: true,
            showSymbol: false,
            connectNulls: false,
            emphasis: { disabled: true },
        };

        return [
            {
                ...quiet,
                name: `${item.label} base`,
                data: values.map((value, index) => point(index, value)),
                lineStyle: { opacity: 0 },
            },
            {
                ...quiet,
                name: `${item.label} peak`,
                data: values.map((value, index) => {
                    const peak = peaks[index] ?? null;
                    return point(index, value === null || peak === null ? null : Math.max(0, peak - value));
                }),
                lineStyle: { color: item.color, opacity: 0.35, width: 1 },
                areaStyle: { color: item.color, opacity: 0.12 },
            },
        ];
    }

    chart.setOption(
        {
            animation: !reduceMotion,
            animationDuration: 350,
            animationDurationUpdate: 300,
            grid: { top: 0, right: 0, bottom: 0, left: 0 },
            xAxis: {
                type: 'time',
                min: first * 1000,
                max: Math.max(first + 1, last) * 1000,
                show: false,
            },
            yAxis: {
                type: 'value',
                min: 0,
                max: top,
                interval: top / 3,
                axisLabel: { show: false },
                axisLine: { show: false },
                axisTick: { show: false },
                splitLine: {
                    show: true,
                    lineStyle: { color: '#2b2b30', type: 'dashed', width: 1 },
                },
            },
            tooltip: {
                trigger: 'axis',
                confine: true,
                backgroundColor: '#1b1b1e',
                borderColor: '#3a3a40',
                borderWidth: 1,
                padding: [8, 10],
                extraCssText: 'border-radius:8px;box-shadow:0 12px 24px rgba(0,0,0,.35)',
                axisPointer: {
                    type: 'line',
                    lineStyle: { color: '#71717a', width: 1 },
                },
                formatter: tooltip,
            },
            series: series.flatMap((item) => {
                const values = bridgeGaps(item.values);
                return [
                    ...band(item),
                    {
                        name: item.label,
                        type: 'line',
                        data: timestamps.map((ts, index) => [ts * 1000, values[index] ?? null]),
                        connectNulls: false,
                        showSymbol: false,
                        smooth: false,
                        lineStyle: {
                            color: item.color,
                            width: 2,
                            shadowBlur: 7,
                            shadowColor: item.color + '55',
                            shadowOffsetY: 2,
                        },
                        itemStyle: {
                            decal: {
                                symbol: 'rect',
                                symbolSize: 0.7,
                                color: item.color + '24',
                                dashArrayX: [1, 4],
                                dashArrayY: [1, 4],
                                rotation: Math.PI / 4,
                            },
                        },
                        areaStyle: {
                            color: new lib.graphic.LinearGradient(0, 0, 0, 1, [
                                { offset: 0, color: item.color + '66' },
                                { offset: 0.06, color: item.color + '40' },
                                { offset: 0.55, color: item.color + '18' },
                                { offset: 1, color: item.color + '02' },
                            ]),
                        },
                        emphasis: { focus: 'series' },
                    },
                ];
            }),
        },
        { notMerge: true },
    );
}

export default function TimeSeriesChart(props: Props) {
    const { title, timestamps, series, format, minMax = 1, max, className } = props;
    const plot = useRef<HTMLDivElement>(null);
    const chart = useRef<EChartsType | null>(null);
    const lib = useRef<typeof LineCharts | null>(null);
    const latest = useRef(props);
    useEffect(() => {
        latest.current = props;
    });

    const top = topOf(series, minMax, max);

    const enoughData = series.some((item) => item.values.filter((value) => value !== null).length >= 2) && timestamps.length >= 2;

    const multiDay = isMultiDay(timestamps);

    const axis = timestamps.length < 2 ? [] : [timestamps[0], timestamps[Math.floor(timestamps.length / 2)], timestamps.at(-1)!].map((ts) => clock(ts, multiDay));

    const latestValues = series.map((item) => {
        const peaks = (item.peaks ?? []).filter((value): value is number => value !== null);
        return {
            label: item.label,
            color: item.color,
            value: [...item.values].reverse().find((value) => value !== null),
            peak: peaks.length ? Math.max(...peaks) : undefined,
        };
    });

    const gridlines = [1, 2 / 3, 1 / 3].map((fraction) => ({
        top: String((1 - fraction) * 100) + '%',
        label: format(top * fraction),
        // Labels sit just above their line, except the top one: above it
        // would land in the header, under the current value and peak.
        below: fraction === 1,
    }));

    useEffect(() => {
        let unmounted = false;
        let resizeObserver: ResizeObserver | null = null;
        void (async () => {
            if (!plot.current) return;
            const echarts = (await import('@/ui/components/machines/lineCharts')).echarts;
            if (unmounted || !plot.current) return;
            lib.current = echarts;
            chart.current = echarts.init(plot.current, undefined, { renderer: 'svg' });
            resizeObserver = new ResizeObserver(() => chart.current?.resize());
            resizeObserver.observe(plot.current);
            draw(chart.current, echarts, latest.current);
        })();

        return () => {
            unmounted = true;
            resizeObserver?.disconnect();
            chart.current?.dispose();
            chart.current = null;
        };
    }, []);

    const key = JSON.stringify([timestamps, series, minMax, max, props.daily]);
    useEffect(() => {
        if (chart.current && lib.current) draw(chart.current, lib.current, latest.current);
    }, [key]);

    return (
        <section className={cn('ds-tile flex min-w-0 flex-col gap-3 p-4', className)}>
            <div className="flex items-start justify-between gap-3">
                <h3 className="text-[13px]/5 font-medium text-(--ds-text-muted)">{title}</h3>
                <div className="flex flex-wrap justify-end gap-x-3 gap-y-1">
                    {latestValues.map((item) => (
                        <span key={item.label} className="flex items-center gap-1.5 text-[13px]/5 tabular-nums">
                            <span className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
                            {series.length > 1 ? <span className="text-(--ds-text-faint)">{item.label}</span> : null}
                            <span className="font-medium">{item.value === undefined || item.value === null ? '—' : format(item.value)}</span>
                            {item.peak !== undefined ? <span className="text-(--ds-text-faint)">{trans('peak :value', { value: format(item.peak) })}</span> : null}
                        </span>
                    ))}
                </div>
            </div>
            <div className="relative h-40">
                <div ref={plot} className="absolute inset-0" aria-hidden="true" />
                {gridlines.map((line) => (
                    <span
                        key={line.top}
                        className={cn('pointer-events-none absolute right-0 text-[10px]/3 text-(--ds-text-faint) tabular-nums', line.below ? 'pt-0.5' : '-translate-y-full pb-0.5')}
                        style={{ top: line.top }}
                    >
                        {line.label}
                    </span>
                ))}
                {!enoughData ? <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-(--ds-text-faint)">{' ' + trans('Collecting data…') + ' '}</p> : null}
            </div>
            {axis.length ? (
                <div className="flex justify-between text-[10px]/3 text-(--ds-text-faint) tabular-nums">
                    {axis.map((label, index) => (
                        <span key={index} suppressHydrationWarning>
                            {label}
                        </span>
                    ))}
                </div>
            ) : null}
        </section>
    );
}
