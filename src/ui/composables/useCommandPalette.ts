/**
 * resources/js/composables/useCommandPalette.ts: one shared "is the command
 * palette open" value (Vue's module-level ref), as an external store.
 *
 *   const { open, setOpen, show } = useCommandPalette();
 *   <CommandPalette open={open} onOpenChange={setOpen} />
 */
import { useSyncExternalStore } from 'react';

let open = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function setOpen(value: boolean): void {
    if (open === value) return;
    open = value;
    listeners.forEach((l) => l());
}

function show(): void {
    setOpen(true);
}

/** Vue's `open` ref, for code outside a component: `commandPaletteOpen.value = true`. */
export const commandPaletteOpen = {
    get value(): boolean {
        return open;
    },
    set value(v: boolean) {
        setOpen(v);
    },
    subscribe,
};

export function useCommandPalette(): { open: boolean; setOpen: (value: boolean) => void; show: () => void } {
    const value = useSyncExternalStore(
        subscribe,
        () => open,
        () => false,
    );

    return { open: value, setOpen, show };
}
