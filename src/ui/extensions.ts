/**
 * The client half of the extensions seam (App\Support\Extensions, docs/extensions.md): what the
 * Vue app read with `import.meta.glob('vendor/serveroshq/*\/resources/js/...')`, now filled by
 * the package UI entries in `src/ui/packages.ts` (see `@/ui/packageRegistry`).
 *
 *   packageModules('slots/auth/Login')   // the Login slot parts: path -> component (glob { eager, import: 'default' })
 *   packageModules('slots')              // every slot part
 *   packageModules('oauth')              // resources/js/oauth/*.ts: path -> module ({ default: copy })
 *   packageModules('trialCards')         // resources/js/trialCards.ts
 *   packagePage('workspace/settings/Sso')   // a package page's loader (the panel's own page wins)
 *
 * Paths look like the glob's: `vendor/serveroshq/<package>/resources/js/<kind>/...`.
 */
import './packages';
import { packageFiles, packagePages, packageRootViews, registerPackage, type PackagePageLoader, type RootView } from './packageRegistry';

export { registerPackage };

const RESOURCES = '/resources/js/';

/** `import.meta.glob(<package path for kind>, { eager: true })`: path -> module (slots: the default export). */
export function packageModules<T = unknown>(kind: string): Record<string, T> {
    const slots = kind === 'slots' || kind.startsWith('slots/');
    const found: Record<string, T> = {};
    for (const [path, module] of packageFiles) {
        const at = path.indexOf(RESOURCES);
        if (at === -1) continue;
        const rest = path.slice(at + RESOURCES.length);
        if (!(rest.startsWith(kind + '/') || rest.replace(/\.[^./]+$/, '') === kind)) continue;
        found[path] = (slots ? module.default : module) as T;
    }
    return found;
}

/**
 * The first form of the seam: modules for one kind, by path (`'resources/js/oauth/acme.ts': { default: copy }`).
 * Slot parts are components (the glob's `import: 'default'`). Prefer `registerPackage()`.
 */
export function registerPackageModules(kind: string, modules: Record<string, unknown>): void {
    const slots = kind === 'slots' || kind.startsWith('slots/');
    const files: Record<string, { default?: unknown }> = {};
    for (const [path, module] of Object.entries(modules)) {
        files[path.replace(/^.*?(?=resources\/js\/)/, '')] = slots ? { default: module } : (module as { default?: unknown });
    }
    registerPackage('serveroshq/registered', { modules: files });
}

/** The loader of a package page by its Inertia name, or null. */
export function packagePage(name: string): PackagePageLoader | null {
    return packagePages.get(name) ?? null;
}

/** A package's root view by name (`rootViews` in registerPackage), or null: the panel's own layout. */
export function packageRootView(name: string): RootView | null {
    return name === 'app' ? null : (packageRootViews.get(name) ?? null);
}
