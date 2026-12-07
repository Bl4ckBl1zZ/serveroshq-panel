/**
 * Vitest setup (every test file): phpunit.xml env, then TestCase + RefreshDatabase per test.
 */
import { afterEach, beforeEach } from 'vitest';
import { applyTestEnv } from './harness/env';

applyTestEnv();

// Next's entries (src/proxy.ts, src/app) load the server code through src/serverRuntime.ts, which
// reads the prebuilt `.server/` bundle; under Vitest they get the TypeScript source instead.
(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.server.runtimeFactory')] = () => import('@/server/runtime');

const { setUpTest, tearDownTest } = await import('./harness/lifecycle');
// The panel's own providers (single sign-on) register into every Extensions a test makes.
await import('@/server/providers');

beforeEach(async () => {
    await setUpTest();
});

afterEach(async () => {
    await tearDownTest();
});
