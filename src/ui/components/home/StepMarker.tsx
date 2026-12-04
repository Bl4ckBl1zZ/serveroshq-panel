/** resources/js/components/home/StepMarker.vue */
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function StepMarker({ state, number }: { state: 'done' | 'next' | 'todo'; number: number }) {
    if (state === 'done') {
        return (
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" className="shrink-0 text-status-live" role="img" aria-label={trans('Done')}>
                <path
                    d="M10 19.75C15.3848 19.75 19.75 15.3848 19.75 10C19.75 4.61522 15.3848 0.25 10 0.25C4.61522 0.25 0.25 4.61522 0.25 10C0.25 15.3848 4.61522 19.75 10 19.75Z"
                    fill="currentColor"
                    fillOpacity="0.14"
                    stroke="currentColor"
                    strokeOpacity="0.35"
                    strokeWidth="0.5"
                />
                <path d="M6.4 10.2L8.8 12.5L13.6 7.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
        );
    }

    return (
        <span
            className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-[10px] text-center text-[11px]/3 font-medium tabular-nums',
                state === 'next' ? 'bg-fg-primary text-surface-field shadow-card' : 'border border-edge-tile text-fg-muted',
            )}
        >
            {number}
        </span>
    );
}
