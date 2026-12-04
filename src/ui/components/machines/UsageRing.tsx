/** resources/js/components/machines/UsageRing.vue */
const RADIUS = 7.56;
const LENGTH = 2 * Math.PI * RADIUS;

export default function UsageRing({ percent, color }: { percent: number | null; color: string }) {
    const share = Math.min(1, Math.max(0, (percent ?? 0) / 100));
    const dash = `${(share * LENGTH).toFixed(2)} ${LENGTH.toFixed(2)}`;

    return (
        <svg viewBox="0 0 18 18" className="size-[18px] shrink-0 -rotate-90" aria-hidden="true">
            <circle cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2.88" className="stroke-[#e4e4e4] dark:stroke-[#2a2a2a]" />
            {percent ? (
                <circle
                    cx="9"
                    cy="9"
                    r={RADIUS}
                    fill="none"
                    strokeWidth="2.88"
                    stroke={color}
                    strokeDasharray={dash}
                    className="transition-[stroke-dasharray] duration-500 motion-reduce:transition-none"
                />
            ) : null}
        </svg>
    );
}
