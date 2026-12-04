/**
 * The e2e server: a fresh SQLite file, migrated and seeded, then `next start`
 * on E2E_PORT (default 3399). Builds first when there is no production build.
 * Playwright starts it (e2e/playwright.config.ts); run it by hand to browse
 * the same data:  node e2e/serve.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const port = process.env.E2E_PORT ?? '3399';
const dir = path.join(root, 'e2e/.results');
const database = path.join(dir, 'e2e.sqlite');

fs.mkdirSync(dir, { recursive: true });
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(database + suffix, { force: true });

const env = {
    ...process.env,
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: database,
    APP_URL: `http://localhost:${port}`,
    SESSION_DRIVER: 'database',
    CACHE_STORE: 'database',
    QUEUE_CONNECTION: 'sync',
};

const run = (args) => execFileSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
const bin = (name) => path.join(root, 'node_modules', '.bin', name);

// `npm run build` builds both: the server code (.server/, which next start loads) and .next/.
if (!fs.existsSync(path.join(root, '.server/runtime.mjs'))) run(['scripts/build-server.mjs']);
if (!fs.existsSync(path.join(root, '.next/BUILD_ID'))) {
    execFileSync(bin('next'), ['build'], { cwd: root, env, stdio: 'inherit' });
}
run(['--import', 'tsx', 'src/server/db/cli.ts', 'migrate']);
run(['--import', 'tsx', 'scripts/seed.ts']);
run(['--import', 'tsx', 'e2e/fixtures.ts']);

const server = spawn(bin('next'), ['start', '-p', port], { cwd: root, env, stdio: 'inherit' });
const stop = () => server.kill('SIGTERM');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => process.exit(code ?? 0));
