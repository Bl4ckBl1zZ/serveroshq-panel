'use client';

/** resources/js/composables/usePanelRestart.ts */
import { useEffect, useSyncExternalStore } from 'react';
import { isNetworkError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import {
    createKeptError,
    createPanelWatch,
    hidesErrorPage,
    isAwayStatus,
    pingPanel,
    reloadWait,
    replyMayBeLost,
} from '@/ui/lib/panelHealth';
import type { WatchState } from '@/ui/lib/panelHealth';
import { createRestartDriver, installOnEdition } from '@/ui/lib/restartDriver';
import { toast } from '@/ui/lib/toast';
import { asksBeforeUnload, createUnsavedInput } from '@/ui/lib/unsavedInput';

const IDLE: WatchState = {
    phase: 'idle',
    since: null,
    slow: false,
    retryFailed: false,
    checking: false,
};

// One watch per page, read by the screen as an external store. Nothing starts
// it on the server: the listeners go on in an effect.
let state = IDLE;
const subscribers = new Set<() => void>();

function subscribe(run: () => void): () => void {
    subscribers.add(run);

    return () => subscribers.delete(run);
}

// An error page kept from opening on the guess that the panel is away.
const keptError = createKeptError(() =>
    toast.error(
        trans('Couldn’t reach the panel. Check your connection and try again.'),
        { id: 'network' },
    ),
);

const input = createUnsavedInput();

// Unsaved work no field shows: images dropped on Ask AI, a choice in a custom menu.
const unsaved = new Set<symbol>();

/** Whether a reload now would throw away unsaved work on this page. */
export const holdsUnsavedInput = (): boolean =>
    input.has() || unsaved.size > 0 || asksBeforeUnload(window);

/** Keeps the page from reloading by itself while `dirty`, for work that isn't typed into a field. */
export function useUnsavedWork(dirty: boolean): void {
    useEffect(() => {
        if (!dirty) return;
        const id = Symbol('unsaved');
        unsaved.add(id);

        return () => {
            unsaved.delete(id);
        };
    }, [dirty]);
}

const watch = createPanelWatch({
    probe: () => pingPanel(),
    keepPage: holdsUnsavedInput,
    onKept: () =>
        toast.info(trans('ServerOS is back'), {
            id: 'restart-kept',
            description: trans(
                'This page was not reloaded, so what you typed is still here.',
            ),
            duration: Infinity,
            action: {
                label: trans('Reload'),
                onClick: () => window.location.reload(),
            },
        }),
    offline: () => navigator.onLine === false,
    onChange: (next) => {
        state = next;
        subscribers.forEach((run) => run());
        keptError.phase(next.phase);
    },
    // The panel answers, so it never went away: the error that was kept back
    // still has to be said, now and not when the watch ends.
    onProbe: (answered) => keptError.answered(answered),
    // Pages that waited out the same restart don't all reload in the same
    // moment, which would hit the panel as it comes back. Someone who pressed
    // "Try again" is not made to wait.
    onRecovered: (manual) =>
        setTimeout(() => window.location.reload(), reloadWait(manual)),
});

// Whether the listeners are on, and what the page's own calls do, is the
// driver's (lib/restartDriver.ts). They are only on while a page with the
// restarting screen is mounted and the edition shows it: public status pages
// and embeds have no screen, so they ask nothing and keep Inertia's error
// dialog. Until then watchForRestart() and suspectRestart() do nothing.
const driver = createRestartDriver({
    watch,
    online: () => navigator.onLine !== false,
    listen: (hooks) => {
        const pagehide = (): void => hooks.leaving(true);
        const pageshow = (): void => hooks.leaving(false);
        window.addEventListener('pagehide', pagehide);
        window.addEventListener('pageshow', pageshow);
        const offline = (): void => hooks.offline();
        const online = (): void => hooks.online();
        window.addEventListener('offline', offline);
        window.addEventListener('online', online);
        // What the user types, so a reload never throws it away.
        const edited = (event: Event): void => {
            if (event.isTrusted) input.edited(event.target);
        };
        const edits = ['input', 'change', 'paste', 'drop'] as const;
        for (const type of edits) document.addEventListener(type, edited, true);
        input.showed(window.location.pathname);
        const offNavigate = router.on('navigate', (event) => {
            input.showed(
                new URL(event.detail.page.url, window.origin).pathname,
            );
        });
        const offNetwork = router.on('networkError', (event) => {
            if (isNetworkError(event.detail.error)) hooks.suspect();
        });
        const offHttp = router.on('httpException', (event) => {
            const { status } = event.detail.response;
            if (!isAwayStatus(status)) return;
            hooks.suspect();
            if (!hidesErrorPage(status) || !watch.active()) return;

            // A proxy's error page for a panel that's away would open in Inertia's
            // error dialog. The restarting screen takes its place, so it stays shut.
            keptError.keep();

            return false;
        });

        return () => {
            window.removeEventListener('pagehide', pagehide);
            window.removeEventListener('pageshow', pageshow);
            window.removeEventListener('offline', offline);
            window.removeEventListener('online', online);
            for (const type of edits) {
                document.removeEventListener(type, edited, true);
            }
            offNavigate();
            offNetwork();
            offHttp();
        };
    },
});

/** A restart was started from this page: if the panel goes away with it, say so. */
export const watchForRestart = (): void => driver.watchForRestart();

/**
 * A request failed like the panel was away (no answer, or a proxy's 502, 503,
 * 504 or 52x). Not a restart until the health route stops answering too, and
 * for a while.
 */
export const suspectRestart = (): void => driver.suspectRestart();

/**
 * The reply to a restart request may not have come, because the restart took
 * the panel with it. Not a restart until the health route stops answering too:
 * a real error reply (a 4xx, a 500) does nothing here. `status` is the reply's
 * HTTP status, or null when nothing came back.
 */
export function suspectLostReply(status: number | null): void {
    if (replyMayBeLost(status)) suspectRestart();
}

/**
 * Turns the listeners on, for a page that has the restarting screen, when the
 * page's shared props say the edition shows it (otherwise nothing is installed
 * and there is nothing to dispose). Call the function it returns when that page
 * goes away; the listeners come off with the last one.
 */
export function installPanelRestart(props: {
    selfHostedEdition?: unknown;
}): (() => void) | undefined {
    return installOnEdition(props, () => driver.install());
}

export function usePanelRestart(): {
    state: Readonly<WatchState>;
    retry: () => Promise<void>;
} {
    const current = useSyncExternalStore(
        subscribe,
        () => state,
        () => IDLE,
    );

    return { state: current, retry: () => watch.retry() };
}
