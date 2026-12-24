/**
 * resources/js/lib/fileDrag.ts, for the Ask AI panel. Its page-wide "Drop to
 * deploy" half (createDeployDrop, overlayCutout, the data-assistant-drop mark)
 * belongs to the new dashboard shell, which this panel does not have.
 */

// The column Ask AI sits in: the sidebar, with its gap to the page, or the mobile sheet.
const ASSISTANT_COLUMN = '#assistant-panel, [data-assistant-sheet]';

type DragHandlers = Record<
    'onDragenter' | 'onDragover' | 'onDragleave' | 'onDrop',
    (event: DragEvent) => void
>;

// Puts the drag handlers on `target`; the returned function takes every one off again.
function listenForDrags(
    target: EventTarget,
    handlers: DragHandlers,
): () => void {
    const listeners: [string, (event: DragEvent) => void][] = [
        ['dragenter', handlers.onDragenter],
        ['dragover', handlers.onDragover],
        ['dragleave', handlers.onDragleave],
        ['drop', handlers.onDrop],
    ];
    for (const [type, listener] of listeners)
        target.addEventListener(type, listener as EventListener);

    return () => {
        for (const [type, listener] of listeners)
            target.removeEventListener(type, listener as EventListener);
    };
}

// Makes the whole column around the Ask AI panel its drop zone, so a drop in the gap beside the
// panel attaches too instead of falling through to the page. `listen` is the zone's own.
export function listenForAssistantDrops(
    panel: Element,
    listen: (target: EventTarget) => () => void,
): () => void {
    return listen(panel.closest(ASSISTANT_COLUMN) ?? panel);
}

export function carriesFiles(
    types: Iterable<string> | null | undefined,
): boolean {
    return Array.from(types ?? []).includes('Files');
}

type DragItem = { kind: string; type: string };

// Is every file in this drag known not to be an image? Browsers tell a file's type while it
// is still being dragged, but not always (a folder has none). An unknown type counts as maybe an image.
export function onlyNonImages(
    items: ArrayLike<DragItem> | null | undefined,
): boolean {
    const files = Array.from(items ?? []).filter(
        (item) => item.kind === 'file',
    );

    return (
        files.length > 0 &&
        files.every(
            (item) => item.type !== '' && !item.type.startsWith('image/'),
        )
    );
}

// dragenter and dragleave fire for every element the pointer crosses, and the enter of the next
// element comes before the leave of the last one. So a drag is over a zone while enters outnumber leaves.
export function dragDepth() {
    let depth = 0;

    return {
        enter(): void {
            depth++;
        },
        // Returns whether the drag is still over the zone.
        leave(): boolean {
            depth = Math.max(0, depth - 1);

            return depth > 0;
        },
        reset(): void {
            depth = 0;
        },
        get active(): boolean {
            return depth > 0;
        },
    };
}

export type FileDropState = { over: boolean; refused: boolean };

// The drag handling of a drop zone for files, without a framework: `over` is true while a drag with
// files is above the zone, however many children it crosses. `refused` is true while the drag holds
// only files the zone can't take (when `imagesOnly`). The drop is still accepted, so it reaches
// `onFiles`, which says why nothing was attached: with a dropEffect of 'none' the browser would
// send a dragleave instead of the drop. `onChange` hears every change of the two, so a component
// can mirror them in state.
export function createFileDropZone(
    onFiles: (files: File[]) => void,
    options: { imagesOnly?: boolean } = {},
    onChange: (state: FileDropState) => void = () => {},
) {
    const depth = dragDepth();
    const state: FileDropState = { over: false, refused: false };

    function set(over: boolean, refused: boolean): void {
        state.over = over;
        state.refused = refused;
        onChange({ over, refused });
    }

    function onDragenter(event: DragEvent): void {
        if (!carriesFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        depth.enter();
        set(
            true,
            !!options.imagesOnly && onlyNonImages(event.dataTransfer?.items),
        );
    }

    function onDragover(event: DragEvent): void {
        if (!carriesFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        set(true, state.refused);
    }

    function onDragleave(event: DragEvent): void {
        if (!carriesFiles(event.dataTransfer?.types)) return;
        const over = depth.leave();
        set(over, over && state.refused);
    }

    function onDrop(event: DragEvent): void {
        depth.reset();
        set(false, false);
        if (!carriesFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        onFiles(Array.from(event.dataTransfer?.files ?? []));
    }

    function listen(target: EventTarget): () => void {
        return listenForDrags(target, {
            onDragenter,
            onDragover,
            onDragleave,
            onDrop,
        });
    }

    return {
        get over(): boolean {
            return state.over;
        },
        get refused(): boolean {
            return state.refused;
        },
        onDragenter,
        onDragover,
        onDragleave,
        onDrop,
        listen,
    };
}
