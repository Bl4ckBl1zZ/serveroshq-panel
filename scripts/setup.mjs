/**
 * `npm run setup`: a working checkout from a fresh clone.
 *
 *   1. npm install
 *   2. .env from .env.example, unless there is one
 *   3. APP_KEY, when .env has none (`artisan key:generate`: `base64:` and 32 random bytes,
 *      the format Laravel wrote, so a key from a Laravel install keeps working)
 *   4. database/database.sqlite, when DB_CONNECTION is sqlite and the file isn't there
 *   5. migrations (`artisan migrate --force`)
 *   6. npm run build
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const windows = process.platform === 'win32';
const npm = windows ? 'npm.cmd' : 'npm';
// Node won't run a .cmd without a shell on Windows (CVE-2024-27980); the npm arguments are fixed.
const run = (cmd, args, shell = false) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell });
// tsx's JS entry under this node: node_modules/.bin/tsx is a .cmd shim on Windows.
const artisan = (...args) => run(process.execPath, [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/server/console/cli.ts', ...args]);
const say = (text) => console.log(`\n> ${text}`);

say('npm install');
run(npm, ['install', '--no-audit', '--no-fund'], windows);

const envFile = path.join(root, '.env');
if (!fs.existsSync(envFile)) {
    say('.env from .env.example');
    fs.copyFileSync(path.join(root, '.env.example'), envFile);
}

/** A value from .env (the last line for that key wins, as in dotenv). */
function envValue(key) {
    const lines = fs.readFileSync(envFile, 'utf8').split('\n').filter((l) => l.startsWith(`${key}=`));
    return lines.length ? lines[lines.length - 1].slice(key.length + 1).replace(/^(['"])(.*)\1$/, '$2').trim() : '';
}

if (envValue('APP_KEY') === '') {
    say('APP_KEY');
    artisan('key:generate', '--no-interaction');
}

if ((envValue('DB_CONNECTION') || 'sqlite') === 'sqlite') {
    const configured = envValue('DB_DATABASE');
    const file = configured === '' ? path.join(root, 'database', 'database.sqlite') : path.resolve(root, configured);
    if (configured !== ':memory:' && !fs.existsSync(file)) {
        say(`SQLite database at ${path.relative(root, file)}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '');
    }
}

say('migrations');
artisan('migrate', '--force', '--no-interaction');

say('npm run build');
run(npm, ['run', 'build'], windows);

console.log('\nReady: npm run dev');
