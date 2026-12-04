/** resources/js/components/machines/InstallingBadge.vue */
import { Check } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Stage = 'installing' | 'setting-up' | 'done';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const stageColours: Record<Stage, { hold: number; badge: string; text: string; spinner: string }> = {
    installing: {
        hold: 2600,
        badge: 'border-[#6B5220] bg-[#3A2C12]',
        text: 'text-[#FCD34D]',
        spinner: 'border-[#FBBF24]/25 border-t-[#FBBF24]',
    },
    'setting-up': {
        hold: 2600,
        badge: 'border-[#2F4C80] bg-[#1B2A45]',
        text: 'text-[#93BBFD]',
        spinner: 'border-[#60A5FA]/25 border-t-[#60A5FA]',
    },
    done: {
        hold: 2200,
        badge: 'border-[#1F5136] bg-[#12291C]',
        text: 'text-[#6EE7B7]',
        spinner: '',
    },
};

const themedStages: Record<Stage, { badge: string; text: string; spinner: string }> = {
    installing: {
        badge: 'border-[#F3D58F] bg-[#FEF6E0] dark:border-[#6B5220] dark:bg-[#3A2C12]',
        text: 'text-[#92400E] dark:text-[#FCD34D]',
        spinner: 'border-[#D97706]/25 border-t-[#D97706] dark:border-[#FBBF24]/25 dark:border-t-[#FBBF24]',
    },
    'setting-up': {
        badge: 'border-[#C3D5FB] bg-[#EEF4FF] dark:border-[#2F4C80] dark:bg-[#1B2A45]',
        text: 'text-[#1A4FBF] dark:text-[#93BBFD]',
        spinner: 'border-[#1F5FE0]/25 border-t-[#1F5FE0] dark:border-[#60A5FA]/25 dark:border-t-[#60A5FA]',
    },
    done: {
        badge: 'border-[#A9DDBB] bg-[#E9F8EE] dark:border-[#1F5136] dark:bg-[#12291C]',
        text: 'text-[#166534] dark:text-[#6EE7B7]',
        spinner: '',
    },
};

const landingShadow = 'shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_-1px_0_rgb(0_0_0/0.35),0_1px_2px_rgb(0_0_0/0.5)]';
const themedShadow =
    'shadow-[0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_-1px_0_rgb(0_0_0/0.35),0_1px_2px_rgb(0_0_0/0.5)]';

const order: Stage[] = ['installing', 'setting-up', 'done'];

export default function InstallingBadge({ cycle = false, themed = false }: { cycle?: boolean; themed?: boolean }) {
    const labels: Record<Stage, string> = {
        installing: trans('Installing'),
        'setting-up': trans('Setting up'),
        done: trans('Done'),
    };

    function colours(key: Stage): { badge: string; text: string; spinner: string } {
        return themed ? themedStages[key] : stageColours[key];
    }

    const [stage, setStage] = useState<Stage>('installing');
    // Whether it cycles is decided once, on mount (Vue's onMounted).
    const [cycling, setCycling] = useState(false);

    useEffect(() => {
        if (cycle && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const timer = setTimeout(() => setCycling(true), 0);
            return () => clearTimeout(timer);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!cycling) return;
        const timer = setTimeout(() => setStage((current) => order[(order.indexOf(current) + 1) % order.length]), stageColours[stage].hold);
        return () => clearTimeout(timer);
    }, [cycling, stage]);

    const content = useRef<HTMLSpanElement>(null);
    const [width, setWidth] = useState<number | null>(null);

    useIsoLayoutEffect(() => {
        if (content.current) {
            setWidth(content.current.offsetWidth);
        }
    }, [stage]);

    return (
        <span
            className={cn(
                'relative inline-flex overflow-hidden rounded-[7px] border bg-origin-border transition-[width,background-color,border-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                colours(stage).badge,
                themed ? themedShadow : landingShadow,
                stage !== 'done' && 'installing-badge',
            )}
            style={width === null ? undefined : { width: `${width + 2}px` }}
            role="status"
        >
            <span ref={content} className="flex shrink-0 items-center gap-1.5 py-0.75 pr-2.25 pl-2 whitespace-nowrap">
                <span className="relative size-2.5 shrink-0" aria-hidden="true">
                    <span
                        className={cn(
                            'absolute inset-0 animate-spin rounded-full border-[1.5px] transition-[opacity,filter,scale,border-color] duration-500 ease-out motion-reduce:animate-none motion-reduce:transition-none',
                            stage === 'done' ? 'scale-50 opacity-0 blur-[2px]' : 'scale-100 opacity-100 blur-none',
                            stage === 'done' ? colours('setting-up').spinner : colours(stage).spinner,
                        )}
                    />
                    <Check
                        className={cn(
                            'absolute -inset-px size-3 transition-[opacity,filter,scale] duration-500 ease-out motion-reduce:transition-none',
                            colours('done').text,
                            stage === 'done' ? 'scale-100 opacity-100 blur-none' : 'scale-50 opacity-0 blur-[2px]',
                        )}
                        strokeWidth={3}
                    />
                </span>

                <span className="relative">
                    {order.map((key) => (
                        <span
                            key={key}
                            className={cn(
                                'block text-xs/4 font-medium transition-[opacity,filter,translate] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                                colours(key).text,
                                key === stage ? 'relative translate-y-0 opacity-100 blur-none' : 'absolute top-0 left-0 translate-y-0.5 opacity-0 blur-[3px]',
                            )}
                            aria-hidden={key !== stage}
                        >
                            {labels[key]}
                        </span>
                    ))}
                </span>
            </span>
        </span>
    );
}
