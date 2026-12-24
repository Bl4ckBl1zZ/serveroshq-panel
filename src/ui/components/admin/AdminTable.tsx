/** resources/js/components/admin/AdminTable.vue */
import { useState } from 'react';
import type { ReactNode } from 'react';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// The admin's lists, in the new dashboard's table: filter pills and a search well above one bordered
// table. The search is kept in the address (?q=), so the top bar's search can open a list already
// narrowed down, and a narrowed list can be shared.

export type AdminTableFilter<Row> = { value: string; label: string; test: (row: Row) => boolean };

/** The ?q= of an address, whole or from its path on. */
export function searchIn(url: string): string {
    return new URL(url, 'http://localhost').searchParams.get('q') ?? '';
}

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
    const page = usePage();
    const [filter, setFilter] = useState(() => filters[0]?.value ?? 'all');
    // The page's own address is the one it was asked for; going back, the browser's has what was typed since.
    const [search, setSearch] = useState(() => searchIn(typeof window === 'undefined' ? page.url : window.location.href));

    function changeSearch(value: string): void {
        setSearch(value);
        const url = new URL(window.location.href);
        if (value.trim()) url.searchParams.set('q', value.trim());
        else url.searchParams.delete('q');
        window.history.replaceState(window.history.state, '', url);
    }

    const pills = filters.map((f) => ({ value: f.value, label: f.label, count: rows.filter(f.test).length }));

    const test = filters.find((f) => f.value === filter)?.test ?? (() => true);
    const needle = search.trim().toLowerCase();
    const visible = rows.filter(test).filter((row) => !needle || searchText(row).toLowerCase().includes(needle));

    const rowClass = cn(
        'grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-edge-row px-4 py-2.5 text-[13px]/5 text-fg-secondary not-last:border-b-[0.5px]',
        columns,
        href ? 'transition-colors duration-100 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)' : '',
    );

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                {filters.length > 1 ? (
                    <div className="max-w-full overflow-x-auto">
                        <FilterPills value={filter} onValueChange={setFilter} options={pills} label="Filter" />
                    </div>
                ) : null}
                <span className="font-ui-mono text-[12px]/4 text-fg-muted tabular-nums max-sm:hidden">{`${visible.length} of ${rows.length}`}</span>
                <SearchWell value={search} onValueChange={changeSearch} placeholder={placeholder} className="ml-auto w-full sm:w-72" />
                {actions}
            </div>

            <div className="overflow-x-auto rounded-[12px] border-[0.5px] border-edge-card bg-surface-card" role="table">
                <div className={cn('hidden h-9 items-center gap-x-4 border-b-[0.5px] border-edge-row px-4 text-[12px]/4 text-fg-muted md:grid', columns)} role="row">
                    {headings.map((heading) => (
                        <span key={heading} role="columnheader" className="truncate">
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
                {visible.length === 0 ? <p className="px-4 py-10 text-center text-[13px]/5 text-fg-muted">{rows.length ? 'Nothing matches.' : empty}</p> : null}
            </div>
        </div>
    );
}
