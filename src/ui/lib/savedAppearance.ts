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
