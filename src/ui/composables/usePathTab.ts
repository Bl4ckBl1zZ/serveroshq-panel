/**
 * resources/js/composables/usePathTab.ts: a tab kept in the last path segment
 * (a machine page's services tab, say), written with history.replaceState.
 *
 * Vue returned a Ref; here it is `[tab, setTab]`. The first value comes from
 * the Inertia page URL, so the server and the first client render agree.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { router, usePage } from '@/ui/lib/inertia';

export const PATH_TAB_CHANGE = 'serveros:path-tab';

function clean(path: string): string {
    return path.replace(/\/+$/, '');
}

function withoutNextKeys(state: unknown): unknown {
    if (!state || typeof state !== 'object') return state;
    const rest: Record<string, unknown> = { ...(state as Record<string, unknown>) };
    delete rest.__NA;
    delete rest.__PRIVATE_NEXTJS_INTERNALS_TREE;

    return rest;
}

/** The decoded segment, or null for a malformed escape such as `%E0`. */
export function decodeSegment(segment: string): string | null {
    try {
        return decodeURIComponent(segment);
    } catch {
        return null;
    }
}

function pathnameOf(url: string): string {
    return new URL(url, 'http://localhost').pathname;
}

export function usePathTab<T extends string>(base: string, values: readonly T[], fallback: T = values[0]): [T, (value: T) => void] {
    const page = usePage();

    const fromPath = useCallback(
        (raw: string): T | null => {
            const path = clean(raw);

            if (!path.startsWith(`${base}/`)) return null;

            const segment = decodeSegment(path.slice(base.length + 1));
            if (segment === null) return null;

            return (values as readonly string[]).includes(segment) ? (segment as T) : null;
        },
        // `values` is a literal list at every call site.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [base],
    );

    const [tab, setTab] = useState<T>(() => fromPath(pathnameOf(page.url)) ?? fallback);

    const config = useRef({ base, fallback, fromPath, plainIsFirst: fallback === values[0] });
    useEffect(() => {
        config.current = { base, fallback, fromPath, plainIsFirst: fallback === values[0] };
    });

    const write = useCallback((value: T): void => {
        const { base, fallback, fromPath, plainIsFirst } = config.current;
        const current = clean(window.location.pathname);
        const onPage = current === base || fromPath(current) !== null;
        if (!onPage) return;

        const plain = value === fallback && plainIsFirst;
        const path = plain ? base : `${base}/${value}`;

        if (window.location.pathname === path) return;

        // Without Next's own keys (__NA...), so the App Router takes the new URL
        // as its own instead of putting the old one back on its next commit.
        history.replaceState(withoutNextKeys(history.state), '', path + window.location.search + window.location.hash);
        // Replacing a tab does not trigger an Inertia navigation or popstate.
        window.dispatchEvent(new Event(PATH_TAB_CHANGE));
    }, []);

    const latest = useRef(tab);
    useEffect(() => {
        latest.current = tab;
        write(tab);
    }, [tab, write]);

    useEffect(() => {
        const sync = (): void => {
            const { base, fallback, fromPath } = config.current;
            const current = clean(window.location.pathname);
            if (current === base || fromPath(current) !== null) setTab(fromPath(current) ?? fallback);
        };

        window.addEventListener('popstate', sync);
        const stop = router.on('finish', () => write(latest.current));
        // React runs this effect before the Inertia app's own, so the first page load
        // writes its URL after us; write the tab again once it has.
        const stopNavigate = router.on('navigate', () => write(latest.current));

        return () => {
            window.removeEventListener('popstate', sync);
            stop();
            stopNavigate();
        };
    }, [write]);

    return [tab, setTab];
}
