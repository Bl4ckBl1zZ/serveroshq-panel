/**
 * A module-level constant whose strings go through trans() (Vue modules built
 * them at import time). `translated(() => ({ ... }))` builds the value when it is
 * first read, and again when the active language changes, so trans() runs in the
 * page's language. The result behaves like the object or array it returns
 * (property reads, `in`, Object.keys/entries, spread, iteration, Array.isArray).
 */
import { getActiveLanguage } from './i18n';

export function translated<T extends object>(build: () => T): T {
    let locale: string | null = null;
    let value: T | null = null;
    const current = (): T => {
        const now = getActiveLanguage();
        if (value === null || locale !== now) {
            value = build();
            locale = now;
        }
        return value;
    };
    const target = (Array.isArray(current()) ? [] : {}) as T;

    return new Proxy(target, {
        get: (_t, key) => {
            const v = current();
            const out = Reflect.get(v, key) as unknown;
            // Array methods (map, find...) run on the built array; other values pass as they are.
            return Array.isArray(v) && typeof out === 'function' ? (out as (...a: unknown[]) => unknown).bind(v) : out;
        },
        has: (_t, key) => Reflect.has(current(), key),
        ownKeys: () => Reflect.ownKeys(current()),
        getOwnPropertyDescriptor: (_t, key) => {
            const d = Reflect.getOwnPropertyDescriptor(current(), key);
            if (d && key !== 'length') d.configurable = true;
            return d;
        },
    });
}
