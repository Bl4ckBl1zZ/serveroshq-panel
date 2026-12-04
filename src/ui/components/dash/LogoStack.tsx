/** resources/js/components/dash/LogoStack.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';

export default function LogoStack({ names, max = 3 }: { names: (string | null | undefined)[]; max?: number }) {
    const shown = names.filter(Boolean).slice(0, max) as string[];

    return shown.length ? (
        <span className="flex shrink-0 items-center">
            {shown.map((name, index) => (
                <span
                    key={`${name}-${index}`}
                    className="flex size-[22px] shrink-0 items-center justify-center overflow-clip rounded-full border-[1.5px] border-surface-main bg-[#f0f0f0] not-last:-mr-1.5 dark:bg-[#1f1f1f]"
                    style={{ zIndex: shown.length - index }}
                >
                    <BrandLogo name={name} size={12.8} />
                </span>
            ))}
        </span>
    ) : null;
}
