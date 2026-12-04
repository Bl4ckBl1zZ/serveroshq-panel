/**
 * The store behind the client half of the extensions seam (docs/extensions.md). The Vue app
 * found a package's UI with `import.meta.glob('vendor/serveroshq/*\/resources/js/...')`; a
 * package's UI entry registers the same files here instead, by their path in the package:
 *
 *   import { registerPackage } from '@/ui/packageRegistry';
 *   import * as Banner from './slots/auth/Login/notices/Banner';
 *   import tickets from './oauth/tickets';
 *
 *   registerPackage('serveroshq/acme', {
 *       modules: {
 *           'resources/js/slots/auth/Login/notices/Banner.tsx': Banner,   // { default: Component }
 *           'resources/js/oauth/tickets.ts': { default: tickets },
 *           'resources/js/trialCards.ts': { default: trialCardsCopy },
 *       },
 *       pages: {
 *           'resources/js/pages/workspace/Ledger.tsx': () => import('./pages/workspace/Ledger'),
 *       },
 *       translations: { de: () => import('../lang/de.json') },
 *   });
 *
 * and lists that entry in `src/ui/packages.ts`, which `@/ui/extensions` loads before any
 * consumer reads. Import `registerPackage` from here, not from `@/ui/extensions` (that one
 * imports the package list, so a package entry importing it would be a cycle).
 */
import type { ComponentType, ReactNode } from 'react';
import type { InertiaPage } from '@/server/http/inertia';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PackagePageLoader = () => Promise<{ default: ComponentType<any> }>;

export interface PackageUi {
    /** Eager modules by their path in the package (`resources/js/...`), as `import.meta.glob(..., { eager: true })` gave them. */
    modules?: Record<string, { default?: unknown; [name: string]: unknown }>;
    /** Lazy pages by their path in the package (`resources/js/pages/<name>.tsx`), named like the panel's own. */
    pages?: Record<string, PackagePageLoader>;
    /**
     * Root views by name (a Blade root view such as `marketing`): the whole document, `<html>` and
     * all, for the pages a package site renders (Extensions::marketingSite()->rootView). The root
     * layout hands it the page and the rendered page as `children`.
     */
    rootViews?: Record<string, RootView>;
    /**
     * The package's `lang/{code}.json` lines by locale (the lines, or a loader for a separate
     * chunk), merged into the panel's for `trans()`. The panel's line wins when both have a key.
     * Only locales the panel has a file for are read, as the Vue build did.
     */
    translations?: Record<string, PackageLines | (() => Promise<{ default: PackageLines }>)>;
}

export type PackageLines = Record<string, string>;

export type RootView = ComponentType<{ page: InertiaPage; csrfToken: string | null; children?: ReactNode }>;

/** Root view name -> component. */
export const packageRootViews = new Map<string, RootView>();

/** Full path ('vendor/serveroshq/<package>/resources/js/...') -> module. */
export const packageFiles = new Map<string, { default?: unknown; [name: string]: unknown }>();
/** Page name ('workspace/settings/Sso') -> loader. */
export const packagePages = new Map<string, PackagePageLoader>();

const PAGE_FILE = /(?:^|\/)resources\/js\/pages\/(.+)\.(?:tsx|ts|jsx|js|vue)$/;

function fullPath(name: string, file: string): string {
    return `vendor/${name}/${file.replace(/^\/+/, '')}`;
}

/** Locale -> the packages' lines (or loaders), in the order they registered. */
export const packageTranslations = new Map<string, NonNullable<PackageUi['translations']>[string][]>();
let translationsVersion = 0;

/** Bumped whenever a package adds or the registry drops translations (the i18n cache key). */
export function packageTranslationsVersion(): number {
    return translationsVersion;
}

/** The packages' lines for a locale, a later package winning over an earlier one. */
export async function packageLines(locale: string): Promise<PackageLines> {
    const lines: PackageLines = {};
    for (const source of packageTranslations.get(locale) ?? []) {
        Object.assign(lines, typeof source === 'function' ? ((await source().catch(() => null))?.default ?? {}) : source);
    }
    return lines;
}

export function registerPackage(name: string, ui: PackageUi): void {
    for (const [locale, source] of Object.entries(ui.translations ?? {})) {
        packageTranslations.set(locale, [...(packageTranslations.get(locale) ?? []), source]);
        translationsVersion++;
    }
    for (const [file, module] of Object.entries(ui.modules ?? {})) {
        packageFiles.set(fullPath(name, file), module);
    }
    for (const [file, load] of Object.entries(ui.pages ?? {})) {
        const page = PAGE_FILE.exec(file)?.[1];
        if (page) packagePages.set(page, load);
    }
    for (const [view, component] of Object.entries(ui.rootViews ?? {})) packageRootViews.set(view, component);
}

/** Forget every registration (tests). */
export function clearPackages(): void {
    packageFiles.clear();
    packagePages.clear();
    packageRootViews.clear();
    packageTranslations.clear();
    translationsVersion++;
}
