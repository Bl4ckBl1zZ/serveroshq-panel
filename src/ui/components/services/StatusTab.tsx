/** resources/js/components/services/StatusTab.vue */
import type { MouseEvent } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import managedFill from '@/ui/components/services/icons/managed-fill.svg';
import runningFill from '@/ui/components/services/icons/running-fill.svg';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { cn } from '@/ui/lib/utils';

export type StatusTabIcon = FilledIconName | 'managed-fill' | 'running-fill';

const local: Record<string, string> = {
    'managed-fill': managedFill,
    'running-fill': runningFill,
};

export default function StatusTab({
    label,
    icon,
    count,
    active = false,
    onClick,
}: {
    label: string;
    icon: StatusTabIcon;
    count: number;
    active?: boolean;
    onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
    // The new dashboard marks the open tab with a soft pill alone, like the sidebar.
    const { isNew } = useDashboardDesign();

    const raw = local[icon] ?? null;

    return (
        <button
            type="button"
            className="group relative flex h-11 shrink-0 cursor-pointer flex-col items-center justify-center focus-visible:outline-none"
            aria-pressed={active}
            onClick={(event) => onClick?.(event)}
        >
            <span
                className={cn(
                    'flex h-7.5 items-center gap-[7px] rounded-[7px] pr-[11px] pl-2.5 text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 group-focus-visible:outline-2 group-focus-visible:outline-(--ds-ring)',
                    active ? (isNew ? 'bg-black/[0.055] text-fg-primary dark:bg-white/[0.075]' : 'border-[0.5px] border-edge-control bg-surface-raised text-fg-primary') : 'text-fg-tertiary group-hover:text-fg-secondary',
                )}
            >
                {raw ? (
                    <span className="inline-flex size-4 shrink-0 [&>svg]:size-full" aria-hidden="true" dangerouslySetInnerHTML={{ __html: raw }} />
                ) : (
                    <FilledIcon name={icon as FilledIconName} />
                )}
                <span>
                    {label} <span className="text-fg-faint tabular-nums dark:text-[#6b6b6b]">{count}</span>
                </span>
            </span>
            {active && !isNew ? <span className="absolute right-[-1px] bottom-0 left-1.5 h-0.5 rounded-[1px] bg-(--dash-underline)" aria-hidden="true" /> : null}
        </button>
    );
}
