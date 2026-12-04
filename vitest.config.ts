import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: { tsconfigPaths: true },
    test: {
        environment: 'node',
        // tests/Redis needs a real Redis (npm run test:redis); the same cases run on a fake in tests/Unit.
        include: process.env.VITEST_REDIS ? ['tests/Redis/**/*.test.ts'] : ['tests/**/*.test.ts'],
        exclude: process.env.VITEST_REDIS ? [] : ['tests/Redis/**', 'node_modules/**'],
        setupFiles: ['tests/setup.ts'],
        globals: false,
        pool: 'forks',
        testTimeout: 20000,
        hookTimeout: 30000,
        server: { deps: { external: ['better-sqlite3'] } },
    },
});
