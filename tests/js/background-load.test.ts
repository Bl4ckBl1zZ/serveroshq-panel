/** tests/js/background-load.test.mjs */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { loadInBackground, savesData } from '@/ui/lib/backgroundLoad';

afterEach(() => {
    vi.unstubAllGlobals();
});

const settle = () => new Promise((done) => setImmediate(done));

/** A browser with requestIdleCallback that runs nothing until the test says so. */
function browser({ saveData }: { saveData?: boolean }) {
    const idle: (() => void)[] = [];

    vi.stubGlobal('window', {});
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => idle.push(callback));
    vi.stubGlobal('navigator', saveData === undefined ? {} : { connection: { saveData } });

    return {
        async runIdle() {
            while (idle.length) {
                idle.shift()!();
                await settle();
            }
        },
        scheduled: () => idle.length,
    };
}

test('nothing is downloaded in the background when the browser asks to save data', async () => {
    const page = browser({ saveData: true });
    const ran: string[] = [];

    assert.equal(savesData(), true);
    assert.equal(loadInBackground([() => void ran.push('home'), () => void ran.push('machines')]), false);

    await page.runIdle();
    assert.equal(page.scheduled(), 0);
    assert.deepEqual(ran, []);
});

test('otherwise every task runs, one per idle moment, in order', async () => {
    const page = browser({ saveData: false });
    const ran: string[] = [];

    assert.equal(loadInBackground([() => void ran.push('home'), () => void ran.push('machines')]), true);
    assert.deepEqual(ran, [], 'nothing runs before the browser is idle');

    await page.runIdle();
    assert.deepEqual(ran, ['home', 'machines']);
});

test('a task that is still loading holds back the next one, and one that fails does not stop the rest', async () => {
    const page = browser({ saveData: false });
    const ran: string[] = [];
    let arrived = (): void => {};

    loadInBackground([
        () => new Promise<void>((done) => (arrived = done)),
        () => Promise.reject(new Error('offline')),
        () => {
            throw new Error('broken');
        },
        () => void ran.push('machines'),
    ]);
    await page.runIdle();
    assert.equal(page.scheduled(), 0, 'the first is still on its way');

    arrived();
    await settle();
    await page.runIdle();
    assert.deepEqual(ran, ['machines']);
});

test('a browser without the connection API still preloads', async () => {
    const page = browser({});
    const ran: string[] = [];

    assert.equal(savesData(), false);
    assert.equal(loadInBackground([() => void ran.push('home')]), true);
    await page.runIdle();
    assert.deepEqual(ran, ['home']);
});

test('no page code schedules idle downloads without going through loadInBackground', () => {
    const root = resolve(__dirname, '../../src/ui');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) => /\.tsx?$/.test(path));
    const bypassing = files.filter((path) => !path.endsWith('backgroundLoad.ts') && /requestIdleCallback|connection\?*\.saveData/.test(readFileSync(join(root, path), 'utf8')));

    assert.deepEqual(bypassing, []);
    assert.match(readFileSync(join(root, 'pages/resolve.tsx'), 'utf8'), /loadInBackground\(/);
});
