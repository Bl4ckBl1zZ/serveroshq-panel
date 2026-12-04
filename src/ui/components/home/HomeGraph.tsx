/** resources/js/components/home/HomeGraph.vue */
import type { ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export type GraphChip = {
    key: string | number;
    label: string;
    icon?: FilledIconName;
    logo?: string | null;
    href?: string;
};

const HEIGHT = 150;
const CHIP = 36;
const RADIUS = 6;

function gap(count: number): number {
    return count >= 3 ? 9 : 14;
}

function centers(count: number): number[] {
    const step = CHIP + gap(count);

    return Array.from({ length: count }, (_, index) => HEIGHT / 2 + (index - (count - 1) / 2) * step);
}

function bracket(width: number, count: number, fromCenter: boolean): string[] {
    const mid = HEIGHT / 2 + 0.5;
    const half = width / 2;

    return centers(count).map((raw) => {
        const y = raw + 0.5;
        if (Math.abs(y - mid) < 0.5) {
            return `M0 ${mid}H${width}`;
        }
        const [y0, y1] = fromCenter ? [mid, y] : [y, mid];
        const dir = Math.sign(y1 - y0);
        const r = Math.min(RADIUS, Math.abs(y1 - y0) / 2, half);

        return [`M0 ${y0}`, `H${half - r}`, `Q${half} ${y0} ${half} ${y0 + dir * r}`, `V${y1 - dir * r}`, `Q${half} ${y1} ${half + r} ${y1}`, `H${width}`].join('');
    });
}

const dots = {
    red: 'bg-status-down',
    amber: 'bg-[#f5a833]',
};

const chipClass =
    'flex h-9 shrink-0 items-center gap-[7.92px] rounded-[7.92px] border-[1.446px] border-black/10 bg-linear-to-b from-white to-[#f3f3f3] px-[10.56px] text-[11.22px]/[1.5] font-medium tracking-[-0.01em] text-[#4a4a4a] shadow-[inset_0_1.427px_8.559px_rgb(255_255_255/0.1)] dark:border-white/10 dark:from-[#1e1e1e] dark:to-[#0e1213] dark:text-[#b0b0b0]';

/** `<component :is="chip.href ? Link : 'span'">` */
function ChipTag({ href, className, children }: { href?: string; className: string; children: ReactNode }) {
    return href ? (
        <Link href={href} className={className} tabIndex={-1}>
            {children}
        </Link>
    ) : (
        <span className={className} tabIndex={-1}>
            {children}
        </span>
    );
}

function ChipContent({ chip }: { chip: GraphChip }) {
    return (
        <>
            {chip.logo ? <BrandLogo name={chip.logo} size={14} /> : chip.icon ? <FilledIcon name={chip.icon} size={15} /> : null}
            {chip.label}
        </>
    );
}

export default function HomeGraph({
    left = [],
    right = [],
    center,
    leftGap = 24,
    rightGap = 40,
    label,
}: {
    left?: GraphChip[];
    right?: GraphChip[];
    center: GraphChip & { dot?: 'red' | 'amber' | null };
    leftGap?: number;
    rightGap?: number;
    label: string;
}) {
    const leftPaths = bracket(leftGap, left.length, false);
    const rightPaths = bracket(rightGap, right.length, true);

    return (
        <div className="relative mx-auto flex h-[150px] min-w-[363px] items-center justify-center overflow-hidden rounded-[8px] px-[22px]" role="img" aria-label={label}>
            <div
                className="absolute inset-0 [background-image:linear-gradient(to_right,rgb(0_0_0/0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgb(0_0_0/0.035)_1px,transparent_1px)] [mask-image:radial-gradient(242px_79px_at_50%_50%,#000_0%,rgb(0_0_0/0.6)_55%,transparent_100%)] [background-size:22px_22px] [background-position:5.5px_9px] dark:[background-image:linear-gradient(to_right,rgb(255_255_255/0.025)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.025)_1px,transparent_1px)]"
                aria-hidden="true"
            />
            <div className="relative flex items-center" aria-hidden="true">
                {left.length ? (
                    <>
                        <div className="flex flex-col" style={{ gap: `${gap(left.length)}px` }}>
                            {left.map((chip) => (
                                <div key={chip.key} className="flex items-center">
                                    <ChipTag href={chip.href} className={chipClass}>
                                        <ChipContent chip={chip} />
                                    </ChipTag>
                                    <span className="h-px min-w-0 grow bg-[#d4d4d4] dark:bg-[#3a3a3a]" />
                                </div>
                            ))}
                        </div>
                        <svg width={leftGap} height={HEIGHT} className="shrink-0 overflow-visible stroke-[#d4d4d4] dark:stroke-[#3a3a3a]" fill="none">
                            {leftPaths.map((d, index) => (
                                <path key={index} d={d} />
                            ))}
                        </svg>
                    </>
                ) : null}

                <div className="shrink-0 rounded-[14.676px] bg-[#ececec] p-[11px] shadow-[0_0_0_7.338px_rgb(0_0_0/0.04),inset_0_0_2.446px_rgb(0_0_0/0.12)] dark:bg-[#101010] dark:shadow-[0_0_0_7.338px_rgb(0_0_0/0.25),inset_0_0_2.446px_rgb(255_255_255/0.25)]">
                    <ChipTag
                        href={center.href}
                        className="flex h-10 min-w-[94px] items-center justify-center gap-[6px] rounded-[7.92px] border-[1.32px] border-white/45 bg-linear-to-b from-[#343434] to-[#5c5c5c] px-[9px] text-[11.22px]/[1.5] font-medium tracking-[-0.01em] text-white shadow-[inset_0_13.71px_82.258px_rgb(255_255_255/0.1)]"
                    >
                        <ChipContent chip={center} />
                        {center.dot ? <span className={cn('size-1.5 shrink-0 rounded-full', dots[center.dot])} /> : null}
                    </ChipTag>
                </div>

                {right.length ? (
                    <>
                        <svg width={rightGap} height={HEIGHT} className="shrink-0 overflow-visible stroke-[#d4d4d4] dark:stroke-[#3a3a3a]" fill="none">
                            {rightPaths.map((d, index) => (
                                <path key={index} d={d} />
                            ))}
                        </svg>
                        <div className="flex flex-col items-start" style={{ gap: `${gap(right.length)}px` }}>
                            {right.map((chip) => (
                                <ChipTag key={chip.key} href={chip.href} className={chipClass}>
                                    <ChipContent chip={chip} />
                                </ChipTag>
                            ))}
                        </div>
                    </>
                ) : null}
            </div>
        </div>
    );
}
