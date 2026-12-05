'use client';

/** resources/js/components/workspace/NotchToaster.vue: shows the toast from @/ui/lib/toast. */
import { LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { useWatch } from '@/ui/lib/hooks';
import { SolarCircleAlert as CircleAlert, SolarCircleCheck as CircleCheck, SolarInfo as Info, SolarTriangleAlert as TriangleAlert } from '@/ui/lib/solarIcons';
import { toast, useCurrentToast } from '@/ui/lib/toast';
import type { ToastType } from '@/ui/lib/toast';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';

type Icon = ComponentType<{ className?: string; strokeWidth?: number | string; 'aria-hidden'?: boolean | 'true' | 'false' }>;

const icons: Record<ToastType, Icon | null> = {
    default: null,
    success: CircleCheck,
    error: CircleAlert,
    warning: TriangleAlert,
    info: Info,
    loading: LoaderCircle,
};

export default function NotchToaster() {
    const shown = useCurrentToast();

    const content = useRef<HTMLDivElement | null>(null);
    const [width, setWidth] = useState<number | null>(null);
    const observer = useRef<ResizeObserver | undefined>(undefined);

    const observe = useCallback((): void => {
        observer.current?.disconnect();
        if (!content.current || !('ResizeObserver' in window)) return;
        observer.current = new ResizeObserver(([entry]) => {
            setWidth(entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width);
        });
        observer.current.observe(content.current);
    }, []);

    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const left = useRef(0);
    const started = useRef(0);
    const hovering = useRef(false);
    const latest = useRef(shown);

    useEffect(() => {
        latest.current = shown;
    });

    const stop = useCallback((): void => {
        clearTimeout(timer.current);
        timer.current = undefined;
    }, []);

    const start = useCallback(
        (ms: number): void => {
            stop();
            if (!Number.isFinite(ms)) return;
            left.current = ms;
            started.current = Date.now();
            const id = latest.current?.id;
            timer.current = setTimeout(() => toast.dismiss(id), ms);
        },
        [stop],
    );

    useWatch(shown?.version, () => {
        if (!shown) {
            stop();
            setWidth(null);
            // The toast can unmount under the cursor, which fires no mouseleave.
            hovering.current = false;
            return;
        }
        if (!hovering.current) start(shown.duration);
        else left.current = shown.duration;
    });

    function enter(): void {
        hovering.current = true;
        if (timer.current) {
            left.current -= Date.now() - started.current;
            stop();
        }
    }

    function leave(): void {
        hovering.current = false;
        if (shown && Number.isFinite(shown.duration)) {
            start(Math.max(left.current, 1200));
        }
    }

    function act(): void {
        hovering.current = false;
        shown?.action?.onClick();
        toast.dismiss(shown?.id);
    }

    useEffect(() => {
        if (latest.current) start(latest.current.duration);
    }, [start]);

    useEffect(() => {
        observe();
        return () => {
            observer.current?.disconnect();
            stop();
        };
    }, [observe, stop]);

    const ShownIcon = shown ? icons[shown.type] : null;

    return (
        <div className="notch-dock pointer-events-none fixed inset-x-0 top-0 z-[100] flex justify-center">
            <Transition name="notch" onAfterEnter={observe}>
                {shown ? (
                    <div
                        className="notch pointer-events-auto relative font-ui"
                        role={shown.type === 'error' ? 'alert' : 'status'}
                        aria-live={shown.type === 'error' ? 'assertive' : 'polite'}
                        onMouseEnter={enter}
                        onMouseLeave={leave}
                    >
                        <div className="overflow-hidden transition-[width] duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none" style={width === null ? undefined : { width: `${width}px` }}>
                            <div ref={content} className="flex w-max max-w-[min(560px,calc(100vw-48px))] items-center gap-2.5 px-5 py-2.5">
                                <Transition name="notch-swap">
                                    <div key={shown.version} className="flex min-w-0 items-center gap-2.5">
                                        {ShownIcon ? <ShownIcon className={cn('size-4 shrink-0', `notch-${shown.type}`, shown.type === 'loading' && 'animate-spin')} strokeWidth={2} aria-hidden="true" /> : null}
                                        <div className="flex min-w-0 flex-col">
                                            <p className="text-[14px]/5 font-medium tracking-[-0.01em]">{shown.title}</p>
                                            {shown.description ? <p className="notch-muted text-[12.5px]/4.5">{shown.description}</p> : null}
                                        </div>
                                        {shown.action ? (
                                            <button type="button" className="notch-action ml-2 h-7 shrink-0 cursor-pointer rounded-full px-3 text-[13px]/5 font-medium" onClick={act}>
                                                {shown.action.label}
                                            </button>
                                        ) : null}
                                    </div>
                                </Transition>
                            </div>
                        </div>
                    </div>
                ) : null}
            </Transition>
        </div>
    );
}
