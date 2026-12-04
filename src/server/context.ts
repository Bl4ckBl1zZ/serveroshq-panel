/**
 * Request-scoped state (Laravel's request()/auth()/app()->getLocale() lived on the
 * container per request; here it lives in AsyncLocalStorage).
 *
 * Never import `next/headers` here: this module runs in route handlers, page
 * server components, the worker and tests alike.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface Scope {
    /** Arbitrary per-scope values (`scoped('locale')`, the request, the user, the workspace...). */
    values: Map<string, unknown>;
}

/**
 * One store per process, on globalThis: a production build gives each route bundle its own copy
 * of this module, and a listener registered by one copy must see the request another copy runs.
 */
const shared = globalThis as unknown as Record<symbol, { storage: AsyncLocalStorage<Scope>; rootScope: Scope } | undefined>;
const state = (shared[Symbol.for('serveros.context')] ??= { storage: new AsyncLocalStorage<Scope>(), rootScope: { values: new Map() } });

/**
 * How many copies of the server code this process has loaded. Every server module graph
 * includes this module, so a second copy (a bundler giving an entry its own) counts 2. Under
 * Next.js the server code is loaded once (src/server/runtime.ts); src/serverRuntime.ts sets the
 * strict flag first, so a second copy fails loudly instead of splitting classes and state.
 */
const counters = globalThis as unknown as Record<symbol, number | boolean | undefined>;
const LOADS = Symbol.for('serveros.server.loads');
counters[LOADS] = Number(counters[LOADS] ?? 0) + 1;
if (counters[Symbol.for('serveros.server.strict')] === true && Number(counters[LOADS]) > 1) {
    throw new Error('A second copy of the server code was loaded in this process. Next.js entries must reach src/server only through src/serverRuntime.ts.');
}

export function serverModuleLoads(): number {
    return Number(counters[LOADS] ?? 0);
}
const storage = state.storage;
/** Values used outside any scope (worker jobs, tests that call code directly). */
const rootScope: Scope = state.rootScope;

/** Run `fn` inside a fresh scope (one per HTTP request / job / command). */
export function runScoped<T>(fn: () => T, initial?: Record<string, unknown>): T {
    const scope: Scope = { values: new Map(Object.entries(initial ?? {})) };
    return storage.run(scope, fn);
}

export function currentScope(): Scope {
    return storage.getStore() ?? rootScope;
}

export function scoped<T>(key: string): T | undefined;
export function scoped<T>(key: string, fallback: T): T;
export function scoped<T>(key: string, fallback?: T): T | undefined {
    const values = currentScope().values;
    return values.has(key) ? (values.get(key) as T) : fallback;
}

export function setScoped(key: string, value: unknown): void {
    currentScope().values.set(key, value);
}

export function forgetScoped(key: string): void {
    currentScope().values.delete(key);
}

/** Clears values set outside any request scope (tests call this between cases). */
export function resetRootScope(): void {
    rootScope.values.clear();
}
