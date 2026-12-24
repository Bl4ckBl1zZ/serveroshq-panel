/**
 * What app.blade.php puts in the page head for a workspace theme, from the page's
 * `workspaceTheme` prop: the mode a theme made for one mode forces (`data-theme-appearance`,
 * and the dark class), the `<style id="workspace-theme-bridge">` that maps its colours onto
 * the --dash-* tokens, and the `<style id="workspace-theme">` text with `<` escaped so the
 * CSS can't close the tag. The root layout renders it; tests/Feature/DashboardTheme checks it.
 * The server layout and the tests both load it.
 */
import { forcedAppearance } from '@/appearance';
import { themeBridgeCss } from './themeBridge';

export interface WorkspaceThemeHead {
    /** The theme's `--theme-appearance`, when it sets one. */
    appearance: 'dark' | 'light' | null;
    /** The `<style id="workspace-theme-bridge">` contents, or null when the theme sets no colour it maps. */
    bridge: string | null;
    /** The `<style id="workspace-theme">` contents, or null when there is no theme CSS. */
    style: string | null;
}

export function workspaceThemeHead(workspaceTheme: unknown): WorkspaceThemeHead {
    const css = String((workspaceTheme as { css?: string | null } | null | undefined)?.css ?? '');
    return {
        appearance: forcedAppearance(css),
        bridge: themeBridgeCss(css) || null,
        style: css ? css.replace(/</g, '\\3c ') : null,
    };
}
