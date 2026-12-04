/**
 * The server code, loaded once per process (see src/server/runtime.ts for why).
 *
 *   const s = await server();
 *   await s.bootHttp();
 *
 * Next.js never bundles src/server: this loads `.server/runtime.mjs` (built by
 * `scripts/build-server.mjs`, which `npm run build` and `npm run dev` run) with Node's own
 * import, so the proxy, the page render and the /dispatch handler share one module graph.
 * Files under src/app, src/ui and src/proxy.ts import only types from `@/server/*`.
 *
 * SERVEROS_SERVER_DIR points at another build folder. Vitest installs a factory that imports
 * the TypeScript source instead (tests/setup.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Runtime from './server/runtime';

export type ServerRuntime = typeof Runtime;

const RUNTIME = Symbol.for('serveros.server.runtime');
const FACTORY = Symbol.for('serveros.server.runtimeFactory');
const STRICT = Symbol.for('serveros.server.strict');

type Slots = {
    [RUNTIME]?: Promise<ServerRuntime>;
    [FACTORY]?: () => Promise<ServerRuntime>;
    [STRICT]?: boolean;
};

function runtimeFile(): string {
    const configured = process.env.SERVEROS_SERVER_DIR;
    const candidates = configured
        ? [path.resolve(/*turbopackIgnore: true*/ process.cwd(), configured)]
        : [path.resolve(/*turbopackIgnore: true*/ process.cwd(), '.server'), path.resolve(/*turbopackIgnore: true*/ process.cwd(), 'next', '.server')];
    for (const dir of candidates) {
        const file = path.join(dir, 'runtime.mjs');
        if (fs.existsSync(/*turbopackIgnore: true*/ file)) return file;
    }
    throw new Error(`The server build is missing (looked in ${candidates.join(', ')}). Run \`node scripts/build-server.mjs\` (npm run build does).`);
}

export function server(): Promise<ServerRuntime> {
    const slots = globalThis as unknown as Slots;
    if (!slots[RUNTIME]) {
        const factory = slots[FACTORY];
        if (factory) {
            slots[RUNTIME] = factory();
        } else {
            // From here on a second copy of the server code throws as it loads (src/server/context.ts).
            slots[STRICT] = true;
            const url = pathToFileURL(runtimeFile()).href;
            slots[RUNTIME] = import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as Promise<ServerRuntime>;
        }
        slots[RUNTIME]!.catch(() => {
            slots[RUNTIME] = undefined;
        });
    }
    return slots[RUNTIME]!;
}
