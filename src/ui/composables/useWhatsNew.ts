/**
 * resources/js/composables/useWhatsNew.ts: the What's new dialog's shared
 * state (Vue's module-level `open` and `fresh` refs) as an external store;
 * `unread` and `latest` come from the page's `changelog` prop.
 *
 *   const { open, setOpen, fresh, unread, latest, show } = useWhatsNew();
 */
import { useSyncExternalStore } from 'react';
import type { ChangelogCard } from '@/ui/lib/changelog';
import { router, usePage } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type WhatsNewEntry = ChangelogCard & { new: boolean };

type State = { open: boolean; fresh: Set<number> };

const SERVER_STATE: State = { open: false, fresh: new Set() };

let state: State = { open: false, fresh: new Set() };
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function set(patch: Partial<State>): void {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
}

function setOpen(value: boolean): void {
    if (state.open !== value) set({ open: value });
}

export function useWhatsNew(): {
    open: boolean;
    setOpen: (value: boolean) => void;
    fresh: Set<number>;
    unread: number;
    latest: WhatsNewEntry[];
    show: () => void;
} {
    const page = usePage<{
        changelog?: { unread: number; latest: WhatsNewEntry[] } | null;
    }>();
    const current = useSyncExternalStore(
        subscribe,
        () => state,
        () => SERVER_STATE,
    );

    const unread = page.props.changelog?.unread ?? 0;
    const latest = page.props.changelog?.latest ?? [];

    function show(): void {
        set({
            fresh: new Set(latest.filter((entry) => entry.new).map((entry) => entry.id)),
            open: true,
        });
        if (unread > 0) {
            router.post(
                workspacePath('/changelog/seen'),
                {},
                {
                    preserveState: true,
                    preserveScroll: true,
                    only: ['changelog'],
                },
            );
        }
    }

    return { open: current.open, setOpen, fresh: current.fresh, unread, latest, show };
}
