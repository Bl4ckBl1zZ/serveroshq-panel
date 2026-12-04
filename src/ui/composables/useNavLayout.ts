/** resources/js/composables/useNavLayout.ts */
import { useEffect, useSyncExternalStore } from 'react';
import { router, usePage } from '@/ui/lib/inertia';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { update } from '@/ui/routes/nav-layout';
import type { SharedProps } from '@/ui/types';

export type NavLayout = 'top' | 'sidebar';

// The layout being saved, shared by every caller (Vue's module-level `pending` ref).
let pending: NavLayout | null = null;
const listeners = new Set<() => void>();

function setPending(value: NavLayout | null): void {
    pending = value;
    listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function savedLayout(props: Partial<SharedProps> | undefined): NavLayout {
    return props?.auth?.user?.nav_layout === 'top' ? 'top' : 'sidebar';
}

// The saved layout from the last page a caller rendered, so setLayout (and the
// toast's Undo, which runs later) compare against what is on screen.
let saved: NavLayout = 'sidebar';

function currentLayout(): NavLayout {
    return pending ?? saved;
}

function setLayout(value: NavLayout): void {
    if (value === currentLayout()) {
        return;
    }

    const previous = currentLayout();

    setPending(value);
    router.put(
        update.url(),
        { layout: value },
        {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () =>
                toast.success(value === 'sidebar' ? trans('Navigation moved to the sidebar') : trans('Navigation moved to the top bar'), {
                    action: {
                        label: trans('Undo'),
                        onClick: () => setLayout(previous),
                    },
                }),
            onError: () => toast.error(trans('Couldn’t change the navigation')),
            onFinish: () => setPending(null),
        },
    );
}

export function useNavLayout(): {
    layout: NavLayout;
    setLayout: (value: NavLayout) => void;
} {
    const page = usePage();
    const current = useSyncExternalStore(
        subscribe,
        () => pending,
        () => null,
    );

    const fromPage = savedLayout(page.props as Partial<SharedProps>);
    const layout: NavLayout = current ?? fromPage;

    useEffect(() => {
        saved = fromPage;
    }, [fromPage]);

    return { layout, setLayout };
}
