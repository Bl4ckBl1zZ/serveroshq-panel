/**
 * Small PHP built-ins the integration code leans on, with PHP's semantics:
 * multibyte functions count code points (not UTF-16 units), parse_url keeps
 * PHP's parts, array_filter without a callback drops every falsy value.
 *
 *   mbSubstr('héllo', 0, 2)              // 'hé'
 *   mbStrimwidth('a long name', 0, 6, '…') // 'a lon…'
 *   parseUrl('https://a.b:8443/x?y=1')   // { scheme: 'https', host: 'a.b', port: 8443, path: '/x', query: 'y=1' }
 */
import { mbStrwidth } from '@/server/laravel/str';

/** mb_substr($s, $start, $length). */
export function mbSubstr(value: string, start: number, length?: number | null): string {
    const chars = Array.from(value);
    const from = start < 0 ? Math.max(0, chars.length + start) : start;
    if (length === undefined || length === null) return chars.slice(from).join('');
    const to = length < 0 ? chars.length + length : from + length;
    return chars.slice(from, Math.max(from, to)).join('');
}

/** mb_strimwidth($s, $start, $width, $trim): cut to a display width, with the marker inside it. */
export function mbStrimwidth(value: string, start: number, width: number, trim = ''): string {
    const chars = Array.from(value).slice(start);
    const rest = chars.join('');
    if (mbStrwidth(rest) <= width) return rest;
    const room = width - mbStrwidth(trim);
    let out = '';
    let used = 0;
    for (const ch of chars) {
        const w = mbStrwidth(ch);
        if (used + w > room) break;
        out += ch;
        used += w;
    }
    return out + trim;
}

export interface PhpUrlParts {
    scheme?: string;
    host?: string;
    port?: number;
    user?: string;
    pass?: string;
    path?: string;
    query?: string;
    fragment?: string;
}

/** parse_url($url): null where PHP returns false. Covers the absolute and path-only forms the panel uses. */
export function parseUrl(url: string): PhpUrlParts | null {
    const parts: PhpUrlParts = {};
    let rest = url;
    const hash = rest.indexOf('#');
    if (hash !== -1) {
        parts.fragment = rest.slice(hash + 1);
        rest = rest.slice(0, hash);
    }
    const q = rest.indexOf('?');
    if (q !== -1) {
        parts.query = rest.slice(q + 1);
        rest = rest.slice(0, q);
    }
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(rest);
    if (scheme && rest.slice(scheme[0].length).startsWith('//')) {
        parts.scheme = scheme[1];
        rest = rest.slice(scheme[0].length);
    } else if (scheme && !/^\d+$/.test(rest.slice(scheme[0].length).split('/')[0] ?? '')) {
        parts.scheme = scheme[1];
        parts.path = rest.slice(scheme[0].length);
        return parts;
    }
    if (rest.startsWith('//')) {
        rest = rest.slice(2);
        const slash = rest.indexOf('/');
        let authority = slash === -1 ? rest : rest.slice(0, slash);
        rest = slash === -1 ? '' : rest.slice(slash);
        const at = authority.lastIndexOf('@');
        if (at !== -1) {
            const info = authority.slice(0, at);
            authority = authority.slice(at + 1);
            const colon = info.indexOf(':');
            parts.user = colon === -1 ? info : info.slice(0, colon);
            if (colon !== -1) parts.pass = info.slice(colon + 1);
        }
        let host = authority;
        const v6 = /^(\[[^\]]*\])(?::(\d*))?$/.exec(authority);
        if (v6) {
            host = v6[1];
            if (v6[2] !== undefined && v6[2] !== '') parts.port = Number(v6[2]);
        } else {
            const colon = authority.lastIndexOf(':');
            if (colon !== -1) {
                const port = authority.slice(colon + 1);
                host = authority.slice(0, colon);
                if (port !== '') {
                    if (!/^\d+$/.test(port) || Number(port) > 65535) return null;
                    parts.port = Number(port);
                }
            }
        }
        if (host === '' && parts.scheme !== undefined && parts.scheme !== 'file') return null;
        parts.host = host;
    }
    if (rest !== '') parts.path = rest;
    return parts;
}

/** filled($value). */
export function filled(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (Array.isArray(value)) return value.length > 0;
    return true;
}

/** PHP truthiness, as array_filter() with no callback and `if ($x)` read a value. */
export function truthy(value: unknown): boolean {
    if (value === null || value === undefined || value === false || value === 0 || value === '' || value === '0') return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
}

/** array_filter($list) on a list: drops the falsy values and keeps the order. */
export function filterList<T>(list: (T | null | undefined | false | '')[]): T[] {
    return list.filter((value) => truthy(value)) as T[];
}

/** array_filter($assoc, fn ($v) => $v !== null). */
export function withoutNulls<T extends Record<string, unknown>>(record: T): Partial<T> {
    return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}

/** PHP's `is_int`. */
export function isInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
}

/** PHP's `is_array` for decoded JSON (lists and maps). */
export function isArray(value: unknown): value is Record<string, unknown> | unknown[] {
    return value !== null && typeof value === 'object';
}

/** A decoded JSON map (PHP array with string keys), or {} for anything else. */
export function asRecord(value: unknown): Record<string, unknown> {
    if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** A decoded JSON list's values (PHP `(array) $x` iterated), or [] for anything else. */
export function asList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value as Record<string, unknown>) : [];
}

/** strcasecmp($a, $b) === 0. */
export function sameIgnoringCase(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/** ctype_digit($s). */
export function ctypeDigit(value: string): boolean {
    return /^\d+$/.test(value);
}

/** hash_equals($known, $given): constant time for equal lengths. */
export function hashEquals(known: string, given: string): boolean {
    if (known.length !== given.length) return false;
    let diff = 0;
    for (let i = 0; i < known.length; i++) diff |= known.charCodeAt(i) ^ given.charCodeAt(i);
    return diff === 0;
}

const numeric = (value: unknown): boolean => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(value));

/** PHP 8's `$a == $b`: arrays by key and value (any order), null and bools by truthiness, numeric strings as numbers. */
export function looseEquals(a: unknown, b: unknown): boolean {
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    const isArr = (v: unknown) => v !== null && typeof v === 'object';
    if (isArr(a) && isArr(b)) {
        const ra = asRecord(a);
        const rb = asRecord(b);
        const ka = Object.keys(ra);
        if (ka.length !== Object.keys(rb).length) return false;
        return ka.every((key) => key in rb && looseEquals(ra[key], rb[key]));
    }
    if (a === null || b === null || typeof a === 'boolean' || typeof b === 'boolean') {
        if (a === null && b === null) return true;
        if ((a === null && typeof b === 'string') || (b === null && typeof a === 'string')) return (a ?? b) === '';
        return truthy(a) === truthy(b);
    }
    if (isArr(a) || isArr(b)) return false;
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    if (numeric(a) && numeric(b)) return Number(a) === Number(b);
    if (typeof a === 'number' || typeof b === 'number') return String(a) === String(b);
    return a === b;
}
