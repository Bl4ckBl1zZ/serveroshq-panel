/**
 * PHP array helpers the cloud provider fakes (FakeDigitalOcean, FakeHetzner, FakeVultr,
 * FakeB2, FakeR2) share, so their ports behave like the PHP builtins they call.
 *
 *   arraySlice([1, 2, 3], -1, 5)              // [3], like array_slice
 *   isEmptyArray([]) && isEmptyArray({})      // true, like `$value === []`
 *   arrayCast('x')                            // ['x'], like (array) 'x'
 *   arrayReplaceRecursive({ a: { b: 1 } }, { a: { c: 2 } })   // { a: { b: 1, c: 2 } }
 */

/** A PHP array as JS sees it: a plain object or an array. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PhpArray = Record<string, any>;

/** `is_array($value)`: arrays and plain objects (decoded JSON objects) count. */
export function isPhpArray(value: unknown): value is PhpArray {
    return value !== null && typeof value === 'object' && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** `$value === []`: an empty array or an empty object. */
export function isEmptyArray(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return isPhpArray(value) && Object.keys(value).length === 0;
}

/** `(array) $value`: null is [], arrays stay, scalars are wrapped. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function arrayCast(value: unknown): any {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

/**
 * A decoded request body as PHP's `json_decode($body, true)` gives it: an empty JSON
 * object `{}` becomes `[]`, so echoing it back encodes `[]` again. Returns a copy.
 */
export function phpDecoded<T>(value: T): T {
    if (Array.isArray(value)) return value.map((item) => phpDecoded(item)) as T;
    if (isPhpArray(value)) {
        const keys = Object.keys(value);
        if (keys.length === 0) return [] as T;
        const out: PhpArray = {};
        for (const key of keys) out[key] = phpDecoded(value[key]);
        return out as T;
    }
    return value;
}

/** `array_map('strval', $query)`: every scalar becomes its PHP string. */
export function mapStrval(query: PhpArray): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
        out[key] = value !== null && typeof value === 'object' ? 'Array' : strvalScalar(value);
    }
    return Array.isArray(query) ? (Object.values(out) as unknown as Record<string, string>) : out;
}

function strvalScalar(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

/** `array_values($value)` for a list or an object. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function arrayValues(value: unknown): any[] {
    if (Array.isArray(value)) return [...value];
    if (isPhpArray(value)) return Object.values(value);
    return [];
}

/** `array_slice($items, $offset, $length)` on a list, negative offsets and lengths included. */
export function arraySlice<T>(items: T[], offset: number, length: number | null = null): T[] {
    const count = items.length;
    let start = offset < 0 ? Math.max(0, count + offset) : Math.min(offset, count);
    if (start > count) start = count;
    let end: number;
    if (length === null) end = count;
    else if (length < 0) end = Math.max(start, count + length);
    else end = Math.min(count, start + length);
    return items.slice(start, end);
}

/** `array_replace_recursive($base, $replacement)`: arrays merge key by key, anything else replaces. */
export function arrayReplaceRecursive(base: PhpArray, replacement: PhpArray): PhpArray {
    const out: PhpArray = Array.isArray(base) ? [...base] : { ...base };
    for (const [key, value] of Object.entries(replacement)) {
        const current = out[key];
        out[key] = isPhpArray(current) && isPhpArray(value) ? arrayReplaceRecursive(current, value) : value;
    }
    return out;
}

/** PHP `base64_decode($value, true)`: false when the value holds characters outside the alphabet. */
export function base64DecodeStrict(value: string): Buffer | false {
    const alphabet = /[A-Za-z0-9+/]/;
    let chars = '';
    let padding = 0;
    for (const ch of value) {
        if (ch === '=') {
            padding++;
            continue;
        }
        if (/[ \t\r\n]/.test(ch)) continue;
        if (!alphabet.test(ch) || padding > 0) return false;
        chars += ch;
    }
    if (chars.length % 4 === 1) return false;
    if (padding > 0 && (padding > 2 || (chars.length + padding) % 4 !== 0)) return false;
    return Buffer.from(chars, 'base64');
}
