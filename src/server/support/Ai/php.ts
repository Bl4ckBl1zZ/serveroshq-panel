/**
 * PHP helpers the AI, assistant, fixes and workflow ports share.
 */
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

/** PHP's RuntimeException with its code (`new RuntimeException($message, 422)`). */
export class CodedRuntimeException extends RuntimeException {
    constructor(
        message: string,
        public readonly code: number = 0,
        options?: { cause?: unknown },
    ) {
        super(message, options);
    }
}

/** `$e->getCode()` of a RuntimeException. */
export function codeOf(e: unknown): number {
    return e instanceof CodedRuntimeException ? e.code : 0;
}

/** PHP's `?:`: the value unless it's falsy ('' , '0', 0, null, false, empty array). */
export function elvis<T, F>(value: T, fallback: F): T | F {
    return phpTruthy(value) ? value : fallback;
}

export function phpTruthy(value: unknown): boolean {
    if (value === null || value === undefined || value === false || value === 0 || value === '' || value === '0') return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value as object).length > 0;
    if (typeof value === 'number' && Number.isNaN(value)) return true;
    return true;
}

/** mb_substr. */
export function mbSubstr(value: string, start: number, length: number | null = null): string {
    const chars = [...value];
    const from = start < 0 ? Math.max(0, chars.length + start) : start;
    const to = length === null ? chars.length : length < 0 ? chars.length + length : from + length;
    return chars.slice(from, Math.max(from, to)).join('');
}

export function mbStrlen(value: string): number {
    return [...value].length;
}

/** ucfirst (ASCII, like PHP 8). */
export function ucfirst(value: string): string {
    return value === '' ? value : value[0].toUpperCase() + value.slice(1);
}

/** `is_numeric`. */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'string') return false;
    return /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);
}

/** `(int)` on a PHP scalar. */
export function toInt(value: unknown): number {
    if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
        const m = /^\s*[+-]?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(value);
        return m ? Math.trunc(Number(m[0])) : 0;
    }
    return 0;
}

/** `(string)` on a PHP scalar. */
export function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

/** `is_array`: a list or an object that isn't null. */
export function isArr(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

/** `(array) $value` for a decoded JSON value: a list or a record's values as entries. */
export function asList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value !== null && typeof value === 'object') return Object.values(value);
    if (value === null || value === undefined) return [];
    return [value];
}

/** round($n, 2) like PHP (half away from zero). */
export function round(n: number, precision = 0): number {
    const f = 10 ** precision;
    const v = Math.abs(n) * f;
    const r = Math.round(Number(v.toPrecision(15)));
    return (Math.sign(n) * r) / f;
}

/** number_format($n, $decimals). */
export function numberFormat(n: number, decimals = 0): string {
    const fixed = round(n, decimals).toFixed(decimals);
    const [int, frac] = fixed.split('.');
    const sign = int.startsWith('-') ? '-' : '';
    const digits = int.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return sign + digits + (frac !== undefined ? '.' + frac : '');
}

/** json_encode($value, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE). */
export function prettyJson(value: unknown): string {
    return JSON.stringify(value ?? null, null, 4)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/** json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE). */
export function plainJson(value: unknown): string {
    return JSON.stringify(value ?? null)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/** The services of a machine's inventory that have a string key. */
export function inventoryServices(inventory: unknown): Record<string, unknown>[] {
    const services = isArr(inventory) ? (inventory as Record<string, unknown>).services : null;
    return asList(isArr(services) ? services : []).filter((s): s is Record<string, unknown> => isArr(s) && typeof (s as Record<string, unknown>).key === 'string') as Record<string, unknown>[];
}

/** gmdate($format, $seconds) for the few letters the ports use (M j H:i:s, Y-m-d). */
export function gmdate(format: string, seconds: number): string {
    const d = new Date(seconds * 1000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pad = (n: number) => String(n).padStart(2, '0');
    let out = '';
    for (const c of format) {
        switch (c) {
            case 'M': out += months[d.getUTCMonth()]; break;
            case 'j': out += String(d.getUTCDate()); break;
            case 'd': out += pad(d.getUTCDate()); break;
            case 'm': out += pad(d.getUTCMonth() + 1); break;
            case 'Y': out += String(d.getUTCFullYear()); break;
            case 'H': out += pad(d.getUTCHours()); break;
            case 'i': out += pad(d.getUTCMinutes()); break;
            case 's': out += pad(d.getUTCSeconds()); break;
            default: out += c;
        }
    }
    return out;
}
