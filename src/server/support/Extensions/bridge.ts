/**
 * How low-level modules (config, the translator, the ORM, the console kernel) reach the bound
 * Extensions without importing Extensions.ts, which imports half the app and would be an
 * import cycle. Extensions.ts sets the resolver when it loads; before that, and in a process
 * without packages, there is nothing to ask.
 *
 *   currentExtensions()?.modelCasts('App\\Models\\Workspace');
 *
 * It never makes the singleton: making it runs the packages' boot callbacks, which may read
 * config or translate, and that would come back here half made. The web server, the worker and
 * the console make it right after importing the package list.
 */
import type { Extensions } from './Extensions';

let resolver: (() => Extensions | null) | null = null;

export function setExtensionsResolver(resolve: () => Extensions | null): void {
    resolver = resolve;
}

/** The Extensions already bound in the container, or null. */
export function currentExtensions(): Extensions | null {
    return resolver ? resolver() : null;
}
