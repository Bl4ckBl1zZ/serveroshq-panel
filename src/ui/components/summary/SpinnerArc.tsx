/** resources/js/components/summary/SpinnerArc.vue */
import { useId } from 'react';

export default function SpinnerArc({ size = 16 }: { size?: number }) {
    const id = useId();

    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            className="shrink-0 animate-spin [animation-duration:1.1s] motion-reduce:animate-none"
            style={{ width: `${size}px`, height: `${size}px` }}
            aria-hidden="true"
        >
            <defs>
                <linearGradient id={`${id}-arc`} x1="8" y1="0" x2="8" y2="16" gradientUnits="userSpaceOnUse">
                    <stop stopColor="#3b9cff" />
                    <stop offset="1" stopColor="#3b9cff" stopOpacity="0" />
                </linearGradient>
            </defs>
            <circle cx="8" cy="8" r="6.88" stroke="currentColor" strokeWidth="2.24" className="text-edge-row" />
            <path d="M8 1.12a6.88 6.88 0 0 1 0 13.76" stroke={`url(#${id}-arc)`} strokeWidth="2.24" strokeLinecap="round" />
        </svg>
    );
}
