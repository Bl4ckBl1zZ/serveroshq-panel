import BrandLogo from '@/ui/components/dash/BrandLogo';

type Logo = { key: string; name: string; src?: string | null };

export default function MachineLogoStack({ logos, max = 2 }: { logos: Logo[]; max?: number }) {
    const shown = logos.slice(0, max);
    const more = Math.max(0, logos.length - max);

    return logos.length ? (
        <span className="flex items-center gap-1.5">
            <span className="flex shrink-0 items-center">
                {shown.map((logo, index) => (
                    <span
                        key={logo.key}
                        className="flex size-5 shrink-0 items-center justify-center overflow-clip rounded-full border-[1.5px] border-surface-main bg-[#f0f0f0] not-last:-mr-[5px] dark:bg-[#202020]"
                        style={{ zIndex: shown.length - index }}
                        title={logo.name}
                    >
                        <BrandLogo name={logo.name} src={logo.src} size={12} />
                    </span>
                ))}
            </span>
            {more ? <span className="text-[12px]/4 text-fg-muted tabular-nums">+{more}</span> : null}
        </span>
    ) : (
        <span className="text-fg-faint">–</span>
    );
}
