/**
 * Inline routes for tests (Laravel tests' `Route::post('test/...', fn ...)->middleware([...])`).
 *
 *   testRoute('post', 'test/view-as/{user}', async (req, { user }) => ..., {
 *       name: 'test.view-as', middleware: ['web', 'auth', 'verified', 'can:viewAdmin'], bindings: { user: 'App\\Models\\User' },
 *   });
 *
 * Group names and aliases expand like bootstrap/app.php (port/manifest/middleware.json),
 * and the priority list orders the stack like Laravel's SortedMiddleware.
 */
import fs from 'node:fs';
import path from 'node:path';
import { addRoute } from '@/server/http/router';
import { registerClosure, registerController, closureKey, splitAction } from '@/server/http/handlers';
import type { Handler, RouteDef } from '@/server/http/types';

interface MiddlewareManifest {
    groups: Record<string, string[]>;
    aliases: Record<string, string>;
    priority: string[];
}

let manifest: MiddlewareManifest | null = null;
function mw(): MiddlewareManifest {
    manifest ??= JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../port/manifest/middleware.json'), 'utf8')) as MiddlewareManifest;
    return manifest;
}

/** Expand groups/aliases into class names with parameters ('App\\...\\ThrottlePerRoute:10,1'). */
export function expandMiddleware(list: string[]): string[] {
    const { groups, aliases } = mw();
    const out: string[] = [];
    const add = (spec: string) => {
        const [name, params] = spec.split(/:(.*)/s);
        if (groups[name]) {
            groups[name].forEach(add);
            return;
        }
        const cls = aliases[name] ?? name;
        out.push(params ? `${cls}:${params}` : cls);
    };
    list.forEach(add);
    return out;
}

/** Reorder the middleware that appear in the priority list into priority order (others keep their place). */
export function sortMiddleware(list: string[]): string[] {
    const { priority } = mw();
    const rank = (spec: string) => {
        const name = spec.split(':')[0];
        const i = priority.indexOf(name);
        if (i >= 0) return i;
        if (name.endsWith('\\Authenticate')) return priority.indexOf('Illuminate\\Contracts\\Auth\\Middleware\\AuthenticatesRequests');
        return -1;
    };
    const slots = list.map((m, i) => ({ m, i, r: rank(m) })).filter((x) => x.r >= 0);
    const sorted = [...slots].sort((a, b) => a.r - b.r || a.i - b.i);
    const out = [...list];
    slots.forEach((slot, k) => (out[slot.i] = sorted[k].m));
    return out;
}

export interface TestRouteOptions {
    name?: string;
    middleware?: string[];
    /** Implicit model bindings: param -> PHP model class. */
    bindings?: Record<string, string>;
    domain?: RouteDef['domain'];
    wheres?: Record<string, string>;
    /**
     * Serve the handler as this controller action ('App\\Http\\Controllers\\X@store') instead of a
     * closure, with the module's other exports (e.g. `audit`), so action-based checks see it.
     */
    action?: string;
    module?: Record<string, unknown>;
}

export function testRoute(method: string | string[], uri: string, handler: Handler, options: TestRouteOptions = {}): RouteDef {
    const methods = (Array.isArray(method) ? method : [method]).map((m) => m.toUpperCase());
    if (methods.includes('GET') && !methods.includes('HEAD')) methods.push('HEAD');
    const declared = options.middleware ?? [];
    const resolved = sortMiddleware([...expandMiddleware(declared), ...(Object.keys(options.bindings ?? {}).length && !declared.includes('web') ? ['Illuminate\\Routing\\Middleware\\SubstituteBindings'] : [])]);
    const def: Omit<RouteDef, 'order'> = {
        methods,
        uri: uri.replace(/^\/+/, ''),
        name: options.name ?? null,
        domain: options.domain ?? { cloud: null, 'self-hosted': null },
        action: options.action ?? 'Closure',
        middleware: declared,
        middlewareResolved: resolved,
        withoutMiddleware: [],
        wheres: options.wheres ?? {},
        bindingFields: {},
        modelBindings: options.bindings ?? {},
        defaults: {},
        editions: ['cloud', 'self-hosted'],
        page: null,
    };
    addRoute(def);
    if (options.action) {
        const { cls, method } = splitAction(options.action);
        registerController(cls, { ...(options.module ?? {}), [method]: handler });
    } else {
        registerClosure(closureKey(def), handler);
    }
    return def as RouteDef;
}
