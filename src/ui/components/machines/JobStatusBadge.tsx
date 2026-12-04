/** resources/js/components/machines/JobStatusBadge.vue */
import { Check, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { jobStatus } from '@/ui/lib/jobStatus';
import type { Tone as JobTone } from '@/ui/lib/jobStatus';
import { cn } from '@/ui/lib/utils';

type Tone = JobTone;

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const tones: Record<Tone, { badge: string; text: string; spinner: string }> = {
    blue: {
        badge: 'border-[#C3D5FB] bg-[#EEF4FF] dark:border-[#2F4C80] dark:bg-[#1B2A45]',
        text: 'text-[#1A4FBF] dark:text-[#93BBFD]',
        spinner: 'border-[#1F5FE0]/25 border-t-[#1F5FE0] dark:border-[#60A5FA]/25 dark:border-t-[#60A5FA]',
    },
    amber: {
        badge: 'border-[#F3D58F] bg-[#FEF6E0] dark:border-[#6B5220] dark:bg-[#3A2C12]',
        text: 'text-[#92400E] dark:text-[#FCD34D]',
        spinner: 'border-[#D97706]/25 border-t-[#D97706] dark:border-[#FBBF24]/25 dark:border-t-[#FBBF24]',
    },
    green: {
        badge: 'border-[#A9DDBB] bg-[#E9F8EE] dark:border-[#1F5136] dark:bg-[#12291C]',
        text: 'text-[#166534] dark:text-[#6EE7B7]',
        spinner: '',
    },
    red: {
        badge: 'border-[#F5C2C2] bg-[#FEF0F0] dark:border-[#7A2E2E] dark:bg-[#3A1717]',
        text: 'text-[#B42318] dark:text-[#FCA5A5]',
        spinner: '',
    },
    neutral: {
        badge: 'border-(--ds-border-strong) bg-(--ds-field)',
        text: 'text-(--ds-text-secondary)',
        spinner: '',
    },
};

const shadow =
    'shadow-[0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_-1px_0_rgb(0_0_0/0.35),0_1px_2px_rgb(0_0_0/0.5)]';

export default function JobStatusBadge({ state, phase, progress, className }: { state: string; phase?: string | null; progress?: number | null; className?: string }) {
    const status = jobStatus(state, phase, progress);
    const colours = tones[status.tone];

    // The label shown now, and the one fading out after a change.
    const [shown, setShown] = useState(status.label);
    const [leaving, setLeaving] = useState<string | null>(null);
    if (shown !== status.label) {
        setLeaving(shown);
        setShown(status.label);
    }

    const content = useRef<HTMLSpanElement>(null);
    const [width, setWidth] = useState<number | null>(null);

    // Measure on mount and after each label change (Vue: onMounted + nextTick).
    useIsoLayoutEffect(() => {
        if (content.current) {
            setWidth(content.current.offsetWidth);
        }
    }, [shown]);

    useEffect(() => {
        if (leaving === null) return;
        const previous = leaving;
        const timer = setTimeout(() => {
            setLeaving((current) => (current === previous ? null : current));
        }, 500);
        return () => clearTimeout(timer);
    }, [leaving]);

    return (
        <span
            className={cn(
                'relative inline-flex overflow-hidden rounded-[7px] border bg-origin-border transition-[width,background-color,border-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                colours.badge,
                shadow,
                status.busy && 'installing-badge',
                className,
            )}
            style={width === null ? undefined : { width: `${width + 2}px` }}
            role="status"
        >
            <span ref={content} className="flex shrink-0 items-center gap-1.5 py-0.75 pr-2.25 pl-2 whitespace-nowrap">
                <span className="relative size-2.5 shrink-0" aria-hidden="true">
                    <span
                        className={cn(
                            'absolute inset-0 animate-spin rounded-full border-[1.5px] transition-[opacity,filter,scale] duration-500 ease-out motion-reduce:animate-none motion-reduce:transition-none',
                            status.busy ? 'scale-100 opacity-100 blur-none' : 'scale-50 opacity-0 blur-[2px]',
                            status.busy ? colours.spinner : tones.amber.spinner,
                        )}
                    />
                    {status.tone === 'green' ? (
                        <Check className={cn('mi-pop absolute -inset-px size-3', colours.text)} strokeWidth={3} />
                    ) : status.tone === 'red' || status.tone === 'neutral' ? (
                        <X className={cn('mi-pop absolute -inset-px size-3', colours.text)} strokeWidth={3} />
                    ) : null}
                </span>

                <span className="relative">
                    <span
                        key={shown}
                        className={cn(
                            'block text-xs/4 font-medium tabular-nums transition-[opacity,filter,translate] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                            colours.text,
                        )}
                    >
                        {shown}
                    </span>
                    {leaving ? (
                        <span
                            key={`leaving-${leaving}`}
                            className={cn('badge-label-leave absolute top-0 left-0 block text-xs/4 font-medium whitespace-nowrap', colours.text)}
                            aria-hidden="true"
                        >
                            {leaving}
                        </span>
                    ) : null}
                </span>
            </span>
        </span>
    );
}
