/**
 * End-to-end checks of the ported slice in a real browser.
 *
 *   npm run build && npm run e2e          # against `next start` on a fresh seeded SQLite file
 *   ORACLE_URL=http://localhost:8011 npm run e2e -- --project=laravel
 *       # the same screenshots from the Laravel app (port/PORTING_GUIDE.md §11)
 *
 * Screenshots go to e2e/.results/screenshots/slice/<project>-<step>.png (port/screenshots/slice with ORACLE_URL).
 */
import { defineConfig, devices } from '@playwright/test';

const port = process.env.E2E_PORT ?? '3399';
const oracle = process.env.ORACLE_URL;

export default defineConfig({
    testDir: './specs',
    outputDir: './.results/test-results',
    fullyParallel: false,
    workers: 1,
    retries: 0,
    timeout: 60_000,
    reporter: [['list']],
    use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        trace: 'retain-on-failure',
    },
    projects: [
        { name: 'next', use: { baseURL: `http://localhost:${port}` } },
        ...(oracle ? [{ name: 'laravel', use: { baseURL: oracle } }] : []),
    ],
    webServer: oracle && process.env.E2E_SKIP_SERVER
        ? undefined
        : {
              command: 'node e2e/serve.mjs',
              cwd: '..', // the repo root (relative to this file)
              url: `http://localhost:${port}/login`,
              reuseExistingServer: !process.env.CI,
              timeout: 600_000,
              stdout: 'pipe',
              stderr: 'pipe',
          },
});
