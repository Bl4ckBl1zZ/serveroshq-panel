/** resources/js/components/admin/AdminTable.vue */
import { Search } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export type AdminTableFilter<Row> = { value: string; label: string; test: (row: Row) => boolean };

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

/** The Vue `#actions` slot is `actions`, the scoped `#row="{ row }"` slot is the `row` render prop. */
export default function AdminTable<Row extends { id: number }>({
    rows,
    filters,
    searchText,
    placeholder,
    columns,
    headings,
    empty,
    href,
    actions,
    row: renderRow,
}: {
    rows: Row[];
    filters: AdminTableFilter<Row>[];
    searchText: (row: Row) => string;
    placeholder: string;
    columns: string;
    headings: string[];
    empty: string;
    href?: (row: Row) => string;
    actions?: ReactNode;
    row?: (row: Row) => ReactNode;
}) {
    const [filter, setFilter] = useState(() => filters[0]?.value ?? 'all');
    const [search, setSearch] = useState('');

    const counts = Object.fromEntries(filters.map((f) => [f.value, rows.filter(f.test).length]));

    const test = filters.find((f) => f.value === filter)?.test ?? (() => true);
    const needle = search.trim().toLowerCase();
    const visible = rows.filter(test).filter((row) => !needle || searchText(row).toLowerCase().includes(needle));

    const rowClass = cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-(--ds-divider) px-4 py-2.5 text-[13px]/4 last:border-b-0',
        columns,
        href ? 'transition-colors hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)' : '',
    );

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <div className="max-w-full overflow-x-auto">
                    <div className="ds-segments" role="group" aria-label="Filter">
                        {filters.map((option) => (
                            <button key={option.value} type="button" className={cn('cursor-pointer gap-1.5', focusRing)} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>
                                {option.label}
                                <span className={cn('text-xs/4 tabular-nums', filter === option.value ? 'text-(--ds-text-muted)' : 'text-(--ds-text-faint)')}>{counts[option.value]}</span>
                            </button>
                        ))}
                    </div>
                </div>
                <label className="ds-raised-button ml-auto w-full cursor-text focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--ds-ring) sm:w-72">
                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                    <span className="sr-only">{placeholder}</span>
                    <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        type="search"
                        placeholder={placeholder}
                        className="h-full min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                    />
                </label>
                {actions}
            </div>

            <div className="ds-tile overflow-x-auto" role="table">
                <div className={cn('ds-tile-head hidden h-9.5 items-center gap-x-4 border-b border-(--ds-divider) px-4 text-xs/4 font-medium text-(--ds-text-muted) md:grid', columns)} role="row">
                    {headings.map((heading) => (
                        <span key={heading} role="columnheader">
                            {heading}
                        </span>
                    ))}
                </div>
                {visible.map((row) =>
                    href ? (
                        <Link key={row.id} href={href(row)} className={rowClass} role="row">
                            {renderRow?.(row)}
                        </Link>
                    ) : (
                        <div key={row.id} className={rowClass} role="row">
                            {renderRow?.(row)}
                        </div>
                    ),
                )}
                {visible.length === 0 ? <p className="px-4 py-8 text-center text-[13px]/5 text-(--ds-text-muted)">{rows.length ? 'Nothing matches.' : empty}</p> : null}
            </div>
        </div>
    );
}
