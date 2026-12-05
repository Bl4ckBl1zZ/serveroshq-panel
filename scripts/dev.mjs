/**
 * `npm run dev`: the server build in watch mode (scripts/build-server.mjs), `next dev` and the
 * worker (queue and scheduler, worker/index.ts). Next loads the server code once per process
 * (src/serverRuntime.ts), so a change under src/server restarts `next dev` and the worker once
 * the rebuild is done; changes under src/ui and src/app reload in the browser as usual.
 * Arguments go to `next dev` (npm run dev -- -p 3001). DEV_WORKER=0 leaves the worker out.
 */
import { fork, spawn } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// The JS entries, run with this node: node_modules/.bin has .cmd shims on Windows, which spawn can't start.
const nextBin = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const tsxBin = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const args = process.argv.slice(2);
const withWorker = process.env.DEV_WORKER !== '0';

let next = null;
let worker = null;
let stopping = false;

function startWorker() {
    const child = spawn(process.execPath, [tsxBin, 'worker/index.ts'], { cwd: root, stdio: 'inherit' });
    child.restarting = false;
    // A worker that stops on its own (queue:restart, a timed out job) starts again, as a supervisor would.
    child.on('exit', () => {
        if (!stopping && !child.restarting) setTimeout(startWorker, 1000);
    });
    worker = child;
}

function restartWorker() {
    if (!withWorker) return;
    if (!worker) return startWorker();
    const old = worker;
    old.restarting = true;
    old.once('exit', startWorker);
    old.kill('SIGTERM');
}

function startNext() {
    const child = spawn(process.execPath, [nextBin, 'dev', ...args], { cwd: root, stdio: 'inherit' });
    child.restarting = false;
    // next dev stopping on its own (a crash, or killed) ends the whole thing, worker and builder too.
    child.on('exit', (code) => {
        if (!stopping && !child.restarting) quit(code ?? 0);
    });
    next = child;
}

function restartNext() {
    if (!next) return startNext();
    const old = next;
    old.restarting = true;
    old.once('exit', startNext);
    old.kill('SIGTERM');
}

const builder = fork(path.join(root, 'scripts', 'build-server.mjs'), ['--watch'], { cwd: root, stdio: 'inherit' });
builder.on('message', (message) => {
    if (!message?.built) return;
    if (next) console.info('[dev] server code rebuilt: restarting next dev' + (withWorker ? ' and the worker' : ''));
    restartNext();
    restartWorker();
});
builder.on('exit', (code) => {
    if (!stopping) quit(code ?? 1);
});

const stop = () => {
    stopping = true;
    builder.kill('SIGTERM');
    next?.kill('SIGTERM');
    worker?.kill('SIGTERM');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

/** Stops what's still running, then exits with `code`. */
function quit(code) {
    stop();
    process.exitCode = code;
}
