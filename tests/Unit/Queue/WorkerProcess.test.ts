/**
 * worker/index.ts, the process the self-hosted image runs as its queue and scheduler
 * containers (`npm run worker -- --only=queue`, `--only=scheduler`).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { workerParts } from '../../../worker/parts';

const root = path.resolve(import.meta.dirname, '../../..');
const tsx = path.join(root, 'node_modules/.bin/tsx');

it('runs both parts unless --only names one', () => {
    expect(workerParts([])).toEqual(['queue', 'scheduler']);
    expect(workerParts(['--only=queue'])).toEqual(['queue']);
    expect(workerParts(['--only=scheduler'])).toEqual(['scheduler']);
    expect(() => workerParts(['--only=web'])).toThrow('Unknown --only=web');
});

function run(args: string[], env: NodeJS.ProcessEnv): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(tsx, args, { cwd: root, env, stdio: 'ignore' });
        child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(' ')} exited ${code}`))));
    });
}

/** Starts the worker on a fresh SQLite database; resolves with its start line, once it has stopped on SIGTERM. */
async function start(args: string[]): Promise<string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-'));
    const env = {
        ...process.env,
        APP_BASE_PATH: root,
        DB_CONNECTION: 'sqlite',
        DB_DATABASE: path.join(dir, 'db.sqlite'),
        QUEUE_CONNECTION: 'database',
        CACHE_STORE: 'array',
        APP_KEY: 'base64:' + Buffer.alloc(32, 1).toString('base64'),
    };
    try {
        await run(['src/server/db/cli.ts', 'migrate'], env);
        return await new Promise<string>((resolve, reject) => {
            const child = spawn(tsx, ['worker/index.ts', ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
            let out = '';
            let line: string | null = null;
            const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
            child.stdout.on('data', (b: Buffer) => {
                out += b.toString();
                const found = /Worker started: .*/.exec(out)?.[0];
                if (found && line === null) {
                    line = found.trim();
                    child.kill('SIGTERM');
                }
            });
            child.stderr.on('data', (b: Buffer) => (out += b.toString()));
            child.on('exit', () => {
                clearTimeout(timer);
                if (line !== null) resolve(line);
                else reject(new Error(`no start line: ${out}`));
            });
        });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

it('starts with only the queue or only the scheduler, and stops on SIGTERM', async () => {
    expect(await start(['--only=queue'])).toBe('Worker started: queue [database:default], scheduler off.');
    expect(await start(['--only=scheduler'])).toBe('Worker started: queue off, scheduler on.');
}, 150_000);
