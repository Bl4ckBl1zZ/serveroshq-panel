/**
 * Shared bits for the ported config files (not a config file itself, so it is
 * not listed in index.ts).
 *
 *   env('X', 60)        // raw env(): a string when set, else the default (types as in PHP)
 *   orElse(env('X'), 'd')   // PHP `env('X') ?: 'd'`
 *   blank(v)            // Laravel's blank()
 */
import { env as laravelEnv } from '@/server/laravel/env';
import { boolval } from '@/server/laravel/php';

/** Config values are loosely typed, like PHP arrays. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Cfg = Record<string, any>;

/** Laravel's env() with a loose return type: string | boolean | null when set, else the default. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function env(key: string, fallback: unknown = null): any {
    return laravelEnv(key, fallback);
}

/** PHP's `$a ?: $b`. */
export function orElse<A, B>(a: A, b: B): A | B {
    return boolval(a) ? a : b;
}

/** Laravel's blank(): null, '' or whitespace, or an empty array. */
export function blank(v: unknown): boolean {
    if (v === null || v === undefined) return true;
    if (typeof v === 'string') return v.trim() === '';
    if (typeof v === 'number' || typeof v === 'boolean') return false;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return Object.keys(v as object).length === 0;
    return false;
}

/** PHP's array_filter() on a list without a callback, keeping only truthy values. */
export function arrayFilter<T>(values: T[]): T[] {
    return values.filter((v) => boolval(v));
}
