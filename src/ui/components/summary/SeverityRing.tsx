/** resources/js/components/summary/SeverityRing.vue */
const RADIUS = 7.56;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function SeverityRing({ value, colour }: { value: number; colour: string }) {
    const share = Math.min(1, Math.max(0, value));
    const dash = `${(share * CIRCUMFERENCE).toFixed(3)} ${CIRCUMFERENCE.toFixed(3)}`;

    return (
        <svg viewBox="0 0 18 18" fill="none" className="size-[18px] shrink-0" aria-hidden="true">
            <circle cx="9" cy="9" r={RADIUS} stroke="currentColor" strokeWidth="2.88" className="text-[#e6e6e6] dark:text-[#2a2a2a]" />
            {value > 0 ? <circle cx="9" cy="9" r={RADIUS} stroke={colour} strokeWidth="2.88" strokeDasharray={dash} transform="rotate(-90 9 9)" /> : null}
        </svg>
    );
}
