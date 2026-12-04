/** resources/js/components/code/CheckMark.vue */
import { CircleDashed, CircleMinus, CircleX } from 'lucide-react';

export default function CheckMark({ state }: { state: 'success' | 'failure' | 'pending' | 'neutral' }) {
    if (state === 'success') {
        return (
            <svg viewBox="0 0 18 18" className="mt-px size-[18px] shrink-0 text-status-live" aria-hidden="true">
                <circle cx="9" cy="9" r="8.75" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeOpacity="0.35" strokeWidth="0.5" />
                <path d="M5.8 9.2L7.9 11.2L12.2 6.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
        );
    }
    if (state === 'failure') return <CircleX className="mt-px size-[18px] shrink-0 text-status-down" strokeWidth={1.5} aria-hidden="true" />;
    if (state === 'pending') return <CircleDashed className="mt-px size-[18px] shrink-0 text-fg-muted" strokeWidth={1.5} aria-hidden="true" />;

    return <CircleMinus className="mt-px size-[18px] shrink-0 text-fg-muted" strokeWidth={1.5} aria-hidden="true" />;
}
