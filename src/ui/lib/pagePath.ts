/** pagePath() in resources/js/components/workspace/AssistantPanel.vue: a link to this panel as a path, null for any other. */
export function pagePath(url: string | null | undefined): string | null {
    if (!url || typeof window === 'undefined') return null;
    try {
        const target = new URL(url, window.location.href);
        return target.origin === window.location.origin ? target.pathname + target.search : null;
    } catch {
        return null;
    }
}
