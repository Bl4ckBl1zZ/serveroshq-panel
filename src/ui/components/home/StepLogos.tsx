/** resources/js/components/home/StepLogos.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import { brandLogos, brandMark } from '@/ui/lib/brandLogos';
import { cn } from '@/ui/lib/utils';

type Logo = { name: string; icon: string | null };

const designMarks = new Set<unknown>(Object.values(brandLogos));

export default function StepLogos({ logos, max = 4, className }: { logos: Logo[]; max?: number; className?: string }) {
    const seen = new Set<string>();
    const shown = logos
        .map((logo, index) => {
            const mark = logo.icon ? null : brandMark(logo.name);

            return {
                logo,
                key: logo.icon ?? mark?.title ?? null,
                rank: logo.icon || designMarks.has(mark) ? 0 : 1,
                index,
            };
        })
        .filter((entry) => entry.key !== null)
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .filter((entry) => {
            if (seen.has(entry.key as string)) return false;
            seen.add(entry.key as string);

            return true;
        })
        .slice(0, max)
        .map((entry) => entry.logo);

    if (!shown.length) return null;

    return (
        <span className={cn('isolate flex shrink-0 items-center', className)}>
            {shown.map((logo, index) => (
                <span
                    key={`${logo.name}-${index}`}
                    className="flex size-6 shrink-0 items-center justify-center overflow-clip rounded-full border-2 border-surface-card bg-[#ededed] not-last:-mr-1 dark:bg-[#292929]"
                    style={{ zIndex: shown.length - index }}
                    title={logo.name}
                >
                    <BrandLogo name={logo.name} src={logo.icon} size={14} />
                </span>
            ))}
        </span>
    );
}
