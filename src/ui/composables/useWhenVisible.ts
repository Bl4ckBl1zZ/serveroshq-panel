/** resources/js/composables/useWhenVisible.ts */
import { useCallback, useEffect, useRef } from 'react';

/** Runs a function now if the tab is visible, or once it becomes visible again. */
export function useWhenVisible(): (fn: () => void) => void {
    const waiting = useRef<(() => void) | null>(null);

    useEffect(() => {
        function onChange(): void {
            if (document.visibilityState !== 'visible' || waiting.current === null) return;
            const fn = waiting.current;
            waiting.current = null;
            fn();
        }

        document.addEventListener('visibilitychange', onChange);

        return () => {
            waiting.current = null;
            document.removeEventListener('visibilitychange', onChange);
        };
    }, []);

    return useCallback((fn: () => void) => {
        if (document.visibilityState === 'visible') {
            fn();
        } else {
            waiting.current = fn;
        }
    }, []);
}
