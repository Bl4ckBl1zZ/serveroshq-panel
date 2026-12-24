/** tests/js/file-drag.test.mjs, without the cases of the page-wide deploy drop (see fileDrag.ts) */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { carriesFiles, createFileDropZone, dragDepth, listenForAssistantDrops, onlyNonImages } from '@/ui/lib/fileDrag';
import { attachImages } from '@/ui/lib/imageAttach';

test('only drags that carry files count', () => {
    assert.equal(carriesFiles(['Files']), true);
    assert.equal(carriesFiles(['text/plain', 'Files']), true);
    assert.equal(carriesFiles(['text/uri-list']), false);
    assert.equal(carriesFiles(null), false);
    assert.equal(carriesFiles(undefined), false);
});

test('a zone stays active while enters outnumber leaves', () => {
    const depth = dragDepth();

    assert.equal(depth.active, false);

    // Into the zone, then onto a child: the child's enter comes before the zone's leave.
    depth.enter();
    depth.enter();
    assert.equal(depth.leave(), true);
    assert.equal(depth.active, true);

    // Out of the zone altogether.
    assert.equal(depth.leave(), false);
    assert.equal(depth.active, false);
});

test('extra leaves never take the count below zero', () => {
    const depth = dragDepth();

    assert.equal(depth.leave(), false);
    depth.enter();
    assert.equal(depth.active, true);
});

test('a drop resets the count', () => {
    const depth = dragDepth();

    depth.enter();
    depth.enter();
    depth.reset();
    assert.equal(depth.active, false);
});

test('a drag of files that are all known not to be images is refused', () => {
    const file = (type: string) => ({ kind: 'file', type });

    assert.equal(onlyNonImages([file('application/zip')]), true);
    assert.equal(
        onlyNonImages([file('application/zip'), file('text/plain')]),
        true,
    );
    assert.equal(onlyNonImages([file('image/png')]), false);
    assert.equal(
        onlyNonImages([file('application/zip'), file('image/webp')]),
        false,
    );
    // A folder, or a file the browser can't name, might still be an image: let it in.
    assert.equal(onlyNonImages([file('')]), false);
    assert.equal(onlyNonImages([file('application/zip'), file('')]), false);
    assert.equal(
        onlyNonImages([{ kind: 'string', type: 'text/plain' }]),
        false,
    );
    assert.equal(onlyNonImages([]), false);
    assert.equal(onlyNonImages(null), false);
});

// Stand-ins for what the browser hands the handlers.
const panel = {};

type Dropped = { name: string; type: string };

// A drag event as far as the handlers read it.
function drag({ target = {}, types = ['Files'], items, files = [] }: { target?: object; types?: string[]; items?: { kind: string; type: string }[]; files?: Dropped[] } = {}) {
    const event = {
        target,
        dataTransfer: { types, items, files, dropEffect: '' },
        defaultPrevented: false,
        preventDefault() {
            this.defaultPrevented = true;
        },
    };

    return event as unknown as DragEvent;
}

const image = (name = 'a.png') => ({ name, type: 'image/png' }) as File;
const zip = (name = 'a.zip') => ({ name, type: 'application/zip' }) as File;
// An attach target over a list, the way the panel's composer list is read and written.
const into = (list: string[]) => ({
    count: () => list.length,
    add: (src: string) => void list.push(src),
});
const asItems = (files: Dropped[]) => files.map((f) => ({ kind: 'file', type: f.type }));

test('the zone is over while a drag crosses its children, and clears on the last leave', () => {
    const states: boolean[] = [];
    const zone = createFileDropZone(
        () => {},
        {},
        (s) => states.push(s.over),
    );

    zone.onDragenter(drag());
    zone.onDragenter(drag()); // onto a child: the child's enter comes first
    zone.onDragleave(drag()); // out of the zone's own element
    assert.equal(zone.over, true, 'still over: the child holds it');

    zone.onDragleave(drag());
    assert.equal(zone.over, false);
    assert.deepEqual(states, [true, true, true, false]);
});

