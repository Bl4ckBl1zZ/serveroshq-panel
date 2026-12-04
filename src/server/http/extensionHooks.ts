/**
 * The HTTP-facing slots of App\Support\Extensions\Extensions that the middleware and
 * shared props read. They read the bound `extensions()` instance (fresh per test, like
 * Laravel's container), so a package registers through it:
 *
 *   extensions().addMiddleware(Extensions.WEB, myMiddleware);
 *   extensions().addSharedProps((req) => ({ plan: ... }));
 *
 * Middleware slots hold names; `registerMiddleware(name, fn)` is how a package (or a test)
 * gives a middleware a class-like name the kernel can resolve, as Laravel resolves a class.
 */
import { extensions } from '@/server/support/Extensions/Extensions';
import type { Request } from './Request';
import type { Middleware } from './types';

export const WEB = 'web';
export const WEB_END = 'web-end';

const namedKey = Symbol.for('serveros.http.namedMiddleware');
const named: Map<string, Middleware> = ((globalThis as unknown as Record<symbol, Map<string, Middleware>>)[namedKey] ??= new Map());

/** Give a middleware function a name (a package's middleware class). */
export function registerMiddleware(name: string, middleware: Middleware): void {
    named.set(name, middleware);
}

/** A middleware registered by name, if any. */
export function namedMiddleware(name: string): Middleware | undefined {
    return named.get(name);
}

/** Resolves names the named registry doesn't know (set by the middleware registry, to avoid an import cycle). */
let fallbackResolver: ((name: string) => Middleware) | null = null;
export function setMiddlewareResolver(resolve: (name: string) => Middleware): void {
    fallbackResolver = resolve;
}

function resolveNamed(name: string): Middleware {
    const found = named.get(name);
    if (found) return found;
    if (fallbackResolver) return fallbackResolver(name);
    throw new Error(`Middleware [${name}] is not registered.`);
}

/** RunPackageWebMiddleware's slot: the slot's middleware, in order. */
export function extensionMiddleware(slot: string): Middleware[] {
    return extensions().middleware(slot).map(resolveNamed);
}

export function offLimitsMessage(route: string | null): string | null {
    return extensions().offLimitsMessage(route);
}

/** Extra account routes that leave custom domains (BindCustomDomainSession). */
export function accountRoutes(): string[] {
    return extensions().accountRoutes();
}

export async function sharedPropsFor(req: Request): Promise<Record<string, unknown>> {
    return extensions().sharedPropsFor(req);
}
