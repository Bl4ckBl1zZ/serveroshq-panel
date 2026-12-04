import { CircleCheck, CircleDashed, CirclePause, CircleX, TriangleAlert } from 'lucide-react';
import type { CSSProperties } from 'react';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export type DashStatus = 'live' | 'deploying' | 'pending' | 'down' | 'stopped';

const look = {
    live: { icon: CircleCheck, colour: 'var(--dash-live)', text: 'Live' },
    deploying: { icon: CircleDashed, colour: 'var(--dash-deploying)', text: 'Deploying' },
    pending: { icon: TriangleAlert, colour: 'var(--dash-pending)', text: 'Pending' },
    down: { icon: CircleX, colour: 'var(--dash-down)', text: 'Down' },
    stopped: { icon: CirclePause, colour: 'var(--dash-stopped)', text: 'Stopped' },
} as const;

export default function StatusBadge({ status, label, className }: { status: DashStatus; label?: string; className?: string }) {
    const current = look[status];
    const Icon = current.icon;

    return (
        <span
            className={cn(
                'inline-flex h-6 shrink-0 items-center gap-[5px] rounded-[7px] border border-[color-mix(in_srgb,var(--badge)_16%,transparent)] bg-[color-mix(in_srgb,var(--badge)_12%,transparent)] pr-2 pl-1.5 text-[12.5px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-(--badge) shadow-badge',
                className,
            )}
            style={{ '--badge': current.colour } as CSSProperties}
        >
            <Icon
                className={cn('size-3.5 shrink-0', status === 'deploying' && 'animate-[spin_4s_linear_infinite] motion-reduce:animate-none')}
                strokeWidth={2.3}
                aria-hidden="true"
            />
            {label ?? trans(current.text)}
        </span>
    );
}