test('the zone ignores drags that carry no files', () => {
    const zone = createFileDropZone(() => assert.fail('no files'));
    const text = drag({ types: ['text/plain'] });

    zone.onDragenter(text);
    zone.onDragover(text);
    zone.onDrop(text);
    assert.equal(zone.over, false);
    assert.equal(
        text.defaultPrevented,
        false,
        'a text drop is left to the browser',
    );
});

test('a drop on the zone hands over the files and ends the drag', () => {
    const got: File[][] = [];
    const zone = createFileDropZone((files) => got.push(files));
    const files = [image('a.png'), image('b.png')];

    zone.onDragenter(drag({ target: panel, files }));
    zone.onDragenter(drag({ target: panel, files }));
    const drop = drag({ target: panel, files });
    zone.onDrop(drop);

    assert.deepEqual(got, [files]);
    assert.equal(drop.defaultPrevented, true);
    assert.equal(
        zone.over,
        false,
        'depth is reset, not left covering the composer',
    );

    // The next drag starts from zero: one enter and one leave clear it.
    zone.onDragenter(drag({ files }));
    zone.onDragleave(drag({ files }));
    assert.equal(zone.over, false, 'no leftover count covers the composer');
});

test('images over an images-only zone get the copy cursor', () => {
    const zone = createFileDropZone(() => {}, { imagesOnly: true });
    const files = [image()];
    const over = drag({ files, items: asItems(files) });

    zone.onDragenter(drag({ files, items: asItems(files) }));
    zone.onDragover(over);
    assert.equal(zone.refused, false);
    assert.equal(over.dataTransfer!.dropEffect, 'copy');
    assert.equal(over.defaultPrevented, true);
});

test('files that are not images are refused while over an images-only zone', () => {
    const got: File[][] = [];
    const zone = createFileDropZone((files) => got.push(files), {
        imagesOnly: true,
    });
    const files = [zip()];

    zone.onDragenter(drag({ files, items: asItems(files) }));
    assert.equal(zone.over, true);
    assert.equal(zone.refused, true);

    // The drop is still accepted: a dropEffect of 'none' would turn it into a dragleave.
    const over = drag({ files, items: asItems(files) });
    zone.onDragover(over);
    assert.equal(over.dataTransfer!.dropEffect, 'copy');
    assert.equal(over.defaultPrevented, true);

    // Leaving clears the refusal.
    zone.onDragleave(drag());
    assert.equal(zone.over, false);
    assert.equal(zone.refused, false);

    // A drop still reaches the handler, which tells the person why nothing was attached.
    zone.onDragenter(drag({ files, items: asItems(files) }));
    zone.onDrop(drag({ files }));
    assert.deepEqual(got, [files]);
    assert.equal(zone.refused, false);
});

test('a mixed drag is not refused: the images go in', () => {
    const zone = createFileDropZone(() => {}, { imagesOnly: true });
    const files = [zip(), image()];

    zone.onDragenter(drag({ files, items: asItems(files) }));
    assert.equal(zone.refused, false);
});

test('images dropped on the panel are attached, and others are rejected with a note', async () => {
    const read = async (file: File) => `data:${file.name}`;
    const attached: string[] = [];

    assert.equal(
        await attachImages(
            [image('a.png'), image('b.png')],
            into(attached),
            4,
            read,
        ),
        null,
    );
    assert.deepEqual(attached, ['data:a.png', 'data:b.png']);

    // A file that is not an image is left out, and the images beside it still go in.
    assert.equal(
        await attachImages([zip(), image('c.png')], into(attached), 4, read),
        null,
    );
    assert.deepEqual(attached, ['data:a.png', 'data:b.png', 'data:c.png']);

    // Nothing in the drop is an image: nothing is attached, and the note says why.
    const none: string[] = [];
    assert.equal(
        await attachImages([zip()], into(none), 4, read),
        'only-images',
    );
    assert.deepEqual(none, []);
    assert.equal(await attachImages([], into(none), 4, read), null);
});

