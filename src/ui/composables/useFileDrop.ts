/** resources/js/composables/useFileDrop.ts */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createFileDropZone } from '@/ui/lib/fileDrag';
import type { FileDropState } from '@/ui/lib/fileDrag';

/**
 * A drop zone for files: `over` is true while a drag with files is above it, however many
 * children it crosses. Give `listen` the zone's element, in an effect; it returns the cleanup.
 * `refused` is true while the drag holds only files this zone can't take (when `imagesOnly`).
 * The drag logic is in createFileDropZone; this only mirrors its state.
 */
export function useFileDrop(onFiles: (files: File[]) => void, { imagesOnly = false }: { imagesOnly?: boolean } = {}) {
    const [state, setState] = useState<FileDropState>({ over: false, refused: false });
    const latest = useRef(onFiles);
    useEffect(() => {
        latest.current = onFiles;
    });

    const listen = useCallback(
        (target: EventTarget) =>
            createFileDropZone(
                (files) => latest.current(files),
                { imagesOnly },
                // dragover fires many times a second: only a change renders.
                (next) => setState((now) => (now.over === next.over && now.refused === next.refused ? now : next)),
            ).listen(target),
        [imagesOnly],
    );

    return { ...state, listen };
}
