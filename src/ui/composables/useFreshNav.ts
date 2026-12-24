/** resources/js/composables/useFreshNav.ts */
import { useSyncExternalStore } from 'react';

// Sidebar rows marked new keep their "New" badge until the person first opens them, on this device.
const KEY = 'nav-seen';

let seen: string[] | null = null;
const listeners = new Set<() => void>();

function read(): string[] {
    if (seen === null) {
        try {
            const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');

            seen = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
        } catch {
            seen = [];
        }
    }

    return seen;
}

function markSeen(key: string): void {
    if (read().includes(key)) return;
    seen = [...read(), key];
    listeners.forEach((listener) => listener());
    try {
        window.localStorage.setItem(KEY, JSON.stringify(seen));
    } catch {
        // Private mode: the badge just comes back next time.
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useFreshNav(): {
    isFresh: (key: string) => boolean;
    markSeen: (key: string) => void;
} {
    // Null on the server and while hydrating: a badge someone has already cleared doesn't flash up.
    const current = useSyncExternalStore<string[] | null>(subscribe, read, () => null);

    return { isFresh: (key) => current !== null && !current.includes(key), markSeen };
}