test('attaching stops at the limit, and an unreadable image is skipped', async () => {
    const attached = ['x', 'y', 'z'];
    const read = async (file: File) => `data:${file.name}`;

    assert.equal(
        await attachImages(
            [image('a.png'), image('b.png')],
            into(attached),
            4,
            read,
        ),
        'limit',
    );
    assert.deepEqual(attached, ['x', 'y', 'z', 'data:a.png']);

    const broken: string[] = [];
    const flaky = async (file: File) => {
        if (file.name === 'bad.png') throw new Error('no');

        return `data:${file.name}`;
    };
    assert.equal(
        await attachImages(
            [image('bad.png'), image('ok.png')],
            into(broken),
            4,
            flaky,
        ),
        'unreadable',
    );
    assert.deepEqual(broken, ['data:ok.png']);
});

test('the listeners are added once and every one is taken off again', () => {
    const added: [string, unknown][] = [];
    const removed: [string, unknown][] = [];
    const target = {
        addEventListener: (type: string, fn: unknown) => added.push([type, fn]),
        removeEventListener: (type: string, fn: unknown) => removed.push([type, fn]),
    };
    const { listen } = createFileDropZone(() => {});

    const stop = listen(target as unknown as EventTarget);
    assert.deepEqual(
        added.map(([type]) => type),
        ['dragenter', 'dragover', 'dragleave', 'drop'],
    );
    assert.deepEqual(removed, []);

    stop();
    assert.deepEqual(removed, added, 'the same functions come off');
});

test('images still being read when the message is sent land in the new list', async () => {
    let composer: string[] = [];
    const sent: string[] = [];
    const target = {
        count: () => composer.length,
        add: (src: string) => void composer.push(src),
    };
    const read = async (file: File) => {
        // The message is sent while the first image is still being read.
        if (file.name === 'a.png') {
            sent.push(...composer);
            composer = [];
        }

        return `data:${file.name}`;
    };

    assert.equal(
        await attachImages(
            [image('a.png'), image('b.png'), image('c.png')],
            target,
            4,
            read,
        ),
        null,
    );
    assert.deepEqual(sent, []);
    assert.deepEqual(composer, ['data:a.png', 'data:b.png', 'data:c.png']);
});

test('the limit counts the list as it is when each image is reached', async () => {
    let composer = ['x', 'y', 'z'];
    const target = {
        count: () => composer.length,
        add: (src: string) => void composer.push(src),
    };
    const read = async (file: File) => {
        // The list is emptied while the first image is read, so the second still fits.
        if (file.name === 'a.png') composer = [];

        return `data:${file.name}`;
    };

    assert.equal(
        await attachImages([image('a.png'), image('b.png')], target, 4, read),
        null,
    );
    assert.deepEqual(composer, ['data:a.png', 'data:b.png']);
});

test('a zone that takes any file does not refuse a zip', () => {
    const zone = createFileDropZone(() => {});
    const files = [zip()];
    const over = drag({ files, items: asItems(files) });

    zone.onDragenter(drag({ files, items: asItems(files) }));
    zone.onDragover(over);

    assert.equal(zone.over, true);
    assert.equal(zone.refused, false);
    assert.equal(over.dataTransfer!.dropEffect, 'copy');
});

// Elements that bubble the way the DOM does, for the column Ask AI sits in and what is around it.
type Handler = (event: DragEvent) => void;
type Stand = {
    parent: Stand | null;
    attributes: Map<string, string>;
    matches: (selector: string) => boolean;
    closest: (selector: string) => Stand | null;
    addEventListener: (type: string, fn: Handler) => void;
    removeEventListener: (type: string, fn: Handler) => void;
    send: (type: string, event: DragEvent) => DragEvent;
    heard: (type: string) => Handler[];
};

