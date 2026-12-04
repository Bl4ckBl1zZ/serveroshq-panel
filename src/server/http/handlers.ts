/**
 * Resolves a route's action to a handler, by convention:
 *
 *   App\Http\Controllers\Settings\ProfileController@edit
 *     -> src/server/http/controllers/Settings/ProfileController.ts, export `edit`
 *   App\Http\Controllers\DaemonInstallScriptController   (invokable)
 *     -> export `__invoke`
 *   Laravel\Fortify\Http\Controllers\AuthenticatedSessionController@store
 *     -> src/server/http/controllers/vendor/Laravel/Fortify/Http/Controllers/AuthenticatedSessionController.ts
 *   Closure routes -> src/server/http/closures/<file>.ts with `export const routeKey = '<name>'`
 *     (route name, or 'METHOD uri' for unnamed routes) and `export const handler`.
 *
 * Missing modules/exports, or exports wrapped in `notPorted(...)`, answer 501 so
 * parity can count them. `npm run gen` rebuilds the generated indexes.
 */
import { closureModules, controllerModules } from './handlers.generated';
import { inertia } from './inertia';
import { HttpException } from './responses';
import { isNotPorted, notPorted, type Handler, type RouteDef } from './types';

export function controllerModulePath(phpClass: string): string {
    const app = 'App\\Http\\Controllers\\';
    const rel = phpClass.startsWith(app) ? phpClass.slice(app.length) : `vendor\\${phpClass}`;
    return rel.replace(/\\/g, '/');
}

export function closureKey(def: Pick<RouteDef, 'name' | 'methods' | 'uri'>): string {
    return def.name ?? `${def.methods[0]} ${def.uri}`;
}

export function splitAction(action: string): { cls: string; method: string } {
    const [cls, method] = action.includes('@') ? action.split('@', 2) : [action, '__invoke'];
    return { cls, method };
}

const notPortedHandler = (what: string): Handler =>
    notPorted(what, () => {
        throw new HttpException(501, `Not ported: ${what}`);
    });

/** Route::inertia(uri, component, props). */
const inertiaRouteHandler: Handler = (req) => {
    const def = req.route!.def;
    return inertia(def.defaults.component ?? '', {});
};

/** Closures registered at runtime (tests' inline routes, extensions), by closure key. */
const runtimeClosures = new Map<string, Handler>();

/** Route::get('x', fn ...) at runtime: pair with addRoute() from router.ts (action 'Closure'). */
export function registerClosure(key: string, handler: Handler): void {
    runtimeClosures.set(key, handler);
}

export function forgetRuntimeClosures(): void {
    runtimeClosures.clear();
    runtimeControllers.clear();
}

/** Controller modules registered at runtime (tests' probe controllers), by PHP class. */
const runtimeControllers = new Map<string, () => Promise<unknown>>();

export function registerController(phpClass: string, module: Record<string, unknown>): void {
    runtimeControllers.set(phpClass, async () => module);
}

/** The module loader for a controller class: runtime registrations first, then the generated index. */
export function controllerModule(phpClass: string): (() => Promise<unknown>) | undefined {
    return runtimeControllers.get(phpClass) ?? controllerModules[phpClass];
}

export async function resolveHandler(def: RouteDef): Promise<Handler> {
    if (def.action === 'Inertia\\Controller') return inertiaRouteHandler;
    if (def.action === 'Closure') {
        const runtime = runtimeClosures.get(closureKey(def));
        if (runtime) return runtime;
        const key = def.uri.startsWith('api/v1') && def.defaults.tool ? 'api.v1.tool' : closureKey(def);
        const load = closureModules[key];
        if (!load) return notPortedHandler(`Closure ${key}`);
        const mod = (await load()) as { handler?: Handler; toolPorted?: (name: string) => Promise<boolean> };
        // An /api/v1 route is ported once its MCP tool is (closures/apiV1Tool.ts).
        if (mod.toolPorted && !(await mod.toolPorted(String(def.defaults.tool)))) return notPortedHandler(`MCP tool ${String(def.defaults.tool)}`);
        return mod.handler && !isNotPorted(mod.handler) ? mod.handler : notPortedHandler(`Closure ${key}`);
    }
    const { cls, method } = splitAction(def.action);
    const load = controllerModule(cls);
    if (!load) return notPortedHandler(def.action);
    const mod = (await load()) as Record<string, unknown>;
    const fn = mod[method];
    if (typeof fn !== 'function' || isNotPorted(fn)) return notPortedHandler(def.action);
    return fn as Handler;
}

/** Whether a route has a real handler (parity / registry status). */
export async function isRoutePorted(def: RouteDef): Promise<boolean> {
    if (def.action === 'Inertia\\Controller') return true;
    try {
        return !isNotPorted(await resolveHandler(def));
    } catch {
        return false;
    }
}
