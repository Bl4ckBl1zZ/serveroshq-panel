/** resources/js/components/workspace/MorphHeight.vue */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function MorphHeight({ children }: { children?: ReactNode }) {
    const inner = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState<number | null>(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        if (!inner.current || !('ResizeObserver' in window)) return;
        const observer = new ResizeObserver(([entry]) => {
            setHeight(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height);
        });
        observer.observe(inner.current);
        const frame = requestAnimationFrame(() => setReady(true));

        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
        };
    }, []);

    return (
        <div
            className={cn('-m-1 overflow-hidden', ready && 'transition-[height] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none')}
            style={height === null ? undefined : { height: `${height}px` }}
        >
            <div ref={inner} className="p-1">
                {children}
            </div>
        </div>
    );
}
