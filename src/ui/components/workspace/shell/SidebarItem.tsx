/** resources/js/components/workspace/shell/SidebarItem.vue */
import type { ComponentType, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type IconComponent = ComponentType<{ className?: string; size?: number | string; strokeWidth?: number | string }>;

export default function SidebarItem({
    label,
    icon: Icon,
    href,
    external = false,
    current = false,
    bright = false,
    badge = null,
    group = null,
    collapsed = false,
    expanded = null,
    className,
    onToggle,
    onSelect,
    ...attrs
}: {
    label: string;
    icon: FilledIconName | IconComponent;
    /** Without one the row is a button that calls `onSelect`. */
    href?: string;
    external?: boolean;
    current?: boolean;
    bright?: boolean;
    badge?: number | null;
    group?: 'open' | 'closed' | null;
    collapsed?: boolean;
    /** For a button that opens and closes something. */
    expanded?: boolean | null;
    className?: string;
    onToggle?: () => void;
    onSelect?: () => void;
    'data-test'?: string;
}) {
    const linkClass = cn(
        'flex h-full min-w-0 flex-1 items-center gap-[11px] rounded-[8px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
        collapsed ? 'justify-center px-0' : 'px-2.5',
        !href && 'cursor-pointer text-left',
    );
    const content: ReactNode = (
        <>
            {typeof Icon === 'string' ? (
                <FilledIcon name={Icon} size={18} className={bright ? 'text-fg-primary' : 'text-fg-tertiary'} />
            ) : (
                <Icon className="size-[18px] shrink-0 text-fg-tertiary" strokeWidth={1.6} />
            )}
            {!collapsed ? (
                <span className={cn('min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.01em]', current ? 'font-medium text-fg-primary' : 'text-fg-tertiary transition-colors group-hover/item:text-fg-secondary')}>{label}</span>
            ) : null}
            {badge && !collapsed ? (
                <span
                    className="flex h-[18px] min-w-5 shrink-0 items-center justify-center rounded-[5px] border-[0.5px] border-edge-strong bg-surface-badge px-1 text-[11px]/3.5 font-medium text-fg-secondary tabular-nums"
                    aria-label={trans(':count left', { count: String(badge) })}
                >
                    {badge}
                </span>
            ) : null}
        </>
    );
    const common = {
        className: linkClass,
        'aria-current': href && current ? ('page' as const) : undefined,
        'aria-label': collapsed ? label : undefined,
        title: collapsed ? label : undefined,
    };

    return (
        <div
            {...attrs}
            className={cn(
                'group/item relative flex h-8 w-full shrink-0 items-center rounded-[8px] transition-colors duration-150',
                current ? 'bg-surface-raised' : 'hover:bg-surface-hover has-focus-visible:bg-surface-hover',
                className,
            )}
        >
            {!href ? (
                <button type="button" {...common} aria-expanded={expanded ?? undefined} onClick={() => onSelect?.()}>
                    {content}
                </button>
            ) : external ? (
                <a href={href} target="_blank" rel="noopener" {...common}>
                    {content}
                </a>
            ) : (
                <Link href={href} prefetch cacheFor={['15s', '60s']} {...common}>
                    {content}
                </Link>
            )}
            {group && !collapsed ? (
                <button
                    type="button"
                    className="mr-2 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-fg-tertiary transition-colors hover:bg-surface-raised hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    aria-expanded={group === 'open'}
                    aria-label={group === 'open' ? trans('Hide :name', { name: label }) : trans('Show :name', { name: label })}
                    onClick={() => onToggle?.()}
                >
                    <FilledIcon name={group === 'open' ? 'chevron-up' : 'chevron-down'} />
                </button>
            ) : null}
        </div>
    );
}
