/** resources/js/components/machines/ProviderName.vue */
import { useIsDark } from '@/ui/composables/useAppearance';
import { trans } from '@/ui/lib/i18n';
import { providerBrand } from '@/ui/lib/providerBrand';
import { cn } from '@/ui/lib/utils';

export default function ProviderName({ name, logoOnly = false }: { name: string | null | undefined; logoOnly?: boolean }) {
    const brand = providerBrand(name);
    const isDark = useIsDark();

    const colour = (() => {
        const hex = brand?.hex;
        if (!hex) return undefined;
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return isDark && luminance < 0.2 ? undefined : `#${hex}`;
    })();

    return (
        <span className="inline-flex min-w-0 items-center gap-2">
            {brand ? (
                <svg viewBox="0 0 24 24" className={cn('shrink-0', logoOnly ? 'size-4' : 'size-3.5')} style={colour ? { color: colour } : undefined} fill="currentColor" aria-hidden="true">
                    <path d={brand.path} />
                </svg>
            ) : null}
            <span className={logoOnly && brand ? 'sr-only' : 'truncate'}>{name === 'Other' ? trans('Other') : name}</span>
        </span>
    );
}
