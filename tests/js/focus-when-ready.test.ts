/** tests/js/focus-when-ready.test.mjs */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'vitest';
import { focusWhenReady } from '@/ui/lib/focusWhenReady';

/** Stands in for the assistant panel: its ref is called once its lazy chunk mounts. */
function panel(delay: number) {
    const focused: number[] = [];
    const focus = focusWhenReady(delay);

    return { ...focus, focused, mount: () => focus.ref({ focus: () => focused.push(Date.now()) }) };
}

test('a panel whose code arrives after the delay is focused when it mounts', async () => {
    const assistant = panel(20);
    assistant.request();

    await sleep(60);
    assert.equal(assistant.focused.length, 0, 'still loading: nothing to focus');

    const unmount = assistant.mount();
    assert.equal(assistant.focused.length, 1);

    // A later re-render does not steal focus again.
    unmount();
    assistant.mount();
    assert.equal(assistant.focused.length, 1);
});

test('a panel already mounted is focused once the delay has passed, not before', async () => {
    const assistant = panel(40);
    assistant.mount();
    const opened = Date.now();

    assistant.request();
    await sleep(10);
    assert.equal(assistant.focused.length, 0);

    await sleep(60);
    assert.equal(assistant.focused.length, 1);
    assert.ok(assistant.focused[0] - opened >= 35);
});

test('closing before the code arrives cancels the focus', async () => {
    const assistant = panel(20);
    assistant.request();

    await sleep(40);
    assistant.cancel();

    assistant.mount();
    assert.equal(assistant.focused.length, 0);
});

test('only what is on the page is focused', async () => {
    const assistant = panel(5);
    assistant.mount()();
    assistant.request();

    await sleep(20);
    assert.equal(assistant.focused.length, 0);
});
