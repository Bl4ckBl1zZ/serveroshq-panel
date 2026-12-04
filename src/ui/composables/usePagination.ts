/** resources/js/composables/usePagination.ts */
import { useCallback, useState, useSyncExternalStore } from 'react';
import { useWatch } from '@/ui/lib/hooks';

export const PAGE_SIZES = [25, 50, 100, 250];

function noSubscription(): () => void {
    return () => {};
}

function storedSize(key: string): number {
    try {
        const size = Number(window.localStorage.getItem(`page-size:${key}`));

        return PAGE_SIZES.includes(size) ? size : 50;
    } catch {
        return 50;
    }
}

/**
 * Pages over a list the page already has: the rows to show now, and where they sit in the whole.
 * The page size is remembered per list (`key`) on this browser. A change to any of `resetOn`
 * (search, filters, sort) goes back to the first page.
 *
 * The remembered size is read after hydration (the server renders 50), so the markup matches.
 * React flavour: takes the list itself and returns `setPage` / `setPageSize` next to the values.
 */
export function usePagination<T>(items: T[], key: string, resetOn: unknown[] = []) {
    const [pageState, setPage] = useState(1);
    const stored = useSyncExternalStore(
        noSubscription,
        () => storedSize(key),
        () => 50,
    );
    const [chosenSize, setPageSizeState] = useState<number | null>(null);
    const pageSize = chosenSize ?? stored;

    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    // A list that shrinks (a refresh, a removal) can leave the page past its end.
    const page = Math.min(pageState, pages);
    const paged = items.slice((page - 1) * pageSize, page * pageSize);

    const setPageSize = useCallback(
        (size: number) => {
            if (size === pageSize) return;
            setPageSizeState(size);
            setPage(1);
            try {
                window.localStorage.setItem(`page-size:${key}`, String(size));
            } catch {
                // Private windows can refuse storage; the size still holds for this visit.
            }
        },
        [key, pageSize],
    );

    useWatch(JSON.stringify(resetOn), () => setPage(1));
    useWatch(pages, (count) => setPage((current) => (current > count ? count : current)));

    return { page, setPage, pageSize, setPageSize, pages, paged, total };
}
