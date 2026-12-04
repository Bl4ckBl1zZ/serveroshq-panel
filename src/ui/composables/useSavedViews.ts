/** resources/js/composables/useSavedViews.ts */
import type { RequestPayload } from '@inertiajs/core';
import { useRef, useState } from 'react';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import savedViewRoutes from '@/ui/routes/workspace/saved-views';

export type SavedViewFilters = Record<string, string | string[] | null>;

export type SavedView<F extends SavedViewFilters = SavedViewFilters> = {
    id: number;
    name: string;
    filters: F;
};

export type SavedViewSummaryRow = {
    icon: FilledIconName;
    label: string;
    value: string;
    empty?: boolean;
};

type Errors = Record<string, string>;

function sortDeep(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(sortDeep).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, sortDeep((value as Record<string, unknown>)[key])]),
        );
    }

    return value;
}

/**
 * The filters a page starts with: the active view's (Vue's useSavedViews
 * applied them while setting up), else the defaults. Use it for the page's
 * initial filter state.
 */
export function initialSavedViewFilters<F extends SavedViewFilters>(views: SavedView<F>[], active: number | null, defaults: F): { filters: F; fromView: boolean } {
    const view = views.find((v) => v.id === active) ?? null;

    return { filters: { ...defaults, ...(view?.filters ?? {}) }, fromView: !!view };
}

export function useSavedViews<F extends SavedViewFilters>(options: {
    page: string;
    workspace: string;
    views: SavedView<F>[];
    active: number | null;
    defaults: F;
    current: F;
    apply: (filters: F) => void;
}) {
    const [busy, setBusy] = useState(false);
    const [activeId, setActiveId] = useState<number | null>(options.active);
    const activeIdRef = useRef<number | null>(options.active);

    const full = (filters: Partial<F>): F => ({ ...options.defaults, ...filters });
    const key = (filters: Partial<F>): string => JSON.stringify(sortDeep(full(filters)));

    const views = options.views;
    const active = views.find((view) => view.id === activeId) ?? null;
    const currentKey = key(options.current);
    const changed = !!active && key(active.filters) !== currentKey;

    function matches(view: SavedView<F>): boolean {
        return key(view.filters) === currentKey;
    }

    function setActive(id: number | null): void {
        activeIdRef.current = id;
        setActiveId(id);
    }

    function setAddress(id: number | null): void {
        const url = new URL(window.location.href);
        if (id === null) url.searchParams.delete('view');
        else url.searchParams.set('view', String(id));

        router.replace({
            url: `${url.pathname}${url.search}${url.hash}`,
            preserveState: true,
            preserveScroll: true,
            props: (props) => ({ ...props, activeView: id }),
        });
    }

    function select(view: SavedView<F>): void {
        setActive(view.id);
        options.apply(full(view.filters));
        setAddress(view.id);
    }

    function leave(): void {
        if (activeIdRef.current === null) return;
        setActive(null);
        options.apply(full({}));
        setAddress(null);
    }

    function revert(): void {
        if (active) options.apply(full(active.filters));
    }

    function send(method: 'post' | 'patch' | 'delete', url: string, data: RequestPayload = {}): Promise<Errors | null> {
        setBusy(true);

        return new Promise((resolve) => {
            let settled = false;
            const done = (errors: Errors | null): void => {
                settled = true;
                resolve(errors);
            };
            const visit = {
                preserveState: true,
                preserveScroll: true,
                onSuccess: () => done(null),
                onError: (errors: Errors) => done(errors),
                onFinish: () => {
                    setBusy(false);
                    if (!settled) done({ view: trans('That didn’t work.') });
                },
            };

            if (method === 'delete') router.delete(url, visit);
            else router[method](url, data, visit);
        });
    }

    const route = (view: SavedView<F>) => ({ workspace: options.workspace, savedView: view.id });

    function create(name: string): Promise<Errors | null> {
        return send('post', onWorkspace(savedViewRoutes.store(options.workspace)).url, { page: options.page, name, filters: options.current });
    }

    function rename(view: SavedView<F>, name: string): Promise<Errors | null> {
        return send('patch', onWorkspace(savedViewRoutes.update(route(view))).url, { name });
    }

    async function save(view: SavedView<F>): Promise<Errors | null> {
        const errors = await send('patch', onWorkspace(savedViewRoutes.update(route(view))).url, { filters: options.current });
        if (!errors && activeIdRef.current !== view.id) {
            setActive(view.id);
            setAddress(view.id);
        }

        return errors;
    }

    function duplicate(view: SavedView<F>): Promise<Errors | null> {
        return send('post', onWorkspace(savedViewRoutes.duplicate(route(view))).url);
    }

    async function remove(view: SavedView<F>): Promise<Errors | null> {
        const wasActive = activeIdRef.current === view.id;
        const errors = await send('delete', onWorkspace(savedViewRoutes.destroy(route(view))).url);
        if (!errors && wasActive) {
            setActive(null);
            options.apply(full({}));
            setAddress(null);
        }

        return errors;
    }

    useWatch(options.active, (id) => {
        if (id === activeIdRef.current) return;
        setActive(id);
        const view = views.find((v) => v.id === id);
        options.apply(full(view?.filters ?? {}));
    });

    return { views, active, changed, busy, matches, select, leave, revert, create, rename, save, duplicate, remove };
}

export type SavedViews<F extends SavedViewFilters = SavedViewFilters> = ReturnType<typeof useSavedViews<F>>;
