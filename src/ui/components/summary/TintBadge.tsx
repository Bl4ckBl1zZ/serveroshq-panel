/** resources/js/components/summary/TintBadge.vue */
import type { ComponentType, CSSProperties } from 'react';
import { cn } from '@/ui/lib/utils';

export type TintTone = 'green' | 'red' | 'blue' | 'amber' | 'grey';

const colours: Record<TintTone, string> = {
    green: 'var(--dash-live)',
    red: 'var(--dash-down)',
    blue: 'var(--dash-deploying)',
    amber: 'var(--dash-pending)',
    grey: 'var(--dash-stopped)',
};

export default function TintBadge({
    tone,
    label,
    icon: Icon,
    spin = false,
}: {
    tone: TintTone;
    label: string;
    icon?: ComponentType<{ className?: string; strokeWidth?: number | string; 'aria-hidden'?: boolean | 'true' }>;
    spin?: boolean;
}) {
    return (
        <span
            className="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-[6px] border border-[color-mix(in_srgb,var(--tint)_17%,transparent)] bg-[color-mix(in_srgb,var(--tint)_12%,transparent)] pr-2 pl-1.5 text-[12px]/4 font-medium tracking-[-0.01em] whitespace-nowrap text-(--tint) shadow-[0_1px_1.5px_rgb(0_0_0/0.4)]"
            style={{ '--tint': colours[tone] } as CSSProperties}
        >
            {Icon ? <Icon className={cn('size-3 shrink-0', spin && 'animate-[spin_3s_linear_infinite] motion-reduce:animate-none')} strokeWidth={2} aria-hidden="true" /> : null}
            {label}
        </span>
    );
}
