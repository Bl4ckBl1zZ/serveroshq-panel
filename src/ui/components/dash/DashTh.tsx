import type { ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

export default function DashTh({
    icon,
    width,
    first = false,
    fill = false,
    sortable = false,
    sortDir = null,
    onSort,
    lead,
    trail,
    children,
    className,
}: {
    icon?: FilledIconName;
    width?: number;
    first?: boolean;
    fill?: boolean;
    /** The column can be sorted by clicking its header. */
    sortable?: boolean;
    /** Set when this is the sorted column; the header shows the arrow and aria-sort. */
    sortDir?: 'asc' | 'desc' | null;
    onSort?: () => void;
    lead?: ReactNode;
    trail?: ReactNode;
    children?: ReactNode;
    className?: string;
}) {
    const content = (
        <>
            {lead}
            {icon ? <FilledIcon name={icon} className="text-fg-muted" /> : null}
            <span className={cn('truncate text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap', sortable && sortDir !== null ? 'text-fg-primary' : 'text-fg-secondary')}>{children}</span>
        </>
    );

    return (
        <th
            scope="col"
            aria-sort={sortable ? (sortDir === 'asc' ? 'ascending' : sortDir === 'desc' ? 'descending' : 'none') : undefined}
            className={cn('h-10 border-r-[0.5px] border-b-[0.5px] border-r-edge-cell border-b-edge p-0 align-middle font-normal', className)}
            style={width && !fill ? { width: `${width}px`, minWidth: `${width}px` } : undefined}
        >
            <div className={cn('flex h-10 items-center pr-3', first ? 'gap-3 pl-5' : 'gap-2 pl-3.5')}>
                {sortable ? (
                    <button
                        type="button"
                        className={cn(
                            'flex h-full min-w-0 cursor-pointer items-center rounded-[5px] text-left hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                            first ? 'gap-3' : 'gap-2',
                        )}
                        onClick={onSort}
                    >
                        {content}
                        <FilledIcon
                            name={sortDir === 'asc' ? 'chevron-up' : sortDir === 'desc' ? 'chevron-down' : 'chevrons-up-down'}
                            size={13}
                            className={cn('shrink-0', sortDir !== null ? 'text-fg-primary' : 'text-fg-muted/60')}
                        />
                    </button>
                ) : (
                    content
                )}
                {trail ? <span className="ml-auto flex items-center">{trail}</span> : null}
            </div>
        </th>
    );
}
