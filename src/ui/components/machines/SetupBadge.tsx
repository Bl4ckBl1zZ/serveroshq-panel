/** resources/js/components/machines/SetupBadge.vue */
import { Check } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { SolarTriangleAlert as TriangleAlert } from '@/ui/lib/solarIcons';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';

type Stage = 'connecting' | 'discovering' | 'securing';
type Shown = Stage | 'done';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const order: Shown[] = ['connecting', 'discovering', 'securing', 'done'];
const HOLD_MS = 2600;
const DONE_MS = 4200;

const tones = {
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
};

const shadow =
    'shadow-[0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_-1px_0_rgb(0_0_0/0.35),0_1px_2px_rgb(0_0_0/0.5)]';

/** emit('finished') → onFinished. */
export default function SetupBadge({ stage, findings, onFinished }: { stage: Stage | null; findings?: number | null; onFinished?: () => void }) {
    const target: Shown = stage ?? 'done';
    const [shown, setShown] = useState<Shown>(stage ?? 'connecting');

    const finished = useEffectEvent(() => onFinished?.());

    // Vue's step(): walk one stage at a time towards the target, holding each.
    useEffect(() => {
        const at = order.indexOf(shown);
        const goal = order.indexOf(target);

        if (at < goal) {
            const timer = setTimeout(() => setShown(order[at + 1]), HOLD_MS);
            return () => clearTimeout(timer);
        }
        if (shown === 'done') {
            const timer = setTimeout(() => finished(), DONE_MS);
            return () => clearTimeout(timer);
        }
    }, [shown, target]);

    const labels: Record<Shown, string> = {
        connecting: trans('Connecting'),
        discovering: trans('Discovering'),
        securing: trans('Securing'),
        done: trans('Done'),
    };

    const issues = shown === 'done' ? (findings ?? 0) : 0;
    const label = issues ? trans(':issues to look at', { issues: String(issues) }) : labels[shown];

    const tone = shown === 'done' ? (issues ? tones.amber : tones.green) : shown === 'securing' ? tones.amber : tones.blue;

    const content = useRef<HTMLSpanElement>(null);
    const [width, setWidth] = useState<number | null>(null);

    // Measure on mount and after each stage (Vue: onMounted + nextTick).
    useIsoLayoutEffect(() => {
        if (content.current) {
            setWidth(content.current.offsetWidth);
        }
    }, [shown]);

    return (
        <span
            className={cn(
                'relative inline-flex overflow-hidden rounded-[7px] border bg-origin-border transition-[width,background-color,border-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                tone.badge,
                shadow,
                shown !== 'done' && 'installing-badge',
            )}
            style={width === null ? undefined : { width: `${width + 2}px` }}
            role="status"
            aria-label={trans('Setup: :label', { label: String(label) })}
        >
            <span ref={content} className="flex shrink-0 items-center gap-1.5 py-0.75 pr-2.25 pl-2 whitespace-nowrap">
                <span className="relative size-2.5 shrink-0" aria-hidden="true">
                    {shown !== 'done' ? (
                        <span className={cn('absolute inset-0 animate-spin rounded-full border-[1.5px] motion-reduce:animate-none', tone.spinner)} />
                    ) : issues ? (
                        <TriangleAlert className={cn('mi-pop absolute -inset-px size-3', tone.text)} strokeWidth={2.5} />
                    ) : (
                        <Check className={cn('mi-pop absolute -inset-px size-3', tone.text)} strokeWidth={3} />
                    )}
                </span>
                <Transition name="ds-step" mode="out-in">
                    <span key={label} className={cn('block text-xs/4 font-medium', tone.text)}>
                        {label}
                    </span>
                </Transition>
            </span>
        </span>
    );
}
