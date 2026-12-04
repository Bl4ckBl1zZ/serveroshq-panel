/* eslint-disable @next/next/no-img-element -- a person's avatar, as in the Vue component */
/** resources/js/components/dash/DashAvatar.vue */
import { useState } from 'react';
import { getInitials } from '@/ui/composables/useInitials';
import { cn } from '@/ui/lib/utils';

export default function DashAvatar({ src, name, size = 20, className }: { src?: string | null; name?: string | null; size?: number; className?: string }) {
    // The src that failed to load; a new src gets another try (the Vue watch on src).
    const [failedSrc, setFailedSrc] = useState<string | null>(null);

    const image = src && failedSrc !== src ? src : null;

    if (image) {
        return (
            <img
                src={image}
                alt={name ?? ''}
                className={cn('shrink-0 rounded-full object-cover', className)}
                style={{ width: `${size}px`, height: `${size}px` }}
                onError={() => setFailedSrc(image)}
            />
        );
    }

    return (
        <span
            className={cn('flex shrink-0 items-center justify-center overflow-clip rounded-full border-[0.5px] border-edge-strong bg-surface-avatar font-medium text-fg-primary', className)}
            style={{
                width: `${size}px`,
                height: `${size}px`,
                fontSize: `${size >= 28 ? 11 : Math.max(8, Math.round(size * 0.42))}px`,
            }}
            aria-label={name ?? undefined}
            role={name ? 'img' : undefined}
        >
            {getInitials(name ?? '')}
        </span>
    );
}
