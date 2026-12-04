/**
 * The few @vueuse/core helpers the Vue app used, as React hooks.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** useMediaQuery(query): false on the server and the first client render. */
export function useMediaQuery(query: string): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const list = window.matchMedia(query);
            list.addEventListener('change', onChange);
            return () => list.removeEventListener('change', onChange);
        },
        () => window.matchMedia(query).matches,
        () => false,
    );
}

/** useClipboard(): copy(text), copied (true for `copiedDuring` ms). */
export function useClipboard({ copiedDuring = 1500 }: { copiedDuring?: number } = {}) {
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current);
    }, []);
    const copy = useCallback(
        async (text: string) => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), copiedDuring);
        },
        [copiedDuring],
    );
    const isSupported = typeof navigator !== 'undefined' && !!navigator.clipboard;
    return { copy, copied, isSupported };
}

/** useEventListener(target, event, handler): the handler is always the latest one. */
export function useEventListener<K extends keyof WindowEventMap>(target: Window | Document | HTMLElement | null | undefined, event: K | string, handler: (e: WindowEventMap[K]) => void, options?: AddEventListenerOptions): void {
    const saved = useRef(handler);
    useEffect(() => {
        saved.current = handler;
    });
    useEffect(() => {
        const t = target === undefined ? (typeof window === 'undefined' ? null : window) : target;
        if (!t) return;
        const listener = (e: Event) => saved.current(e as WindowEventMap[K]);
        t.addEventListener(event, listener, options);
        return () => t.removeEventListener(event, listener, options);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target, event]);
}

/** true after the first client render (gate browser-only output to avoid hydration mismatches). */
export function useMounted(): boolean {
    return useSyncExternalStore(
        () => () => {},
        () => true,
        () => false,
    );
}

/** Vue's `watch(source, cb)`: runs `effect` when `value` changes, not on mount. */
export function useWatch<T>(value: T, effect: (value: T, previous: T) => void | (() => void)): void {
    const previous = useRef(value);
    const first = useRef(true);
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        if (Object.is(previous.current, value)) return;
        const before = previous.current;
        previous.current = value;
        return effect(value, before);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);
}
