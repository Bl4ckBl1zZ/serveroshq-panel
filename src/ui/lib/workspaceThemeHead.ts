/**
 * What app.blade.php puts in the page head for a workspace theme, from the page's
 * `workspaceTheme` prop: the mode a theme made for one mode forces (`data-theme-appearance`,
 * and the dark class), and the `<style id="workspace-theme">` text with `<` escaped so the
 * CSS can't close the tag. The root layout renders it; tests/Feature/DashboardTheme checks it.
 * No imports: the server layout and the tests load it.
 */
export interface WorkspaceThemeHead {
    /** The theme's `--theme-appearance`, when it sets one. */
    appearance: 'dark' | 'light' | null;
    /** The `<style id="workspace-theme">` contents, or null when there is no theme CSS. */
    style: string | null;
}

export function workspaceThemeHead(workspaceTheme: unknown): WorkspaceThemeHead {
    const css = String((workspaceTheme as { css?: string | null } | null | undefined)?.css ?? '');
    const match = /--theme-appearance\s*:\s*(dark|light)\b/i.exec(css);
    return {
        appearance: match ? (match[1].toLowerCase() as 'dark' | 'light') : null,
        style: css ? css.replace(/</g, '\\3c ') : null,
    };
}
