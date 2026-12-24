/* eslint-disable @next/next/no-img-element -- a brand's own logo, as in the Vue component */
/** resources/js/components/dash/BrandLogo.vue */
import type { CSSProperties } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { brandMark } from '@/ui/lib/brandLogos';
import { cn } from '@/ui/lib/utils';

export default function BrandLogo({
    name,
    src,
    size = 16,
    fallback = true,
    titled = true,
    className,
}: {
    name?: string | null;
    src?: string | null;
    size?: number;
    fallback?: boolean;
    /** Off where what's around the logo names it (a service's own name), so the brand's title doesn't cover that on hover. */
    titled?: boolean;
    className?: string;
}) {
    const logo = src ? null : brandMark(name);

    if (src) {
        return <img src={src} alt="" className={cn('shrink-0 rounded-[3px] object-contain', className)} style={{ width: `${size}px`, height: `${size}px` }} />;
    }

    if (logo?.kind === 'svg') {
        return (
            <span
                className={cn('inline-flex shrink-0 [&>svg]:size-full', className)}
                style={{ width: `${size}px`, height: `${size}px` }}
                title={titled ? logo.title : undefined}
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: logo.svg }}
            />
        );
    }

    if (logo) {
        return (
            <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                data-brand=""
                className={cn('shrink-0 text-(--logo-light) dark:text-(--logo-dark)', className)}
                style={
                    {
                        width: `${size}px`,
                        height: `${size}px`,
                        '--logo-dark': logo.dark,
                        '--logo-light': logo.light,
                    } as CSSProperties
                }
                aria-hidden="true"
            >
                {titled ? <title>{logo.title}</title> : null}
                <path d={logo.path} />
            </svg>
        );
    }

    return fallback ? <FilledIcon name="package-fill" size={size} className={cn('text-fg-muted', className)} /> : null;
}
