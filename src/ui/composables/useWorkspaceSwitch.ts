'use client';

/** resources/js/composables/useWorkspaceSwitch.ts */
import { useSyncExternalStore } from 'react';
import { router } from '@/ui/lib/inertia';
import type { WorkspaceSummary } from '@/ui/types';

const SKELETON_MS = 900;

let switchingTo: WorkspaceSummary | null = null;
const listeners = new Set<() => void>();

function setSwitchingTo(value: WorkspaceSummary | null): void {
    switchingTo = value;
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Notify pending page actions before the skeleton's delayed visit. */
export function onWorkspaceSwitch(listener: () => void): () => void {
    return subscribe(() => {
        if (switchingTo) listener();
    });
}

export function switchTo(workspace: WorkspaceSummary): void {
    setSwitchingTo(workspace);
    const sameHost = new URL(workspace.switchUrl, window.location.href).origin === window.location.origin;
    window.setTimeout(() => (sameHost ? router.visit(workspace.switchUrl) : window.location.assign(workspace.switchUrl)), SKELETON_MS);
}

/** { switchingTo, switchTo } (switchingTo is the value, not a ref). */
export function useWorkspaceSwitch(): {
    switchingTo: WorkspaceSummary | null;
    switchTo: (workspace: WorkspaceSummary) => void;
} {
    const current = useSyncExternalStore(
        subscribe,
        () => switchingTo,
        () => null,
    );

    return { switchingTo: current, switchTo };
}

if (typeof window !== 'undefined') {
    window.addEventListener('pageshow', (event) => {
        if (event.persisted) {
            setSwitchingTo(null);
        }
    });

    router.on('navigate', () => setSwitchingTo(null));
}
