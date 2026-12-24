/** resources/js/composables/useShellRail.ts */
import { useSyncExternalStore } from 'react';

const KEY = 'workspace-rail-hidden';

// Kept in localStorage: read once the page is in the browser.
let hidden: boolean | null = null;
const listeners = new Set<() => void>();

function read(): boolean {
    if (hidden === null) {
        try {
            hidden = window.localStorage.getItem(KEY) === '1';
        } catch {
            hidden = false;
        }
    }

    return hidden;
}

function toggle(): void {
    hidden = !read();
    listeners.forEach((listener) => listener());

    try {
        window.localStorage.setItem(KEY, hidden ? '1' : '0');
    } catch {
        // private mode: hidden for this visit
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Whether the new dashboard's side rail is hidden, on this device. */
export function useShellRail(): { hidden: boolean; toggle: () => void } {
    return { hidden: useSyncExternalStore(subscribe, read, () => false), toggle };
}
