/** resources/js/components/workspace/LogHistogram.vue */
import { useState } from 'react';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export type Histogram = {
    bucketMinutes: number;
    buckets: { at: number; lines: number; warn: number; error: number }[];
};

const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });
const whole = new Intl.NumberFormat();
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

// A day or more a bar: the axis and hover say the date.
const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

function timezoneOffset(): number {
    return new Date().getTimezoneOffset();
}

export default function LogHistogram({ histogram, searching, window }: { histogram?: Histogram; searching: boolean; /** The window the chart covers, said after the total: "in the last hour". */ window?: string }) {
    const mounted = useMounted();
    const [hovered, setHovered] = useState<number | null>(null);
    const buckets = histogram?.buckets ?? [];
    const bucketMinutes = histogram?.bucketMinutes ?? 1;

    const totals = buckets.reduce(
        (sum, b) => ({ lines: sum.lines + b.lines, warn: sum.warn + b.warn, error: sum.error + b.error }),
        { lines: 0, warn: 0, error: 0 },
    );

    const scale = (() => {
        const max = Math.max(0, ...buckets.map((b) => b.lines));
        if (max <= 4) return 4;
        const power = 10 ** Math.floor(Math.log10(max));
        const step = [1, 2, 5, 10].find((s) => s * power >= max) ?? 10;

        return step * power;
    })();

    const daily = bucketMinutes >= 120;

    const byDay = buckets.length * bucketMinutes >= 2 * 1440;

    function label(at: number): string {
        if (byDay) return dateFormat.format(at);

        return (daily ? dayFormat : clockFormat).format(at);
    }

    // Ticks fall on local clock times, so they only render in the browser (the
    // server doesn't know the viewer's time zone).
    const ticks = (() => {
        if (!mounted || buckets.length === 0) return [];
        const span = (buckets.length * bucketMinutes) / 5;
        const step = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 4320, 7 * 1440, 14 * 1440].find((m) => m >= span) ?? 14 * 1440;
        const offset = timezoneOffset();

        return buckets.flatMap((bucket, index) => {
            const local = bucket.at / 60_000 - offset;
            const left = (index / buckets.length) * 100;

            return local % step === 0 && left > 4 && left < 96 ? [{ at: bucket.at, left }] : [];
        });
    })();

    const hoveredBucket = hovered === null ? null : (buckets[hovered] ?? null);

    function height(count: number): string {
        return `${(count / scale) * 100}%`;
    }

    return (
        <div className="border-b border-(--ds-divider) px-4 pt-3 pb-2 font-ui">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px]/5">
                <p className="text-(--ds-text-secondary) tabular-nums" suppressHydrationWarning>
                    {hoveredBucket ? (
                        <>
                            <span className="font-medium text-(--ds-text)">{label(hoveredBucket.at)}</span>
                            {' · ' + trans(hoveredBucket.lines === 1 ? ':count line' : ':count lines', { count: whole.format(hoveredBucket.lines) })}
                        </>
                    ) : !histogram ? (
                        <span className="text-(--ds-text-muted)">{trans('Counting…')}</span>
                    ) : (
                        <>
                            <span className="font-medium text-(--ds-text)">{trans(totals.lines === 1 ? ':count line' : ':count lines', { count: whole.format(totals.lines) })}</span>
                            {window ? <span className="text-(--ds-text-muted)">{' ' + window}</span> : null}
                        </>
                    )}
                </p>
                <div className="flex items-center gap-3 text-xs text-(--ds-text-muted) tabular-nums">
                    {searching ? <span className="text-(--ds-text-faint)">{trans('Search narrows the lines below, not the chart')}</span> : null}
                    <span className="inline-flex items-center gap-1.5" suppressHydrationWarning>
                        <span className="size-2 rounded-[2px] bg-(--ds-amber)" />
                        {trans('Warnings') + ' ' + whole.format(hoveredBucket?.warn ?? totals.warn)}
                    </span>
                    <span className="inline-flex items-center gap-1.5" suppressHydrationWarning>
                        <span className="size-2 rounded-[2px] bg-(--ds-red)" />
                        {trans('Errors') + ' ' + whole.format(hoveredBucket?.error ?? totals.error)}
                    </span>
                </div>
            </div>

            <div className="mt-2 flex gap-2">
                <div className="flex h-20 w-8 shrink-0 flex-col justify-between text-right font-ui-mono text-[10px]/3 text-(--ds-text-faint) tabular-nums" aria-hidden="true">
                    <span suppressHydrationWarning>{compact.format(scale)}</span>
                    <span suppressHydrationWarning>{compact.format(scale / 2)}</span>
                    <span>0</span>
                </div>

                <div className="min-w-0 flex-1">
                    <div
                        className="relative h-20"
                        role="img"
                        aria-label={trans(':count lines, :warn warnings, :error errors', {
                            count: whole.format(totals.lines),
                            warn: whole.format(totals.warn),
                            error: whole.format(totals.error),
                        })}
                        suppressHydrationWarning
                        onMouseLeave={() => setHovered(null)}
                    >
                        <div className="pointer-events-none absolute inset-x-0 top-1.5 border-t border-dashed border-(--ds-border)" />
                        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-(--ds-border)" />
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-(--ds-border-strong)" />

                        <div className="absolute inset-0 flex items-end gap-px">
                            {buckets.map((bucket, index) => (
                                <div key={bucket.at} className="flex h-full min-w-0 flex-1 flex-col-reverse" onMouseEnter={() => setHovered(index)}>
                                    <div
                                        className={cn('flex flex-col-reverse overflow-hidden rounded-t-[2px] transition-opacity', hovered !== null && hovered !== index ? 'opacity-55' : '')}
                                        style={{ height: height(bucket.lines) }}
                                    >
                                        <div className="grow bg-(--ds-blue)" />
                                        {bucket.warn ? <div className="shrink-0 bg-(--ds-amber)" style={{ height: `${(bucket.warn / Math.max(bucket.lines, 1)) * 100}%` }} /> : null}
                                        {bucket.error ? <div className="shrink-0 bg-(--ds-red)" style={{ height: `${(bucket.error / Math.max(bucket.lines, 1)) * 100}%` }} /> : null}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="relative mt-1 h-4 font-ui-mono text-[10px]/4 text-(--ds-text-faint) tabular-nums" aria-hidden="true">
                        {ticks.map((tick) => (
                            <span key={tick.at} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${tick.left}%` }}>
                                {label(tick.at)}
                            </span>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
