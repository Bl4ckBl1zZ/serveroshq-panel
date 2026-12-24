/**
 * App\Support\Theme\ThemeBridge and resources/js/lib/themeBridge.ts. The dashboard reads
 * --dash-* tokens, while themes and templates set --ds-* variables, so a theme gets a small
 * stylesheet before its own that maps the ones it sets. The root layout renders it and the
 * live preview updates it, both from this one copy of the map (upstream sends it to the
 * browser in a `bridgeMap` prop because its server is PHP).
 */
export const BRIDGE_ID = 'workspace-theme-bridge';
export const STYLE_ID = 'workspace-theme';

/** --dash-* token name (without the prefix) => CSS value using a --ds-* variable. */
export const THEME_BRIDGE: Record<string, string> = {
    'fg-primary': 'var(--ds-text)',
    'fg-secondary': 'var(--ds-text-secondary)',
    'fg-tertiary': 'var(--ds-text-muted)',
    'fg-muted': 'var(--ds-text-muted)',
    'fg-faint': 'var(--ds-text-faint)',
    'bg-sidebar': 'var(--ds-sidebar)',
    'bg-ground': 'var(--ds-sidebar)',
    'bg-main': 'var(--ds-frame)',
    'bg-canvas': 'var(--ds-panel)',
    'bg-card': 'var(--ds-card)',
    'bg-card-footer': 'var(--ds-subtle)',
    'bg-raised': 'var(--ds-button-bg, var(--ds-hover))',
    'bg-hover': 'var(--ds-hover)',
    'bg-well': 'var(--ds-subtle)',
    'bg-field': 'var(--ds-field)',
    'bg-field-readonly': 'var(--ds-subtle)',
    'bg-control': 'var(--ds-button-bg, var(--ds-card))',
    'bg-tile': 'var(--ds-subtle)',
    'bg-badge': 'var(--ds-active)',
    'bg-checkbox': 'var(--ds-card)',
    'bg-avatar': 'var(--ds-avatar)',
    'bg-pill': 'var(--ds-card)',
    'bg-tray': 'var(--ds-subtle)',
    'bg-tray-panel': 'var(--ds-card)',
    edge: 'var(--ds-border)',
    'edge-cell': 'var(--ds-divider)',
    'edge-tabs': 'var(--ds-divider)',
    'edge-card': 'var(--ds-border)',
    'edge-row': 'var(--ds-divider)',
    'edge-control': 'var(--ds-border-strong)',
    'edge-field': 'var(--ds-border-strong)',
    'edge-strong': 'var(--ds-border-stronger)',
    'edge-tray': 'var(--ds-border)',
    'edge-tray-panel': 'var(--ds-border)',
    'edge-panel': 'var(--ds-border)',
    'edge-tile': 'var(--ds-border-strong)',
    'edge-checkbox': 'var(--ds-border-stronger)',
    'edge-checkbox-hover': 'var(--ds-border-hover)',
    tree: 'var(--ds-border-stronger)',
    underline: 'var(--ds-text)',
    blue: 'var(--ds-accent)',
    'blue-text': 'var(--ds-primary-text)',
    'blue-from': 'var(--ds-primary-bg)',
    'blue-to': 'var(--ds-primary-bg)',
    'blue-hover-from': 'var(--ds-primary-bg-hover)',
    'blue-hover-to': 'var(--ds-primary-bg-hover)',
    'button-from': 'var(--ds-button-bg, var(--ds-card))',
    'button-to': 'var(--ds-button-bg, var(--ds-card))',
    'button-text': 'var(--ds-button-text, var(--ds-text))',
    'button-hover-from': 'var(--ds-hover)',
    'button-hover-to': 'var(--ds-hover)',
    live: 'var(--ds-green)',
    deploying: 'var(--ds-blue)',
    pending: 'var(--ds-amber)',
    down: 'var(--ds-red)',
    stopped: 'var(--ds-text-faint)',
};

/**
 * The bridge rule for a theme, with only the tokens that use a --ds-* variable the theme sets.
 * Empty when the theme sets none of them.
 */
export function themeBridgeCss(css: string | null): string {
    const set = new Set(css?.match(/(?<![a-z0-9-])--ds-[a-z-]+(?=\s*:)/gi)?.map((name) => name.toLowerCase()));
    const lines = Object.entries(THEME_BRIDGE)
        .filter(([, value]) => value.match(/--ds-[a-z-]+/g)?.some((name) => set.has(name)))
        .map(([token, value]) => `    --dash-${token}: ${value};`);

    // :root and not html:root, so a theme's own :root { --dash-*: ... } wins by coming later.
    return lines.length === 0 ? '' : `:root {\n${lines.join('\n')}\n}`;
}

function styleWith(document: Document, id: string, css: string): HTMLElement {
    let style = document.getElementById(id);
    if (!style) {
        style = document.createElement('style');
        style.id = id;
    }
    if (style.textContent !== css) style.textContent = css;
    return style;
}

/** Keeps the bridge and the workspace theme styles in the right order. */
export function applyThemeStyles(document: Document, css: string | null): void {
    const bridge = themeBridgeCss(css);
    if (!css) document.getElementById(STYLE_ID)?.remove();
    if (!bridge) document.getElementById(BRIDGE_ID)?.remove();
    if (!css) return;

    // Last in <head>, with the bridge just before it, so the theme wins over
    // stylesheets added later and its @import rules stay first in their sheet.
    const style = styleWith(document, STYLE_ID, css);
    if (style !== document.head.lastElementChild) document.head.append(style);
    if (!bridge) return;
    const bridgeStyle = styleWith(document, BRIDGE_ID, bridge);
    if (bridgeStyle.nextElementSibling !== style) document.head.insertBefore(bridgeStyle, style);
}
