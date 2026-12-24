/** resources/js/components/dash/LogoStack.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import IconTip from '@/ui/components/workspace/IconTip';

const circle = 'flex size-[22px] shrink-0 items-center justify-center overflow-clip rounded-full border-[1.5px] border-surface-main bg-[#f0f0f0] not-last:-mr-1.5 dark:bg-[#1f1f1f]';

// `names` pick the logos. `titles`, in the same order, are what each one is (a service's own name),
// shown on hover; without them a logo's hover is its brand's name.
export default function LogoStack({
    names,
    icons,
    titles,
    max = 3,
}: {
    names: (string | null | undefined)[];
    icons?: (string | null)[];
    titles?: (string | null | undefined)[];
    max?: number;
}) {
    const shown = names
        .map((name, i) => ({ name, icon: icons?.[i], title: titles?.[i] }))
        .filter(({ name, icon }) => name || icon)
        .slice(0, max);

    return shown.length ? (
        <span className="flex shrink-0 items-center">
            {shown.map(({ name, icon, title }, index) => {
                const key = `${name}-${index}`;
                const logo = (
                    <span key={key} className={circle} style={{ zIndex: shown.length - index }}>
                        <BrandLogo name={name} src={icon} size={12.8} titled={!title} />
                    </span>
                );

                return title ? (
                    <IconTip key={key} label={title} side="top">
                        {logo}
                    </IconTip>
                ) : (
                    logo
                );
            })}
        </span>
    ) : null;
}
