/** tests/js/panel-restart-gating.test.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test, vi } from 'vitest';

// The restarting screen's listeners are installed by the screen itself, when it
// is mounted and the edition allows it (lib/restartDriver.ts, tried in
// restart-driver.test.ts). These check that the app entry installs nothing, that
// the pages for the public get no frame around them, and that the frame renders
// on the server without the screen.

vi.mock('@inertiajs/react', async (original) => ({
    ...(await original<typeof import('@inertiajs/react')>()),
    usePage: () => ({ component: 'workspace/Home', url: '/acme', version: null, props: { selfHostedEdition: true, viewingAs: null } }),
}));

const { defaultLayout } = await import('@/ui/layouts/pickLayout');
const { default: ViewingAsFrame } = await import('@/ui/layouts/ViewingAsFrame');

const src = join(import.meta.dirname, '../../src');
const read = (path: string) => readFileSync(join(src, path), 'utf8');

test('the app entry does not install the listeners for every page', () => {
    for (const entry of ['ui/app/boot.ts', 'app/_components/PageRenderer.tsx', 'app/layout.tsx']) {
        assert.doesNotMatch(read(entry), /usePanelRestart|installPanelRestart|PanelRestart/, entry);
    }
    // The frame is only put around pages that pick a layout.
    assert.equal(defaultLayout('workspace/Home', {})?.[0], ViewingAsFrame);
});

test('public status pages, their embeds and the other pages without a layout get no frame', () => {
    for (const name of ['status/Show', 'status/Embed', 'errors/Error', 'themes/Preview', 'survey/Show', 'welcome/Machine', 'install/Install']) {
        assert.equal(defaultLayout(name, {}), null, name);
    }

    // Both status pages (the page and its embed) pick no layout of their own
    // and never reach for the screen or the listeners.
    for (const page of ['status/Show.tsx', 'status/Embed.tsx']) {
        assert.doesNotMatch(read(`ui/pages/${page}`), /ViewingAsFrame|PanelRestartScreen|usePanelRestart|installPanelRestart|\.layout\s*=/, page);
    }
});

test('the frame renders on the server, where there is no window and no screen', () => {
    assert.equal(renderToStaticMarkup(createElement(ViewingAsFrame, null, 'the page')), 'the page');
});
