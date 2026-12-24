/** tests/js/panel-restart-wake.test.mjs */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createPanelWatch } from '@/ui/lib/panelHealth';
import { createRestartDriver } from '@/ui/lib/restartDriver';
import type { RestartHooks } from '@/ui/lib/restartDriver';

type Timer = { run: () => void; due: number; ms: number; repeat: boolean; cleared: boolean };

/** The driver only hands a timer back to clearTimer, so any object will do. */
type Handle = ReturnType<typeof setTimeout>;

// The real watch and the real driver on a clock that only moves when told to,
// so a laptop can sleep in the middle of it.
function page({ unsaved = false } = {}) {
    let clock = 1_000_000;
    const timers: Timer[] = [];
    const seen = {
        up: true,
        unsaved,
        away: 0,
        reloads: 0,
        kept: 0,
        hooks: null as unknown as RestartHooks,
    };
    const watch = createPanelWatch({
        probe: async () => seen.up,
        now: () => clock,
        keepPage: () => seen.unsaved,
        onKept: () => void seen.kept++,
        onRecovered: () => void seen.reloads++,
        onChange: (state) => {
            if (state.phase === 'away') seen.away++;
        },
    });
    const add = (run: () => void, ms: number, repeat: boolean) => {
        const timer = { run, due: clock + ms, ms, repeat, cleared: false };
        timers.push(timer);

        return timer;
    };
    const driver = createRestartDriver({
        watch,
        listen: (hooks) => {
            seen.hooks = hooks;

            return () => {};
        },
        setTimer: (run, ms) => add(run, ms, false) as unknown as Handle,
        clearTimer: (timer) => void ((timer as unknown as Timer).cleared = true),
        every: (run, ms) => {
            const timer = add(run, ms, true);

            return () => void (timer.cleared = true);
        },
    });
    driver.install();
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    return {
        seen,
        driver,
        watch,
        /** Time passes with the page awake: what is due runs, in order. */
        pass: async (ms: number) => {
            const end = clock + ms;
            for (;;) {
                const next = timers
                    .filter((timer) => !timer.cleared && timer.due <= end)
                    .sort((a, b) => a.due - b.due)[0];
                if (!next) break;
                clock = Math.max(clock, next.due);
                if (next.repeat) next.due = clock + next.ms;
                else next.cleared = true;
                next.run();
                await settle();
            }
            clock = end;
        },
        /** The lid is shut: the clock moves and nothing runs. */
        sleep: (ms: number) => {
            clock += ms;
        },
    };
}

test('a laptop waking up with the Wi-Fi still finding its way is not a restart', async () => {
    const { driver, seen, pass, sleep } = page();
    await pass(10_000);
    sleep(60 * 60_000);
    // The page's own version check runs on wake, before the network is there.
    seen.up = false;
    driver.suspectRestart();
    await pass(40_000);
    seen.up = true;
    await pass(30_000);
    assert.equal(seen.away, 0, 'no restarting screen');
    assert.equal(seen.reloads, 0);
});

test('nor within five minutes of restarting a machine', async () => {
    const { driver, seen, pass, sleep } = page();
    driver.watchForRestart();
    await pass(10_000);
    sleep(60_000);
    seen.up = false;
    await pass(20_000);
    seen.up = true;
    await pass(30_000);
    assert.equal(seen.away, 0, 'no restarting screen');
    assert.equal(seen.reloads, 0);
});

test('a network that just came back is given time too', async () => {
    const { driver, seen, pass } = page();
    driver.watchForRestart();
    seen.hooks.offline();
    seen.hooks.online();
    seen.up = false;
    await pass(20_000);
    seen.up = true;
    await pass(30_000);
    assert.equal(seen.away, 0);
    assert.equal(seen.reloads, 0);
});

test('a panel that really is gone after a wake is still shown', async () => {
    const { driver, seen, pass, sleep, watch } = page();
    await pass(10_000);
    sleep(60 * 60_000);
    seen.up = false;
    driver.suspectRestart();
    await pass(58_000);
    assert.equal(watch.state().phase, 'away');
    seen.up = true;
    await pass(60_000);
    assert.equal(seen.reloads, 1);
});

test('a restart started after a wake is seen at the usual pace', async () => {
    const { driver, seen, pass, sleep, watch } = page();
    await pass(10_000);
    sleep(60 * 60_000);
    await pass(1_000);
    // The panel accepted the restart, so the network is there.
    driver.watchForRestart();
    seen.up = false;
    await pass(10_000);
    assert.equal(watch.state().phase, 'away');
});

test('an ask that was out while the device slept does not count', async () => {
    let clock = 1_000_000;
    let finish = (_answered: boolean) => {};
    const watch = createPanelWatch({
        probe: () => new Promise<boolean>((resolve) => (finish = resolve)),
        now: () => clock,
        onRecovered: () => assert.fail('reloaded'),
    });
    watch.arm();
    for (const slept of [0, 60_000]) {
        const asked = watch.tick();
        clock += 3_000 + slept;
        finish(false);
        await asked;
    }
    assert.equal(watch.state().phase, 'watching');
});

test('the panel coming back does not reload over unsaved input', async () => {
    const { driver, seen, pass, watch } = page({ unsaved: true });
    driver.watchForRestart();
    seen.up = false;
    await pass(30_000);
    assert.equal(watch.state().phase, 'away');
    seen.up = true;
    await pass(120_000);
    assert.equal(seen.reloads, 0);
    assert.equal(seen.kept, 1, 'said once');
    assert.equal(watch.state().phase, 'idle', 'the screen is gone');
});

test('nor does "Try again"', async () => {
    const { driver, seen, pass, watch } = page({ unsaved: true });
    driver.watchForRestart();
    seen.up = false;
    await pass(30_000);
    seen.up = true;
    await watch.retry();
    assert.equal(seen.reloads, 0);
    assert.equal(seen.kept, 1);
    assert.equal(watch.state().phase, 'idle');
});

test('with nothing unsaved it reloads as before', async () => {
    const { driver, seen, pass } = page();
    driver.watchForRestart();
    seen.up = false;
    await pass(30_000);
    seen.up = true;
    await pass(60_000);
    assert.equal(seen.reloads, 1);
    assert.equal(seen.kept, 0);
});
