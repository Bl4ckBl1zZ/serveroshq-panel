/**
 * What app.blade.php puts in the page head for the new dashboard's phone layout: the viewport that
 * reaches under the notch and the ground colour for the browser's own bars. The root layout exports
 * it as its viewport; tests/Feature/MobileLayout checks it.
 */
import type { Viewport } from 'next';
import type { Appearance } from '@/appearance';
import { startsOnNewDesign } from './newDesign';
import { savedAppearance } from './savedAppearance';
import { workspaceThemeHead } from './workspaceThemeHead';

type Page = { component?: string; props?: Record<string, unknown> } | null | undefined;

const GROUND = { light: '#f4f4f8', dark: '#0e0d14' };

/** Whether this page gets the phone layout (html.mobile-ui). */
export function hasMobileLayout(page: Page): boolean {
    const component = page?.component ?? '';

    return component.startsWith('workspace/') && startsOnNewDesign(component, page?.props?.auth) && page?.props?.mobileLayout === true;
}

/** `cookie` is the mode kept in the appearance cookie. Next adds the width and the initial scale itself. */
export function mobileLayoutViewport(page: Page, cookie: Appearance | null): Viewport {
    if (!hasMobileLayout(page)) return {};

    const chosen = savedAppearance(page?.props ?? {}) ?? cookie;
    const mode = workspaceThemeHead(page?.props?.workspaceTheme).appearance ?? (chosen === 'system' ? null : chosen);

    return {
        // The phone layout draws under the notch and the home indicator and pads itself with the
        // safe-area insets, which iOS only reports with viewport-fit=cover.
        viewportFit: 'cover',
        themeColor: mode
            ? GROUND[mode]
            : [
                  { color: GROUND.light, media: '(prefers-color-scheme: light)' },
                  { color: GROUND.dark, media: '(prefers-color-scheme: dark)' },
              ],
    };
}
