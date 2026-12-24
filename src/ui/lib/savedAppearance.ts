import { validAppearance, type Appearance } from '@/appearance';

type Props = Record<string, unknown>;
type Saved = { version: number; mode: Appearance | null };

function account(props: Props) {
    if (props.viewingAs) return null;
    return (props.auth as { user?: { id: number; appearance?: unknown; appearance_version?: number } } | undefined)?.user;
}

export function savedAppearance(props: Props): Appearance | null {
    return validAppearance(account(props)?.appearance);
}

/**
 * The mode in storage, but only while it's the one this tab shows. Every tab of a
 * browser shares storage, so once another tab has saved a mode it matches the page
 * the server sends, and a tab still on the old mode would take that for no change.
 * With null, any saved mode is applied.
 */
export function storedWhileShown(stored: () => Appearance | null, shown: () => Appearance): Appearance | null {
    const mode = stored();
    return mode === shown() ? mode : null;
}

/**
 * Calls show when another tab of this browser saves a mode. Storage already holds it,
 * so show must not write storage back: a write would send an event to the other tab,
 * which could repeat changes it has already moved past. Returns a function that stops it.
 */
export function followStoredAppearance(show: (mode: Appearance) => void): () => void {
    // Events can queue up while the tab is in the background, so this goes by what storage
    // holds now, not by the value the event carried, which a later save may have replaced.
    const onStorage = (event: StorageEvent) => {
        if (event.key !== 'appearance') return;
        let mode: Appearance | null = null;
        try {
            mode = validAppearance(localStorage.getItem('appearance'));
        } catch {
            // Blocked storage: there is nothing to follow.
        }
        if (mode) show(mode);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
}

/** History and prefetched pages can be stale. A fresh server load wins even after a database restore. */
export function savedAppearanceSync(apply: (mode: Appearance) => void) {
    const newest = new Map<number, Saved>();
    return (props: Props, fresh = false) => {
        const user = account(props);
        if (user?.id == null) return;
        const key = 'appearance-newest:' + user.id;
        let next: Saved = { version: user.appearance_version ?? 0, mode: validAppearance(user.appearance) };
        let shared: Saved | null = null;
        try {
            const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
            if (Number.isSafeInteger(stored?.version) && (stored.mode === null || validAppearance(stored.mode))) shared = stored;
        } catch {
            // Blocked or corrupt storage leaves this tab's own history.
        }
        if (!fresh) {
            const own = newest.get(user.id);
            if (own && own.version > next.version) next = own;
            if (shared && shared.version > next.version) next = shared;
        }
        newest.set(user.id, next);
        if (shared?.version !== next.version || shared.mode !== next.mode) {
            try {
                localStorage.setItem(key, JSON.stringify(next));
            } catch {
                // This tab still has the latest save in memory.
            }
        }
        if (next.mode) apply(next.mode);
    };
}
