/** resources/js/composables/useDashboardDesign.ts */
import { useEffect, useSyncExternalStore } from 'react';
import { router, usePage } from '@/ui/lib/inertia';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { update } from '@/ui/routes/dashboard-design';
import type { SharedProps } from '@/ui/types';

/** The classic dashboard, or the new one that matches the website. */
export type DashboardDesign = 'classic' | 'new';

// The design being saved, shared by every caller (Vue's module-level `pending` ref).
let pending: DashboardDesign | null = null;
const listeners = new Set<() => void>();

function setPending(value: DashboardDesign | null): void {
    pending = value;
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

// The saved design from the last page a caller rendered, so setDesign (and the
// toast's Undo, which runs later) compare against what is on screen.
let saved: DashboardDesign = 'classic';

function setDesign(value: DashboardDesign): void {
    const previous = pending ?? saved;

    if (value === previous) {
        return;
    }

    setPending(value);
    router.put(
        update.url(),
        { design: value },
        {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () =>
                toast.success(value === 'new' ? trans('You’re on the new dashboard') : trans('You’re back on the classic dashboard'), {
                    action: {
                        label: trans('Undo'),
                        onClick: () => setDesign(previous),
                    },
                }),
            onError: () => toast.error(trans('Couldn’t change the dashboard')),
            onFinish: () => setPending(null),
        },
    );
}

/**
 * The design saved on the account. Every icon asks for it, and icons are also drawn outside the
 * Inertia app (the static error pages, a component rendered on its own), where there is no page
 * and Inertia's usePage throws; Vue's returned an empty one. Those get the classic icons.
 */
function useSavedDesign(): DashboardDesign {
    let user: { dashboard_design?: string | null } | null | undefined;
    try {
        // Not conditional: it's always called, and in one place in the tree it always throws or never does.
        // eslint-disable-next-line react-hooks/rules-of-hooks
        user = (usePage().props as Partial<SharedProps>).auth?.user;
    } catch {
        user = null;
    }

    return user?.dashboard_design === 'new' ? 'new' : 'classic';
}

export function useDashboardDesign(): {
    design: DashboardDesign;
    isNew: boolean;
    setDesign: (value: DashboardDesign) => void;
} {
    const fromPage = useSavedDesign();
    const saving = useSyncExternalStore(
        subscribe,
        () => pending,
        () => null,
    );

    const design = saving ?? fromPage;

    useEffect(() => {
        saved = fromPage;
    }, [fromPage]);

    return { design, isNew: design === 'new', setDesign };
}
