/** resources/js/lib/workspaceTheme.ts */
import { useSyncExternalStore } from 'react';
import { forcedAppearance } from '@/appearance';
import { router } from '@/ui/lib/inertia';
import { getStoredAppearance, updateTheme } from '@/ui/composables/useAppearance';
import { applyThemeStyles } from '@/ui/lib/themeBridge';

export type WorkspaceTheme = {
    css: string | null;
    draft: boolean;
    published: boolean;
    off: boolean;
    settingsUrl: string;
};

let pageCss: string | null = null;
let preview: string | null = null;
const listeners = new Set<() => void>();

/** CSS being typed in Settings › Theme, shown before it's saved (Vue's `themePreview` ref). */
export const themePreview = {
    get value(): string | null {
        return preview;
    },
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
};

export function useThemePreview(): string | null {
    return useSyncExternalStore(themePreview.subscribe, () => preview, () => null);
}

export { forcedAppearance };

function applyAppearance(css: string | null): void {
    const forced = forcedAppearance(css);
    const root = document.documentElement;
    if ((root.dataset.themeAppearance ?? null) === forced) return;
    if (forced) root.dataset.themeAppearance = forced;
    else delete root.dataset.themeAppearance;
    updateTheme(getStoredAppearance() || 'system');
}

function apply(): void {
    if (typeof document === 'undefined') return;
    const css = preview ?? pageCss;
    applyAppearance(css);
    applyThemeStyles(document, css);
}

function fromPage(props: Record<string, unknown>): void {
    const theme = props.workspaceTheme as WorkspaceTheme | null | undefined;
    pageCss = theme && !theme.off ? theme.css : null;
    apply();
}

export function setThemePreview(css: string | null): void {
    preview = css;
    listeners.forEach((l) => l());
    apply();
}

/** Keeps the workspace's custom CSS in step with the page, so it applies on dashboard pages and nowhere else. */
export function initializeWorkspaceTheme(initial: Record<string, unknown>): void {
    fromPage(initial);
    router.on('navigate', (event) => fromPage(event.detail.page.props));
    router.on('success', (event) => fromPage(event.detail.page.props));
}
