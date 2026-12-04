'use client';

/** resources/js/composables/usePinnedWorkspaces.ts */
import { useSyncExternalStore } from 'react';
import { router, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import pins from '@/ui/routes/workspace/pins';
import type { SharedProps, Workspace, WorkspaceSummary } from '@/ui/types';

let flipped = new Set<number>();
const listeners = new Set<() => void>();
const NONE = new Set<number>();

function setFlipped(value: Set<number>): void {
    flipped = value;
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function usePinnedWorkspaces() {
    const page = usePage<SharedProps & { workspace?: Workspace }>();
    const flips = useSyncExternalStore(
        subscribe,
        () => flipped,
        () => NONE,
    );

    function isPinned(workspace: WorkspaceSummary): boolean {
        return (workspace.pinnedAt !== null) !== flips.has(workspace.id);
    }

    const pinned = page.props.workspaces.filter(isPinned).sort((a, b) => (a.pinnedAt ?? '￿').localeCompare(b.pinnedAt ?? '￿'));

    function toggle(workspace: WorkspaceSummary): void {
        const current = page.props.workspace?.slug;

        if (!current) {
            return;
        }

        const args = { workspace: current, pinned: workspace.slug };
        const route = isPinned(workspace) ? { url: pins.destroy.url(args), method: 'delete' as const } : { url: pins.store.url(args), method: 'post' as const };

        setFlipped(new Set(flipped).add(workspace.id));

        router.visit(onWorkspace(route).url, {
            method: route.method,
            preserveScroll: true,
            preserveState: true,
            only: ['workspaces'],
            onFinish: () => {
                const next = new Set(flipped);
                next.delete(workspace.id);
                setFlipped(next);
            },
        });
    }

    return { pinned, isPinned, toggle };
}
