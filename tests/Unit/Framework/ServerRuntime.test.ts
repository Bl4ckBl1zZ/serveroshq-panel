/**
 * One copy of the server code per process. Next.js entries load it through src/serverRuntime.ts
 * (the prebuilt `.server/` bundle, never bundled into a route), and once that loader has run, a
 * second copy of the server code fails as it loads instead of splitting classes, enum cases and
 * module state between copies. e2e/specs/single-server-copy.spec.ts checks the production build.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { serverModuleLoads } from '@/server/context';

const STRICT = Symbol.for('serveros.server.strict');
const RUNTIME = Symbol.for('serveros.server.runtime');
const FACTORY = Symbol.for('serveros.server.runtimeFactory');
const slots = globalThis as unknown as Record<symbol, unknown>;

afterEach(() => {
    delete slots[STRICT];
    vi.resetModules();
});

it('a second copy of the server code throws once the Next loader is in charge', async () => {
    expect(serverModuleLoads()).toBeGreaterThanOrEqual(1);
    slots[STRICT] = true;
    vi.resetModules();
    await expect(import('@/server/context')).rejects.toThrow('A second copy of the server code was loaded in this process.');
});

it('every copy of the loader hands out the one runtime, loaded once', async () => {
    const saved = { runtime: slots[RUNTIME], factory: slots[FACTORY] };
    let loads = 0;
    const runtime = { marker: 'the runtime' };
    delete slots[RUNTIME];
    slots[FACTORY] = async () => {
        loads++;
        return runtime;
    };
    try {
        const first = await import('@/serverRuntime');
        vi.resetModules();
        const second = await import('@/serverRuntime');
        expect(second).not.toBe(first);
        expect(await first.server()).toBe(runtime);
        expect(await second.server()).toBe(runtime);
        expect(loads).toBe(1);
    } finally {
        slots[RUNTIME] = saved.runtime;
        slots[FACTORY] = saved.factory;
    }
});

it('without a factory it loads the prebuilt bundle and turns strict mode on', async () => {
    const saved = { runtime: slots[RUNTIME], factory: slots[FACTORY], dir: process.env.SERVEROS_SERVER_DIR };
    delete slots[RUNTIME];
    delete slots[FACTORY];
    process.env.SERVEROS_SERVER_DIR = '/nonexistent/server-build';
    try {
        const { server } = await import('@/serverRuntime');
        expect(() => server()).toThrow('The server build is missing');
        expect(slots[STRICT]).toBe(true);
    } finally {
        slots[RUNTIME] = saved.runtime;
        slots[FACTORY] = saved.factory;
        if (saved.dir === undefined) delete process.env.SERVEROS_SERVER_DIR;
        else process.env.SERVEROS_SERVER_DIR = saved.dir;
    }
});
