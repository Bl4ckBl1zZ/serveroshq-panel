/** resources/js/components/machines/SortHeader.vue */
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { SortDir } from '@/ui/components/machines/serviceSort';
import { cn } from '@/ui/lib/utils';

/**
 * A clickable column header for the grid tables (role="table" rows). The
 * active column shows an arrow and carries aria-sort, and the whole header
 * is a real button so it works with the keyboard.
 */
export default function SortHeader({
    dir = null,
    label,
    onSort,
}: {
    /** Set when this is the sorted column; the arrow and aria-sort follow it. */
    dir?: SortDir | null;
    label: string;
    onSort: () => void;
}) {
    return (
        <span role="columnheader" aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}>
            <button
                type="button"
                className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded-[4px] font-medium hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                    dir !== null && 'text-(--ds-text)',
                )}
                onClick={onSort}
            >
                {label}
                <FilledIcon name={dir === 'asc' ? 'chevron-up' : dir === 'desc' ? 'chevron-down' : 'chevrons-up-down'} size={12} className={dir !== null ? 'text-(--ds-text)' : 'text-(--ds-text-faint)'} />
            </button>
        </span>
    );
}
