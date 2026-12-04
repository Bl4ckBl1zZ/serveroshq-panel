/**
 * The PHP built-ins the deploy code leans on, with PHP's semantics, in one place.
 *
 *   blank(' ')                      // true, like Laravel's blank()
 *   pregMatch('#^a$#', "a\n")       // true: PCRE's `$` takes a final newline
 */
import { blank } from '@/server/laravel/validation/support';

export { parseUrl, truthy } from '@/server/support/Integrations/php';
export { blank };

/** filled(): not blank(). */
export const filled = (value: unknown): boolean => !blank(value);
export { pcre, pregMatch } from '@/server/laravel/validation';
import { pcre as compile } from '@/server/laravel/validation';

/** preg_replace($pattern, $replacement, $subject) with a literal replacement (no $1 references). */
export function pregReplace(pattern: string, replacement: string, subject: string): string {
    const re = compile(pattern);

    return subject.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), () => replacement);
}
export { phpJsonEncode, rawurlencode } from '@/server/httpClient/php';

type Bag = Record<string, unknown>;

export const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP (int) of a decoded value. */
export function int(value: unknown): number {
    if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
        const m = /^\s*[+-]?\d+/.exec(value);
        return m === null ? 0 : parseInt(m[0], 10);
    }
    return 0;
}

/** PHP (bool) of a decoded value. */
export function bool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (isRecord(value)) return true;
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}

/** PHP (array) of a decoded value: a list or an object stay, null is [], a scalar a one-item list. */
export function asArray(value: unknown): Bag | unknown[] {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value as Bag | unknown[];
    return [value];
}

/** The values of a PHP array (a list or an object). */
export function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (isRecord(value)) return Object.values(value);
    return [];
}

/** sha1() as hex. */
export { sha1 } from '@/server/laravel/hmac';

/**
 * catch (RuntimeException $e): PHP's ToolError (and CloudflareException) extend RuntimeException,
 * the ported classes don't share a base, so this names them.
 */
export function isRuntimeException(e: unknown): e is Error {
    if (!(e instanceof Error)) return false;
    for (let proto = Object.getPrototypeOf(e); proto !== null && proto !== Error.prototype; proto = Object.getPrototypeOf(proto)) {
        const name = (proto.constructor as { name?: string } | undefined)?.name;
        if (name === 'RuntimeException' || name === 'ToolError') return true;
    }

    return false;
}