function element(parent: Stand | null = null, attributes: Record<string, string> = {}): Stand {
    const listeners = new Map<string, Handler[]>();
    const node: Stand = {
        parent,
        attributes: new Map(Object.entries(attributes)),
        matches: (selector) =>
            selector.split(',').some((part) => {
                const [, id, name] = part.trim().match(/^#(.+)$|^\[(.+)\]$/)!;

                return id
                    ? node.attributes.get('id') === id
                    : node.attributes.has(name);
            }),
        closest: (selector) =>
            node.matches(selector)
                ? node
                : (node.parent?.closest(selector) ?? null),
        addEventListener: (type, fn) =>
            listeners.set(type, [...(listeners.get(type) ?? []), fn]),
        removeEventListener: (type, fn) =>
            listeners.set(
                type,
                (listeners.get(type) ?? []).filter((other) => other !== fn),
            ),
        // Fires on this element and on every one above it.
        send(type, event) {
            Object.assign(event, { target: node });
            for (let at: Stand | null = node; at; at = at.parent)
                at.heard(type).forEach((fn) => fn(event));

            return event;
        },
        heard: (type) => listeners.get(type) ?? [],
    };

    return node;
}

// The layout: the page, and the Ask AI column with the panel inset from its edge.
function layout(columnAttributes: Record<string, string>) {
    const page = element();
    const column = element(page, columnAttributes);
    const panel = element(element(column));
    const got: File[][] = [];
    const zone = createFileDropZone((files) => got.push(files), {
        imagesOnly: true,
    });
    const stop = listenForAssistantDrops(panel as unknown as Element, (target) => zone.listen(target));

    return { page, column, panel, zone, got, stop };
}

test('a drop in the gap beside the Ask AI panel attaches', () => {
    const { page, column, panel, zone, got } = layout({
        id: 'assistant-panel',
    });
    const files = [image()];
    const event = () => drag({ files, items: asItems(files) });

    page.send('dragenter', event());
    assert.equal(zone.over, false, 'the page is not the zone');

    // Into the 8px gap: the column itself is the target, outside the panel inside it.
    column.send('dragenter', event());
    page.send('dragleave', event());
    assert.equal(zone.over, true);

    // Across the panel's edge and back, then dropped in the gap.
    panel.send('dragenter', event());
    column.send('dragleave', event());
    column.send('dragenter', event());
    panel.send('dragleave', event());
    assert.equal(zone.over, true);

    const over = column.send('dragover', event());
    assert.equal(over.dataTransfer!.dropEffect, 'copy');
    const drop = column.send('drop', event());

    assert.deepEqual(got, [files]);
    assert.equal(drop.defaultPrevented, true, 'the browser does not open it');
    assert.equal(zone.over, false);
});

// What the browser does with a drag over an element: it fires the drop only when the last dragover
// was cancelled and left a dropEffect other than 'none'. Anything else ends in a dragleave.
function dragAndDrop(target: Stand, files: File[]) {
    const event = () => drag({ files, items: asItems(files) });
    target.send('dragenter', event());
    const over = target.send('dragover', event());
    if (!over.defaultPrevented || over.dataTransfer!.dropEffect === 'none') {
        target.send('dragleave', event());

        return false;
    }
    target.send('drop', event());

    return true;
}

test('a zip dragged over the Ask AI panel is dropped, and the note says only images can be attached', async () => {
    const { column, panel, zone, got } = layout({ id: 'assistant-panel' });
    const files = [zip()];
    const read = async (file: File) => `data:${file.name}`;
    const attached: string[] = [];

    for (const target of [panel, column]) {
        got.length = 0;

        // Over the zip the panel says it is refused, but the drop is still taken.
        target.send('dragenter', drag({ files, items: asItems(files) }));
        assert.equal(zone.over, true);
        assert.equal(zone.refused, true);
        assert.equal(dragAndDrop(target, files), true, 'the drop arrives');
        assert.equal(got.length, 1);
        assert.equal(zone.over, false);
        assert.equal(zone.refused, false);

        // What the panel does with the drop: nothing is attached and the note says why.
        assert.equal(
            await attachImages(got[0], into(attached), 4, read),
            'only-images',
        );
    }
    assert.deepEqual(attached, []);
});

test('a zip dragged together with an image is dropped and only the image goes in', async () => {
    const { column, got } = layout({ id: 'assistant-panel' });
    const files = [zip(), image('b.png')];
    const attached: string[] = [];

    assert.equal(dragAndDrop(column, files), true);
    assert.equal(
        await attachImages(got[0], into(attached), 4, async (f) => f.name),
        null,
    );
    assert.deepEqual(attached, ['b.png']);
});

test('the mobile sheet is the drop zone, and closing the panel takes it away', () => {
    const { column, got, stop } = layout({ 'data-assistant-sheet': '' });
    const files = [image()];

    column.send('drop', drag({ files }));
    assert.deepEqual(got, [files]);

    stop();
    column.send('drop', drag({ files }));
    assert.equal(got.length, 1, 'no listener is left behind');
});
