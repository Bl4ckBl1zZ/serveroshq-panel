'use client';

/** resources/js/composables/usePageLoading.ts */
import { useSyncExternalStore } from 'react';
import { progress, router } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';

// Opening another page of the workspace answers at once: the sidebar lights the page you asked
// for, and a skeleton stands in until it arrives, in place of the thin progress bar. Pages kept
// from a hover (prefetch) arrive before the delay and never show the skeleton. Once it shows it
// stays long enough to read as loading, then fades off the page under it.
//
// Moving inside one page (a machine's tabs, one settings page to the next) keeps the progress
// bar: the frame around the content stays, so a whole-page skeleton would hide what isn't changing.
const DELAY_MS = 120;
const SHOWN_AT_LEAST_MS = 360;
const BAR_BACK_AFTER_MS = 1000;

export type PageShape = 'list' | 'detail';

type State = {
    loading: boolean;
    shape: PageShape;
    /** The path being opened, from the click until the page is there. */
    pendingPath: string | null;
};

const initial: State = { loading: false, shape: 'list', pendingPath: null };
let state: State = initial;
const listeners = new Set<() => void>();

function set(patch: Partial<State>): void {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

let timer: number | undefined;
let shownAt = 0;
let barHidden = false;
let barTimer: number | undefined;

/** The path's parts inside the workspace: [] for Home, ['machines', '12'] for a machine. */
function parts(pathname: string): string[] {
    const base = workspacePath('/').replace(/\/$/, '');
    const inside = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;

    return inside.split('/').filter(Boolean);
}

/** Two addresses on the same page: tabs of one machine or service, or two settings pages. */
function samePage(from: string[], to: string[]): boolean {
    if (from[0] === 'settings' && to[0] === 'settings') return true;

    return from.length >= 2 && from[0] === to[0] && from[1] === to[1];
}

function stop(): void {
    window.clearTimeout(timer);
    set({ pendingPath: null });
    // The bar takes a moment to fade off once the visit ends. Showing it again straight away
    // would flash its last sliver under the skeleton, so wait until it has gone.
    window.clearTimeout(barTimer);
    barTimer = window.setTimeout(() => {
        if (!barHidden) return;
        barHidden = false;
        progress.reveal();
    }, BAR_BACK_AFTER_MS);
    if (!state.loading) return;

    const left = SHOWN_AT_LEAST_MS - (Date.now() - shownAt);
    timer = window.setTimeout(() => set({ loading: false }), Math.max(0, left));
}

/** { loading, shape, pendingPath } (Vue returned refs; these are the values). */
export function usePageLoading(): State {
    return useSyncExternalStore(
        subscribe,
        () => state,
        () => initial,
    );
}

/** Prefetches, async and partial reloads (polling) never start or end the page skeleton. */
export function isBackgroundVisit(visit: { prefetch: boolean; async: boolean; only: string[]; except: string[] }): boolean {
    return visit.prefetch || visit.async || visit.only.length > 0 || visit.except.length > 0;
}

if (typeof window !== 'undefined') {
    router.on('start', (event) => {
        const visit = event.detail.visit;
        if (visit.method !== 'get' || isBackgroundVisit(visit)) return;
        if (visit.url.origin !== window.location.origin) return;
        if (visit.url.pathname === window.location.pathname) return;

        const to = parts(visit.url.pathname);
        if (samePage(parts(window.location.pathname), to)) return;

        set({ pendingPath: visit.url.pathname });
        window.clearTimeout(barTimer);
        if (!barHidden) {
            barHidden = true;
            progress.hide();
        }
        window.clearTimeout(timer);
        if (state.loading) return;
        set({ shape: to.length <= 1 ? 'list' : 'detail' });
        timer = window.setTimeout(() => {
            shownAt = Date.now();
            set({ loading: true });
        }, DELAY_MS);
    });
    router.on('finish', (event) => {
        if (isBackgroundVisit(event.detail.visit)) return;
        stop();
    });
}
