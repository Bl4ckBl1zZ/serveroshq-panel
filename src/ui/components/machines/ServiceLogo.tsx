/* eslint-disable @next/next/no-img-element -- a service's own icon, as in the Vue component */
import { trans } from '@/ui/lib/i18n';
import { serviceBrand, serviceBrandColour } from '@/ui/lib/serviceBrand';
import { SolarBox as Box } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export default function ServiceLogo({
    name,
    kind,
    image,
    iconUrl,
    className,
}: {
    name: string;
    kind?: string;
    serviceKey?: string;
    image?: string | null;
    iconUrl?: string | null;
    className?: string;
}) {
    const brand = serviceBrand(name, image);
    const colour = serviceBrandColour(brand);

    return (
        <span
            className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-(--ds-border-strong) bg-(--ds-surface)', className)}
            title={brand?.title ?? (kind || trans('Service'))}
            aria-hidden="true"
        >
            {iconUrl ? (
                <img src={iconUrl} alt="" className="size-full rounded-[inherit] object-cover" />
            ) : brand ? (
                <svg viewBox="0 0 24 24" className={cn('size-5', !colour && 'text-(--ds-text)')} style={colour ? { color: colour } : undefined} fill="currentColor">
                    <path d={brand.path} />
                </svg>
            ) : (
                <Box className="size-4.5 text-(--ds-text-muted)" strokeWidth={1.6} />
            )}
        </span>
    );
}
