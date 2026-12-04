/** resources/js/components/workspace/ThemeSplitPreview.vue */
import { useEffect, useRef, useState } from 'react';
import ThemePreview from '@/ui/components/workspace/ThemePreview';
import { cn } from '@/ui/lib/utils';

const WIDTH = 240;

// Light mode on the left, dark on the right. Drawn at one size and scaled,
// so a large preview looks like a small one, only bigger.
export default function ThemeSplitPreview({ light, dark, className }: { light: Record<string, string>; dark: Record<string, string>; className?: string }) {
    const frame = useRef<HTMLSpanElement>(null);
    const [zoom, setZoom] = useState(1);

    useEffect(() => {
        if (!frame.current) return;
        const observer = new ResizeObserver(([entry]) => {
            setZoom(entry.contentRect.width / WIDTH);
        });
        observer.observe(frame.current);

        return () => observer.disconnect();
    }, []);

    return (
        <span ref={frame} aria-hidden="true" className={cn('relative block aspect-[16/10] overflow-hidden', className)}>
            <span className="absolute top-0 left-0 block" style={{ width: `${WIDTH}px`, height: `${WIDTH / 1.6}px`, zoom }}>
                <ThemePreview className="absolute inset-0" colours={light} />
                <ThemePreview className="absolute inset-0 [clip-path:polygon(62%_0,100%_0,100%_100%,38%_100%)]" colours={dark} />
            </span>
        </span>
    );
}
