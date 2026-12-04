/**
 * PHP built-ins the cloud server providers (Hetzner, DigitalOcean, Vultr, AWS, OVHcloud,
 * Proxmox) lean on, with PHP's semantics.
 *
 *   dig(body, 'meta', 'pagination', 'next_page')   // $body['meta']['pagination']['next_page'] ?? null
 *   spaceship([false, 2], [true, 1])               // -1, PHP's [..] <=> [..]
 *   versionCompare('24.04', '22.04')               // 1
 *   phpRound(2048 / 1024, 2)                       // round(..., 2)
 */
export { rawurlencode } from '@/server/httpClient/php';

export type Row = Record<string, unknown>;

/** `$a['x']['y'] ?? null`: null when any step is missing or isn't an array. */
export function dig(value: unknown, ...keys: (string | number)[]): unknown {
    let current: unknown = value;
    for (const key of keys) {
        if (current === null || typeof current !== 'object') return null;
        if (current instanceof Map) {
            current = current.get(key);
        } else {
            current = (current as Record<string, unknown>)[String(key)];
        }
        if (current === undefined) return null;
    }
    return current ?? null;
}

/** isset($value): not null or missing. */
export function isset(value: unknown): boolean {
    return value !== null && value !== undefined;
}

/** is_string. */
export function isString(value: unknown): value is string {
    return typeof value === 'string';
}

/** is_array on decoded JSON: a list or a map. */
export function isRow(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** is_array($x) for decoded JSON (a list reads by index like a map). */
export function isArrayValue(value: unknown): value is Row {
    return value !== null && typeof value === 'object';
}

/** `(array) $x` over decoded JSON, as a list of its values. */
export function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value !== null && typeof value === 'object') return Object.values(value as Row);
    return value === null || value === undefined ? [] : [value];
}

/** The rows of `(array) $x`, keeping only the arrays (PHP's `if (is_array($item))`). */
export function rows(value: unknown): Row[] {
    return values(value).filter((item): item is Row => item !== null && typeof item === 'object' && !Array.isArray(item));
}

/** `(array) $x` as a map (a scalar or null gives {}). */
export function row(value: unknown): Row {
    if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
    return value !== null && typeof value === 'object' ? (value as Row) : {};
}

/** is_numeric. */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    return typeof value === 'string' && /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value);
}

/** PHP 8's `<=>` on two scalars. */
export function compareScalar(a: unknown, b: unknown): number {
    if (typeof a === 'boolean' || typeof b === 'boolean' || a === null || b === null) {
        const x = Boolean(a);
        const y = Boolean(b);
        return x === y ? 0 : x ? 1 : -1;
    }
    if (typeof a === 'string' && typeof b === 'string') {
        if (isNumeric(a) && isNumeric(b)) return Math.sign(Number(a) - Number(b));
        return a < b ? -1 : a > b ? 1 : 0;
    }
    const x = Number(a);
    const y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/** PHP's `[..] <=> [..]` on two lists of the same length: the first difference decides. */
export function spaceship(a: unknown[], b: unknown[]): number {
    if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    for (let i = 0; i < a.length; i++) {
        const c = compareScalar(a[i], b[i]);
        if (c !== 0) return c;
    }
    return 0;
}

/** strcmp, by bytes, as -1/0/1. */
export function strcmp(a: string, b: string): number {
    const x = Buffer.from(a, 'utf8');
    const y = Buffer.from(b, 'utf8');
    return Math.sign(Buffer.compare(x, y));
}

/** array_search($needle, $list, true): the index, or false. */
export function searchIndex(needle: unknown, list: readonly unknown[]): number | false {
    const index = list.indexOf(needle);
    return index === -1 ? false : index;
}

/** `array_search(..) <=> array_search(..)` where either may be false (PHP compares false as a bool). */
export function compareSearch(a: number | false, b: number | false): number {
    return compareScalar(a, b);
}

/** round($value, $precision), half away from zero like PHP. */
export function phpRound(value: number, precision = 0): number {
    const factor = 10 ** precision;
    const scaled = value * factor;
    // PHP pre-rounds to 15 significant digits before rounding, so 1.005 * 100 rounds up.
    const pre = Number(scaled.toPrecision(15));
    const rounded = Math.sign(pre) * Math.round(Math.abs(pre));
    return rounded / factor;
}

/** strtok($s, $sep) once: the first token. */
export function firstToken(value: string, separators: string): string | false {
    let start = 0;
    while (start < value.length && separators.includes(value[start])) start++;
    if (start >= value.length) return false;
    let end = start;
    while (end < value.length && !separators.includes(value[end])) end++;
    return value.slice(start, end);
}

const SPECIAL: Record<string, number> = { dev: 0, alpha: 1, a: 1, beta: 2, b: 2, RC: 3, rc: 3, '#': 4, pl: 5, p: 5 };

function canonical(version: string): string[] {
    let v = version.replace(/[-_+]/g, '.');
    v = v.replace(/(\d)([^\d.])/g, '$1.$2').replace(/([^\d.])(\d)/g, '$1.$2');
    return v.split('.').filter((part) => part !== '');
}

function order(part: string): number {
    if (/^\d+$/.test(part)) return SPECIAL['#'];
    return SPECIAL[part] ?? -1;
}

/** version_compare($a, $b): -1, 0 or 1. */
export function versionCompare(a: string, b: string): number {
    const x = canonical(a);
    const y = canonical(b);
    const length = Math.max(x.length, y.length);
    for (let i = 0; i < length; i++) {
        const p = x[i];
        const q = y[i];
        // A version that runs out compares as "#" against the other's next part: 1.0 < 1.0.1, 1.0 > 1.0rc1.
        if (p === undefined) return order(q!) >= SPECIAL['#'] ? -1 : 1;
        if (q === undefined) return order(p) >= SPECIAL['#'] ? 1 : -1;
        const pn = /^\d+$/.test(p);
        const qn = /^\d+$/.test(q);
        let c: number;
        if (pn && qn) c = Math.sign(Number(p) - Number(q));
        else c = Math.sign(order(p) - order(q));
        if (c !== 0) return c;
    }
    return 0;
}

/** array_fill_keys($keys, $value). */
export function fillKeys<T>(keys: string[], value: T): Record<string, T> {
    return Object.fromEntries(keys.map((key) => [key, value]));
}

/** `ctype_digit($id) ? (int) $id : $id`, for ids sent as numbers where they are numbers. */
export function ctypeDigitOrString(id: string): number | string {
    return /^\d+$/.test(id) ? Number(id) : id;
}

/** strnatcasecmp($a, $b): runs of digits compare as numbers, letters without case. */
export function strnatcasecmp(a: string, b: string): number {
    const chunks = (s: string) => s.toLowerCase().match(/\d+|\D+/g) ?? [];
    const x = chunks(a);
    const y = chunks(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const p = x[i];
        const q = y[i];
        if (/^\d/.test(p) && /^\d/.test(q)) {
            const c = Math.sign(Number(p) - Number(q));
            if (c !== 0) return c;
        } else if (p !== q) {
            return p < q ? -1 : 1;
        }
    }

    return Math.sign(x.length - y.length);
}

/** array_chunk($list, $size). */
export function chunk<T>(list: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}
