import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function DashTab({
    label,
    icon,
    active = false,
    href,
    suffix,
    onClick,
    className,
    ...rest
}: Omit<ComponentProps<'button'>, 'onClick' | 'className' | 'children'> & {
    label: string;
    icon?: FilledIconName;
    active?: boolean;
    href?: string;
    suffix?: ReactNode;
    onClick?: (event: MouseEvent<Element>) => void;
    className?: string;
}) {
    // The new dashboard marks the open tab with a soft pill alone, like the sidebar.
    const { isNew } = useDashboardDesign();

    const rootClass = cn('group relative flex h-11 shrink-0 cursor-pointer flex-col items-center justify-center focus-visible:outline-none', className);
    const content = (
        <>
            <span
                className={cn(
                    'flex h-7.5 items-center gap-[7px] rounded-[7px] pr-[11px] pl-2.5 text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 group-focus-visible:outline-2 group-focus-visible:outline-(--ds-ring)',
                    active ? (isNew ? 'bg-black/[0.055] text-fg-primary dark:bg-white/[0.075]' : 'border-[0.5px] border-edge-control bg-surface-raised text-fg-primary') : 'text-fg-tertiary group-hover:text-fg-secondary',
                )}
            >
                {icon ? <FilledIcon name={icon} /> : null}
                {label}
                {suffix}
            </span>
            {active && !isNew ? <span className="absolute right-[-1px] bottom-0 left-1.5 h-0.5 rounded-[1px] bg-(--dash-underline)" aria-hidden="true" /> : null}
        </>
    );

    return href ? (
        <Link href={href} prefetch className={rootClass} aria-current={active ? 'page' : undefined} onClick={(event: MouseEvent<Element>) => onClick?.(event)}>
            {content}
        </Link>
    ) : (
        // The rest goes on the button, so it works as a Radix `asChild` trigger (SavedViewTab).
        <button type="button" {...rest} className={rootClass} aria-current={active ? 'page' : undefined} onClick={(event) => onClick?.(event)}>
            {content}
        </button>
    );
}
