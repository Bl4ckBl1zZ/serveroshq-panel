/**
 * resources/js/composables/useStepFrame.ts: follows the height of a step's
 * inner element (a ResizeObserver) so its frame can animate between steps.
 * Vue took a template ref name; here `ref` is a callback ref for that element.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export function useStepFrame(): {
    ref: (el: HTMLElement | null) => void;
    height: string | undefined;
    freeze: () => void;
    unfreeze: () => void;
} {
    const [height, setHeight] = useState<string | undefined>(undefined);
    const frozen = useRef(false);
    const observer = useRef<ResizeObserver | undefined>(undefined);

    const ref = useCallback((el: HTMLElement | null) => {
        observer.current?.disconnect();
        observer.current = undefined;
        setHeight(undefined);

        if (el && 'ResizeObserver' in window) {
            observer.current = new ResizeObserver(([entry]) => {
                if (!frozen.current && entry) {
                    setHeight(`${entry.contentRect.height}px`);
                }
            });
            observer.current.observe(el);
        }
    }, []);

    useEffect(() => () => observer.current?.disconnect(), []);

    const freeze = useCallback(() => {
        frozen.current = true;
    }, []);
    const unfreeze = useCallback(() => {
        frozen.current = false;
    }, []);

    return { ref, height, freeze, unfreeze };
}
