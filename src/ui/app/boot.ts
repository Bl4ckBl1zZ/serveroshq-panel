/**
 * resources/js/app.ts's boot work, run once in the browser before the first
 * page hydrates (PageRenderer imports this module): theme, field errors, flash
 * toasts, the celebration, and the router listeners.
 */
import { initializeTheme } from '@/ui/composables/useAppearance';
import { identify, initAnalytics } from '@/ui/lib/analytics';
import { initializeCelebrate } from '@/ui/lib/celebrate';
import { errorMessage, isNetworkError } from '@/ui/lib/errors';
import { initErrorTracking } from '@/ui/lib/errorTracking';
import { installFieldErrors } from '@/ui/lib/fieldErrors';
import { initializeFlashToast } from '@/ui/lib/flashToast';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { initializeWorkspaceTheme } from '@/ui/lib/workspaceTheme';
import { keepNextHistoryState } from './history';

let booted = false;

// Log visits also originate in the command palette and unrelated partial reloads.
export function markLogVisit(visit: { method: string; url: URL; headers: Record<string, string> }, origin: string): void {
    if (visit.method === 'get' && visit.url.origin === origin && /\/logs\/?$/.test(visit.url.pathname)) {
        visit.headers = { ...visit.headers, 'X-Log-Literal': '1' };
    }
}

export function boot(initialProps: Record<string, unknown>): void {
    if (booted || typeof window === 'undefined') return;
    booted = true;

    keepNextHistoryState();

    // The Inertia router, for e2e specs and the console (window.__inertiaRouter.visit('/...')).
    (window as unknown as { __inertiaRouter?: typeof router }).__inertiaRouter = router;

    initializeWorkspaceTheme(initialProps);
    installFieldErrors();
    initErrorTracking();
    initializeTheme();
    initializeFlashToast();
    initializeCelebrate();

    router.on('before', (event) => markLogVisit(event.detail.visit, window.location.origin));

    // Sidebar and tab links prefetch on hover and keep the page for 30 seconds.
    // Anything that changes data makes those copies stale, so drop them.
    router.on('start', (event) => {
        if (event.detail.visit.method !== 'get') router.flushAll();
    });

    router.on('networkError', (event) => {
        if (isNetworkError(event.detail.error)) toast.error(errorMessage(event.detail.error), { id: 'network' });
    });

    initAnalytics('panel');
    router.on('navigate', (event) => {
        const user = (event.detail.page.props.auth as { user?: { id?: number } } | undefined)?.user;
        if (user?.id) identify(user.id);
    });
}
