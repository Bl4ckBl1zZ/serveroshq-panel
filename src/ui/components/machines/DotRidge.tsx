/** resources/js/components/machines/DotRidge.vue */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { cn } from '@/ui/lib/utils';

type Props = {
    values: (number | null)[];
    timestamps: number[];
    max: number;
    format: (value: number) => string;
    ticks: string[];
    hot?: number;
    long?: boolean;
    label: string;
};

const PITCH = 6;
const ROWS = 10;
const ROW = 5.6;
const BASE = 72.8;
const HEIGHT = 75.6;

type Dot = { x: number; y: number; r: number; o: number; blue: boolean };
type Bucket = { value: number | null; ts: number | null };

export default function DotRidge({ values, timestamps, max, format, ticks, hot = 4, long = false, label }: Props) {
    const stage = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);
    const [hover, setHover] = useState<number | null>(null);

    useEffect(() => {
        const el = stage.current;
        function measure(): void {
            setWidth(stage.current?.clientWidth ?? 0);
        }
        measure();
        if (!el || !('ResizeObserver' in window)) return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);

        return () => observer.disconnect();
    }, []);

    const columns = Math.max(8, Math.floor(width / PITCH));

    const buckets = useMemo<Bucket[]>(() => {
        const count = columns;
        const n = values.length;

        return Array.from({ length: count }, (_, col) => {
            if (n === 0) return { value: null, ts: null };
            const from = Math.floor((col * n) / count);
            const to = Math.max(from + 1, Math.floor(((col + 1) * n) / count));
            let value: number | null = null;
            for (let i = from; i < Math.min(n, to); i++) {
                const v = values[i];
                if (v !== null && v !== undefined && (value === null || v > value)) value = v;
            }

            return { value, ts: timestamps[Math.min(n - 1, from)] ?? null };
        });
    }, [columns, values, timestamps]);

    function rowsFor(value: number | null): number {
        if (value === null) return -1;

        return Math.max(0, Math.min(ROWS, Math.round((value / max) * ROWS)));
    }

    const dots: Dot[] = [];
    buckets.forEach((bucket, col) => {
        const x = 3 + col * PITCH;
        const top = rowsFor(bucket.value);
        const blue = col >= columns - hot && bucket.value !== null;

        for (let row = 0; row <= ROWS; row++) {
            const y = BASE - row * ROW;
            if (top < 0 || row > top) {
                dots.push({ x, y, r: 1, o: 0.08, blue: false });
                continue;
            }
            if (top === 0) {
                dots.push({ x, y, r: 1, o: 0.24, blue });
                continue;
            }
            const depth = top - row;
            const o = depth === 0 ? 0.96 : depth === 1 ? 0.72 : Math.max(0.24, 0.72 - (depth - 1) * 0.16);
            const r = depth === 0 ? 1.8 : depth === 1 ? 1.3 : 1;
            dots.push({ x, y, r, o, blue });
        }
    });

    const peak = ((): number | null => {
        let best: number | null = null;
        let index = -1;
        for (let col = 0; col < buckets.length; col++) {
            const value = buckets[col].value;
            if (value !== null && (best === null || value >= best)) {
                best = value;
                index = col;
            }
        }

        return index < 0 ? null : index;
    })();

    function when(ts: number | null): string {
        if (ts === null) return '';
        const date = new Date(ts * 1000);
        const time = date.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        });

        return long ? `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}` : time;
    }

    const marker = (() => {
        const col = hover ?? peak;
        if (col === null) return null;
        const bucket = buckets[col];
        if (!bucket || bucket.value === null) return null;
        const x = 3 + col * PITCH;
        const top = rowsFor(bucket.value);
        const right = x > width - 140;

        return {
            x,
            y: BASE - Math.max(0, top) * ROW - 4,
            right,
            hovering: hover !== null,
            text: `${hover === null ? 'PEAK ' : ''}${format(bucket.value)} · ${when(bucket.ts)}`,
        };
    })();

    function onMove(event: PointerEvent<HTMLDivElement>): void {
        const col = Math.floor(event.nativeEvent.offsetX / PITCH);
        setHover(col >= 0 && col < columns && buckets[col]?.value !== null ? col : null);
    }

    return (
        <div className="flex flex-col gap-1.5">
            <div
                ref={stage}
                className="relative w-full"
                style={{ height: `${HEIGHT}px` }}
                role="img"
                aria-label={label}
                onPointerMove={onMove}
                onPointerLeave={() => setHover(null)}
            >
                {/* The ridge is measured in the browser, so it only renders after mount (as in the Vue app). */}
                {width ? (
                    <svg width={width} height={HEIGHT} className="absolute inset-0 text-[#151515] dark:text-white" aria-hidden="true">
                        {dots.map((dot, index) => (
                            <circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill={dot.blue ? '#4d7dff' : 'currentColor'} fillOpacity={dot.o} />
                        ))}
                        {marker ? <line x1={marker.x} x2={marker.x} y1="14" y2={marker.y} stroke="currentColor" strokeOpacity={marker.hovering ? 0.6 : 0.35} strokeWidth="1" /> : null}
                    </svg>
                ) : null}
                {marker ? (
                    <span
                        className={cn(
                            'pointer-events-none absolute top-0 font-ui-mono text-[10px]/3 tracking-[0.04em] whitespace-nowrap uppercase',
                            marker.hovering ? 'text-fg-primary' : 'text-fg-secondary',
                        )}
                        style={marker.right ? { right: `${width - marker.x + 8}px` } : { left: `${marker.x + 8}px` }}
                        suppressHydrationWarning
                    >
                        {marker.text}
                    </span>
                ) : null}
            </div>
            <div className="flex items-start justify-between font-ui-mono text-[10px]/3 tracking-[0.04em] text-fg-faint uppercase">
                {ticks.map((tick, index) => (
                    <span key={tick} className={index === ticks.length - 1 ? 'text-fg-secondary' : undefined}>
                        {tick}
                    </span>
                ))}
            </div>
        </div>
    );
}
