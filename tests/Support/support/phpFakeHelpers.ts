/**
 * Small PHP built-ins the ported API fakes (FakeCloudflare, FakeN8n, FakeDockerHub,
 * FakeTailscale, FakeGitLab, FakeSlack) lean on, with PHP's behaviour where it differs
 * from the obvious JS one.
 *
 *   urldecode('a+b%2Fc')            // 'a b/c'
 *   rawurldecode('a+b%2Fc')         // 'a+b/c'
 *   explode('=', 'a=b=c', 2)        // ['a', 'b=c']
 *   arraySlice([1, 2, 3], 1, -1)    // [2]
 *   isPhpArray(request.data())      // is_array(): a JS array or object
 *   isEmptyArray({})                // `=== []`: true for [] and {}
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** Percent-decodes bytes like PHP: a malformed `%` sequence stays as it is, never throws. */
function percentDecode(value: string): string {
    if (!value.includes('%')) return value;
    const bytes: number[] = [];
    for (let i = 0; i < value.length; i++) {
        const c = value[i];
        if (c === '%' && /^[0-9a-fA-F]{2}$/.test(value.slice(i + 1, i + 3))) {
            bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            for (const b of Buffer.from(c, 'utf8')) bytes.push(b);
        }
    }
    return Buffer.from(bytes).toString('utf8');
}

/** PHP `urldecode`: `+` is a space. */
export function urldecode(value: string): string {
    return percentDecode(value.replace(/\+/g, ' '));
}

/** PHP `rawurldecode`: `+` stays a plus. */
export function rawurldecode(value: string): string {
    return percentDecode(value);
}

/** PHP `explode($separator, $string, $limit)` for a positive limit: the last piece keeps the rest. */
export function explode(separator: string, value: string, limit = Number.MAX_SAFE_INTEGER): string[] {
    const parts = value.split(separator);
    if (parts.length <= limit) return parts;
    return [...parts.slice(0, limit - 1), parts.slice(limit - 1).join(separator)];
}

/** PHP `array_slice($array, $offset, $length)` on a list (negative offset and length count from the end). */
export function arraySlice<T>(items: T[], offset: number, length: number | null = null): T[] {
    const n = items.length;
    const start = offset < 0 ? Math.max(n + offset, 0) : Math.min(offset, n);
    const end = length === null ? n : length < 0 ? n + length : start + length;
    return end <= start ? [] : items.slice(start, Math.min(end, n));
}

/** PHP `is_array()`: a decoded PHP array is a JS array or a plain object. */
export function isPhpArray(value: unknown): value is Json {
    return value !== null && typeof value === 'object';
}

/** PHP `$value === []` for a value that is an array: empty list or empty object. */
export function isEmptyArray(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return isPhpArray(value) && Object.keys(value).length === 0;
}

/** PHP `(array) $value`: null is [], a scalar is [scalar], an array stays as it is. */
export function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

/** PHP `array_values()` over a list or an assoc array. */
export function arrayValues(value: unknown): Json[] {
    if (Array.isArray(value)) return [...value];
    return isPhpArray(value) ? Object.values(value) : [];
}

/** PHP `isset($array[$key])` on a JS object (own key, not null). */
export function has(target: unknown, key: string | number): boolean {
    return isPhpArray(target) && Object.hasOwn(target, key) && target[key] !== null && target[key] !== undefined;
}

/** PHP `base64_decode` (non-strict): stray characters are ignored. */
export function base64Decode(value: string): string {
    return Buffer.from(value, 'base64').toString('utf8');
}

/** PHP `base64_encode`. */
export function base64Encode(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64');
}

/** PHP `str_pad($value, $length, '0', STR_PAD_LEFT)`. */
export function zeroPad(value: number | string, length: number): string {
    return String(value).padStart(length, '0');
}
