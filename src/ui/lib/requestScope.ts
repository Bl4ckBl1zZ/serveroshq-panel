/**
 * The page, route hosts and client env of the request being rendered on the
 * server. One module instance serves every request there, so PageRenderer
 * can't keep them in module variables: a render that suspends would resume
 * with another request's values (and its workspace links). It enters them
 * into an AsyncLocalStorage instead (Next puts the class on globalThis), which
 * follows the render through React's suspends and retries. In the browser
 * there is one page at a time and the modules keep their own variables.
 */
import type { ClientEnv } from './clientEnv';
import type { RouteConfig } from './route';

export interface RequestScope {
    page: { component: string; url: string; props: Record<string, unknown> };
    routes: RouteConfig;
    env?: ClientEnv;
}

interface Storage {
    getStore(): RequestScope | undefined;
    enterWith(scope: RequestScope): void;
}

// On globalThis so a second copy of this module (another bundle layer) shares it.
const KEY = Symbol.for('serveros.requestScope');

function storage(): Storage | null {
    if (typeof window !== 'undefined') return null;
    const g = globalThis as { [KEY]?: Storage; AsyncLocalStorage?: new () => Storage };
    if (!g[KEY] && typeof g.AsyncLocalStorage === 'function') g[KEY] = new g.AsyncLocalStorage();
    return g[KEY] ?? null;
}

/** Server only: makes `scope` the request's for the rest of this render. False where there is no AsyncLocalStorage. */
export function enterRequestScope(scope: RequestScope): boolean {
    const s = storage();
    if (!s) return false;
    s.enterWith(scope);
    return true;
}

/** The scope of the server render in progress; undefined in the browser. */
export function requestScope(): RequestScope | undefined {
    return storage()?.getStore();
}
