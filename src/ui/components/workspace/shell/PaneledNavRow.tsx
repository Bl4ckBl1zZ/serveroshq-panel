'use client';

/** resources/js/components/workspace/shell/PaneledNavRow.vue */
import { useEffect } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import ReIcon from '@/ui/components/icons/ReIcon';
import IconTip from '@/ui/components/workspace/IconTip';
import type { NavLeaf } from '@/ui/components/workspace/shell/groupedNav';
import { useFreshNav } from '@/ui/composables/useFreshNav';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function PaneledNavRow({ leaf, collapsed = false, className }: { leaf: NavLeaf; collapsed?: boolean; className?: string }) {
    const { isFresh, markSeen } = useFreshNav();
    const showNew = !!leaf.fresh && isFresh(leaf.key);

    // Opening it is what makes it not new any more.
    const opened = !!leaf.fresh && leaf.current;
    useEffect(() => {
        if (opened) markSeen(leaf.key);
    }, [opened, leaf.key, markSeen]);

    const Icon = leaf.icon;
    const common = {
        className: cn(
            'group/row relative flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[8px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
            collapsed ? 'justify-center px-0' : 'px-2.5',
            leaf.current ? 'bg-black/[0.055] dark:bg-white/[0.075]' : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.045]',
            className,
        ),
        'aria-current': leaf.current ? ('page' as const) : undefined,
        'aria-label': collapsed ? leaf.label : undefined,
    };
    const content = (
        <>
            <span className={cn('flex size-4 shrink-0 items-center justify-center transition-colors', leaf.current ? 'text-fg-primary' : 'text-fg-muted group-hover/row:text-fg-secondary')}>
                {leaf.reicon ? <ReIcon name={leaf.reicon} size={16} /> : typeof Icon === 'string' ? <FilledIcon name={Icon} size={16} /> : <Icon className="size-4" strokeWidth={1.7} />}
            </span>
            {!collapsed ? (
                <span
                    className={cn(
                        'min-w-0 flex-1 truncate text-[13.5px]/5 tracking-[-0.01em] transition-colors',
                        leaf.current ? 'font-medium text-fg-primary' : 'text-fg-secondary group-hover/row:text-fg-primary',
                    )}
                >
                    {leaf.label}
                </span>
            ) : null}
            {showNew && !collapsed ? <span className="nav-new-badge">{trans('New')}</span> : null}
            {showNew && collapsed ? <span className="absolute top-1 right-1 size-1.5 rounded-full bg-dash-blue" aria-hidden="true" /> : null}
            {leaf.badge && !collapsed ? (
                <span
                    className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-(--dash-blue-to) px-1.5 text-[10.5px]/3 font-semibold text-(--dash-blue-text) tabular-nums"
                    aria-label={trans(':count left', { count: String(leaf.badge) })}
                >
                    {leaf.badge}
                </span>
            ) : null}
        </>
    );

    const row = leaf.external ? (
        <a href={leaf.href} target="_blank" rel="noopener" {...common}>
            {content}
        </a>
    ) : (
        <Link href={leaf.href} prefetch {...common}>
            {content}
        </Link>
    );

    // Collapsed, the row is only an icon: its name shows beside it on hover and focus.
    return collapsed ? (
        <IconTip label={leaf.label} side="right" align="center">
            {row}
        </IconTip>
    ) : (
        row
    );
}
