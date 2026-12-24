'use client';

/** resources/js/components/workspace/shell/mobile/PullIndicator.vue */
import { PULL_THRESHOLD } from '@/ui/components/workspace/shell/mobile/usePullToRefresh';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

// The spinner above the page while it's pulled down: it winds up as you pull, turns solid at the
// point where letting go reloads, and spins while the page reloads.
export default function PullIndicator({ distance, refreshing }: { distance: number; refreshing: boolean }) {
    const progress = Math.min(1, distance / PULL_THRESHOLD);
    // The arc grows to three quarters of the ring as you reach the line.
    const arc = (refreshing ? 0.28 : progress * 0.75) * 56.55;

    return (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex justify-center overflow-hidden" style={{ height: `${distance}px` }}>
            {distance > 0 || refreshing ? (
                <span
                    className="mt-auto mb-3 flex size-7 items-center justify-center rounded-full bg-surface-main text-fg-secondary shadow-[0_1px_3px_rgb(16_18_40/0.12)] ring-[0.5px] ring-edge-panel"
                    style={{ opacity: refreshing ? 1 : 0.35 + progress * 0.65 }}
                    aria-hidden="true"
                >
                    <svg
                        className={cn('size-4', refreshing && 'animate-spin')}
                        style={refreshing ? undefined : { transform: `rotate(${progress * 270 - 90}deg)` }}
                        viewBox="0 0 22 22"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                    >
                        <circle cx="11" cy="11" r="9" strokeOpacity="0.16" />
                        <circle cx="11" cy="11" r="9" strokeDasharray={`${arc} 56.55`} />
                    </svg>
                </span>
            ) : null}
            <span className="sr-only" role="status">
                {refreshing ? trans('Refreshing') : ''}
            </span>
        </div>
    );
}
