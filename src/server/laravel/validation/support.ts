/**
 * PHP and Illuminate\Support semantics the validator and translator rely on:
 * is_numeric, filter_var(FILTER_VALIDATE_INT), (string) casts, trim, mb_strlen,
 * str_getcsv, strtr, sequential str_replace, PHP 8 loose comparison, Str::snake,
 * Str::is, and Arr::get/has/set/dot/forget over plain JS objects and arrays
 * (a PHP array is a JS array when it is a list, otherwise a plain object).
 *
 * Kept byte-for-byte with PHP where the validator's messages depend on it.
 */
export type Bag = Record<string, unknown>;

/** An uploaded file as the validator sees it (Request's UploadedFile, or any File-like value). */
export interface FileLike {
    name: string;
    type: string;
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

export function isFile(value: unknown): value is FileLike {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        typeof (value as FileLike).name === 'string' &&
        typeof (value as FileLike).size === 'number' &&
        typeof (value as FileLike).arrayBuffer === 'function'
    );
}

/** A plain object or array that PHP would hold as an array (`is_array`). */
export function isArray(value: unknown): value is Bag | unknown[] {
    if (Array.isArray(value)) return true;
    if (typeof value !== 'object' || value === null) return false;
    if (isFile(value) || value instanceof Date) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** count() of a PHP array. */
export function count(value: Bag | unknown[]): number {
    return Array.isArray(value) ? value.length : Object.keys(value).length;
}

/** The entries of a PHP array (keys are strings, like JSON). */
export function entries(value: Bag | unknown[]): [string, unknown][] {
    if (Array.isArray(value)) return value.map((v, i) => [String(i), v]);
    return Object.entries(value);
}

export function keys(value: Bag | unknown[]): string[] {
    return Array.isArray(value) ? value.map((_, i) => String(i)) : Object.keys(value);
}

export function values(value: Bag | unknown[]): unknown[] {
    return Array.isArray(value) ? [...value] : Object.values(value);
}

/** array_is_list(). */
export function arrayIsList(value: Bag | unknown[]): boolean {
    if (Array.isArray(value)) return true;
    return Object.keys(value).every((k, i) => k === String(i));
}

/** gettype(). */
export function gettype(value: unknown): string {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') return 'boolean';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'double';
    if (typeof value === 'string') return 'string';
    if (isArray(value)) return 'array';
    return 'object';
}

/**
 * (string) $float: PHP uses the `precision` ini (14 significant digits, %G style),
 * so (string) 0.30000000000000004 is "0.3" and (string) 1e20 is "1.0E+20".
 */
export function phpFloatString(n: number): string {
    if (Number.isNaN(n)) return 'NAN';
    if (n === Infinity) return 'INF';
    if (n === -Infinity) return '-INF';
    if (n === 0) return Object.is(n, -0) ? '-0' : '0';
    const [mantissa, expRaw] = n.toExponential(13).split('e');
    const exp = Number(expRaw);
    if (exp < -4 || exp >= 14) {
        let m = mantissa.replace(/\.?0+$/, '');
        if (!m.includes('.')) m += '.0';
        return `${m}E${exp < 0 ? '-' : '+'}${Math.abs(exp)}`;
    }
    const fixed = n.toFixed(Math.max(0, 13 - exp));
    return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/** (string) $value. */
export function phpString(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < 9.2e18 ? BigInt(value).toString() : phpFloatString(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'string') return value;
    if (isArray(value)) return 'Array';
    if (value instanceof Date) return value.toISOString();
    return String(value);
}

const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\r\v\f]*$/;

/** is_numeric() (PHP 8: leading and trailing whitespace allowed). */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return true;
    if (typeof value === 'bigint') return true;
    return typeof value === 'string' && NUMERIC.test(value);
}

const PHP_INT_MAX = 9223372036854775807n;
const PHP_INT_MIN = -9223372036854775808n;

/** filter_var($value, FILTER_VALIDATE_INT): the integer, or false. */
export function filterInt(value: unknown): number | false {
    if (value === null || value === undefined || isArray(value) || typeof value === 'object') return false;
    let s: string;
    if (typeof value === 'boolean') s = value ? '1' : '';
    else if (typeof value === 'number') s = phpString(value);
    else s = String(value);
    s = s.replace(/^[ \t\r\v\n\0]+|[ \t\r\v\n\0]+$/g, '');
    const m = /^([+-]?)(0|[1-9]\d*)$/.exec(s);
    if (!m) return false;
    const big = BigInt(m[1] === '-' ? `-${m[2]}` : m[2]);
    if (big > PHP_INT_MAX || big < PHP_INT_MIN) return false;
    return Number(big);
}

/** filter_var($value, FILTER_VALIDATE_IP[, flags]). */
export function filterIp(value: unknown, flag?: 'ipv4' | 'ipv6'): boolean {
    if (typeof value !== 'string' && typeof value !== 'number') return false;
    const s = phpString(value);
    if (flag !== 'ipv6' && isIpv4(s)) return true;
    if (flag !== 'ipv4' && isIpv6(s)) return true;
    return false;
}

function isIpv4(s: string): boolean {
    const parts = s.split('.');
    if (parts.length !== 4) return false;
    return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

function isIpv6(s: string): boolean {
    if (!/^[0-9A-Fa-f:.]+$/.test(s) || s.length < 2) return false;
    let str = s;
    let groupsNeeded = 8;
    // Embedded IPv4 tail.
    const lastColon = str.lastIndexOf(':');
    if (str.includes('.')) {
        const tail = str.slice(lastColon + 1);
        if (!isIpv4(tail)) return false;
        str = str.slice(0, lastColon + 1) + '0:0';
    }
    const dbl = str.indexOf('::');
    if (dbl !== -1 && str.indexOf('::', dbl + 1) !== -1) return false;
    const valid = (g: string) => /^[0-9A-Fa-f]{1,4}$/.test(g);
    if (dbl === -1) {
        const groups = str.split(':');
        return groups.length === groupsNeeded && groups.every(valid);
    }
    const left = str.slice(0, dbl);
    const right = str.slice(dbl + 2);
    const lg = left === '' ? [] : left.split(':');
    const rg = right === '' ? [] : right.split(':');
    if (![...lg, ...rg].every(valid)) return false;
    groupsNeeded -= 1;
    return lg.length + rg.length <= groupsNeeded;
}

/** filter_var($value, FILTER_VALIDATE_MAC). */
export function filterMac(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    return (
        /^[0-9A-Fa-f]{2}([-:])[0-9A-Fa-f]{2}(?:\1[0-9A-Fa-f]{2}){4}$/.test(value) ||
        /^[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}$/.test(value)
    );
}

/** trim() with PHP's default character list. */
export function phpTrim(value: string, chars = ' \t\n\r\0\x0B'): string {
    let start = 0;
    let end = value.length;
    while (start < end && chars.includes(value[start])) start++;
    while (end > start && chars.includes(value[end - 1])) end--;
    return value.slice(start, end);
}

/** mb_strlen(): code points. */
export function mbStrlen(value: string): number {
    let n = 0;
    for (const _ of value) n++;
    return n;
}

/** strlen(): UTF-8 bytes. */
export function strlen(value: string): number {
    return Buffer.byteLength(value, 'utf8');
}

/** mb_substr($s, $start, $length). */
export function mbSubstr(value: string, start: number, length?: number): string {
    const chars = [...value];
    return chars.slice(start, length === undefined ? undefined : start + length).join('');
}

/** Str::upper (mb_strtoupper). */
export function upper(value: string): string {
    return value.toUpperCase();
}

/** Str::lower (mb_strtolower). */
export function lower(value: string): string {
    return value.toLowerCase();
}

/** Str::ucfirst. */
export function ucfirst(value: string): string {
    const first = mbSubstr(value, 0, 1);
    return upper(first) + value.slice(first.length);
}

/** PHP ucwords() with the default delimiters (ASCII only, like the C locale). */
function ucwords(value: string): string {
    let out = '';
    let atStart = true;
    for (const ch of value) {
        out += atStart && ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch;
        atStart = ' \t\r\n\f\v'.includes(ch);
    }
    return out;
}

const snakeCache = new Map<string, string>();

/** Str::snake. */
export function snake(value: string, delimiter = '_'): string {
    const key = `${value}\u0000${delimiter}`;
    const cached = snakeCache.get(key);
    if (cached !== undefined) return cached;
    let out = value;
    if (!/^[a-z]+$/.test(value)) {
        out = ucwords(value).replace(/[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu, '');
        out = lower(out.replace(/(.)(?=[A-Z])/gsu, `$1${delimiter}`));
    }
    if (snakeCache.size >= 1000) snakeCache.clear(); // a request can name any key
    snakeCache.set(key, out);
    return out;
}

/** Str::studly. */
export function studly(value: string): string {
    const words = value.replace(/[-_]/g, ' ').split(/\s+/u).filter((w) => w !== '');
    return words.map((w) => ucfirst(w)).join('');
}

/** preg_quote(). */
export function pregQuote(value: string, delimiter?: string): string {
    const special = '.\\+*?[^]$(){}=!<>|:-#' + (delimiter ?? '');
    let out = '';
    for (const ch of value) {
        if (ch === '\0') out += '\\000';
        else out += special.includes(ch) ? `\\${ch}` : ch;
    }
    return out;
}

/** Str::is($pattern, $value). */
export function strIs(pattern: string | string[], value: unknown, ignoreCase = false): boolean {
    const v = phpString(value);
    for (const p of Array.isArray(pattern) ? pattern : [pattern]) {
        if (p === '*' || p === v) return true;
        if (ignoreCase && lower(p) === lower(v)) return true;
        const source = p
            .split('*')
            .map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
            .join('[\\s\\S]*');
        if (new RegExp(`^${source}$`, ignoreCase ? 'iu' : 'u').test(v)) return true;
    }
    return false;
}

/** Str::startsWith with a list of needles. */
export function startsWith(haystack: string, needles: string[]): boolean {
    return needles.some((n) => n !== '' && haystack.startsWith(n));
}

export function endsWith(haystack: string, needles: string[]): boolean {
    return needles.some((n) => n !== '' && haystack.endsWith(n));
}

/** strtr($subject, $pairs): one pass, longest key first. */
export function strtr(subject: string, pairs: Record<string, string>): string {
    const keysByLength = Object.keys(pairs)
        .filter((k) => k !== '')
        .sort((a, b) => b.length - a.length);
    if (keysByLength.length === 0) return subject;
    let out = '';
    let i = 0;
    outer: while (i < subject.length) {
        for (const k of keysByLength) {
            if (subject.startsWith(k, i)) {
                out += pairs[k];
                i += k.length;
                continue outer;
            }
        }
        out += subject[i];
        i++;
    }
    return out;
}

/** str_replace(array $search, array $replace, $subject): each pair applied in turn. */
export function strReplace(search: string | string[], replace: string | string[], subject: string): string {
    const searches = Array.isArray(search) ? search : [search];
    let out = subject;
    searches.forEach((s, i) => {
        if (s === '') return;
        const r = Array.isArray(replace) ? (replace[i] ?? '') : replace;
        out = out.split(s).join(r);
    });
    return out;
}

/** str_ireplace for a single needle. */
export function strIreplace(search: string, replace: string, subject: string): string {
    if (search === '') return subject;
    const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    return subject.replace(re, () => replace);
}

/**
 * str_getcsv($input, ',', '"', '\\'), as ValidationRuleParser uses it for rule parameters.
 */
export function strGetcsv(input: string): string[] {
    if (input === '') return [''];
    const out: string[] = [];
    let i = 0;
    const n = input.length;
    while (i <= n) {
        let field = '';
        // Leading spaces before an enclosure are dropped, otherwise kept.
        let j = i;
        while (j < n && (input[j] === ' ' || input[j] === '\t')) j++;
        if (j < n && input[j] === '"') {
            i = j + 1;
            for (;;) {
                if (i >= n) break;
                const ch = input[i];
                if (ch === '\\' && i + 1 < n) {
                    field += ch + input[i + 1];
                    i += 2;
                    continue;
                }
                if (ch === '"') {
                    if (input[i + 1] === '"') {
                        field += '"';
                        i += 2;
                        continue;
                    }
                    i++;
                    break;
                }
                field += ch;
                i++;
            }
            // Text after the closing enclosure up to the delimiter is appended.
            while (i < n && input[i] !== ',') {
                field += input[i];
                i++;
            }
        } else {
            while (i < n && input[i] !== ',') {
                field += input[i];
                i++;
            }
        }
        out.push(field);
        if (i >= n) break;
        i++; // delimiter
        if (i === n) {
            out.push('');
            break;
        }
    }
    return out;
}

/** PHP 8 loose comparison ($a == $b) for the scalar/array values a request carries. */
export function looseEquals(a: unknown, b: unknown): boolean {
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    if (a === b) return true;
    if (typeof a === 'boolean' || typeof b === 'boolean') return toBool(a) === toBool(b);
    if (a === null || b === null) {
        const other = a === null ? b : a;
        if (typeof other === 'string') return other === '';
        if (typeof other === 'number') return other === 0;
        if (isArray(other)) return count(other) === 0;
        return false;
    }
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    if (typeof a === 'number' || typeof b === 'number') {
        const num = (typeof a === 'number' ? a : b) as number;
        const other = typeof a === 'number' ? b : a;
        if (typeof other === 'string') {
            if (isNumeric(other)) return num === Number(phpTrim(other, ' \t\n\r\v\f'));
            return phpString(num) === other;
        }
        return false;
    }
    if (typeof a === 'string' && typeof b === 'string') {
        if (isNumeric(a) && isNumeric(b)) return Number(phpTrim(a, ' \t\n\r\v\f')) === Number(phpTrim(b, ' \t\n\r\v\f'));
        return a === b;
    }
    if (isArray(a) && isArray(b)) {
        const ka = keys(a);
        const kb = keys(b);
        if (ka.length !== kb.length) return false;
        const ob = Object.fromEntries(entries(b));
        return entries(a).every(([k, v]) => k in ob && looseEquals(v, ob[k]));
    }
    return false;
}

/** (bool) $value. */
export function toBool(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') return value !== '' && value !== '0';
    if (isArray(value)) return count(value) > 0;
    return true;
}

/** in_array($needle, $haystack, $strict). */
export function inArray(needle: unknown, haystack: unknown[], strict = false): boolean {
    if (strict) return haystack.some((v) => strictEquals(needle, v));
    return haystack.some((v) => looseEquals(needle, v));
}

/** PHP ===, with arrays compared by value. */
export function strictEquals(a: unknown, b: unknown): boolean {
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    if (isArray(a) && isArray(b)) {
        const ea = entries(a);
        const eb = entries(b);
        return ea.length === eb.length && ea.every(([k, v], i) => eb[i][0] === k && strictEquals(v, eb[i][1]));
    }
    if (typeof a === 'number' && typeof b === 'number') return a === b && Number.isInteger(a) === Number.isInteger(b);
    return a === b;
}

/** blank(). */
export function blank(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return phpTrim(value) === '';
    if (typeof value === 'number' || typeof value === 'boolean') return false;
    if (isArray(value)) return count(value) === 0;
    return false;
}

// --- Arr ------------------------------------------------------------------

/** Arr::exists. */
export function exists(container: unknown, key: string): boolean {
    if (Array.isArray(container)) {
        if (!/^(0|[1-9]\d*)$/.test(key)) return false;
        const i = Number(key);
        return i < container.length && i in container;
    }
    if (isArray(container)) return Object.prototype.hasOwnProperty.call(container, key);
    return false;
}

function child(container: unknown, key: string): unknown {
    return (container as Record<string, unknown>)[key];
}

/** Arr::get. */
export function arrGet(data: unknown, key: string | null, fallback: unknown = null): unknown {
    if (!isArray(data)) return fallback;
    if (key === null) return data;
    if (exists(data, key)) return child(data, key);
    if (!key.includes('.')) return fallback;
    let cur: unknown = data;
    for (const segment of key.split('.')) {
        if (isArray(cur) && exists(cur, segment)) cur = child(cur, segment);
        else return fallback;
    }
    return cur;
}

/** Arr::has (every key). */
export function arrHas(data: unknown, keysToCheck: string | string[]): boolean {
    const list = Array.isArray(keysToCheck) ? keysToCheck : [keysToCheck];
    if (!isArray(data) || count(data) === 0 || list.length === 0) return false;
    for (const key of list) {
        if (exists(data, key)) continue;
        let cur: unknown = data;
        for (const segment of key.split('.')) {
            if (isArray(cur) && exists(cur, segment)) cur = child(cur, segment);
            else return false;
        }
    }
    return true;
}

/** Arr::hasAny. */
export function arrHasAny(data: unknown, keysToCheck: string[]): boolean {
    if (!isArray(data) || count(data) === 0 || keysToCheck.length === 0) return false;
    return keysToCheck.some((k) => arrHas(data, k));
}

/** Arr::set (creates intermediate objects). */
export function arrSet(data: Bag | unknown[], key: string, value: unknown): void {
    const parts = key.split('.');
    let cur: Record<string, unknown> = data as Record<string, unknown>;
    while (parts.length > 1) {
        const part = parts.shift()!;
        if (cur[part] === undefined || cur[part] === null || !isArray(cur[part])) cur[part] = {};
        cur = cur[part] as Record<string, unknown>;
    }
    cur[parts[0]] = value;
}

/** Arr::forget for one key. */
export function arrForget(data: Bag | unknown[], key: string): void {
    if (exists(data, key)) {
        removeKey(data, key);
        return;
    }
    const parts = key.split('.');
    let cur: unknown = data;
    while (parts.length > 1) {
        const part = parts.shift()!;
        const next = isArray(cur) && exists(cur, part) ? child(cur, part) : undefined;
        if (next !== undefined && next !== null && isArray(next)) cur = next;
        else return;
    }
    if (isArray(cur) && exists(cur, parts[0])) removeKey(cur, parts[0]);
}

function removeKey(container: Bag | unknown[], key: string): void {
    if (Array.isArray(container)) {
        // PHP unset() leaves a hole; keep indexes stable.
        delete container[Number(key)];
        return;
    }
    delete container[key];
}

/** Arr::dot. Empty arrays are kept as leaves. */
export function arrDot(data: Bag | unknown[], prepend = ''): Map<string, unknown> {
    const out = new Map<string, unknown>();
    const walk = (value: Bag | unknown[], prefix: string) => {
        for (const [k, v] of entries(value)) {
            if (v === undefined && Array.isArray(value)) continue;
            if (isArray(v) && count(v) > 0) walk(v, `${prefix}${k}.`);
            else out.set(`${prefix}${k}`, v);
        }
    };
    walk(data, prepend);
    return out;
}

/** data_get with a concrete dot key (no wildcards). */
export function dataGet(data: unknown, key: string, fallback: unknown = null): unknown {
    let cur: unknown = data;
    for (const segment of key.split('.')) {
        if (isArray(cur) && exists(cur, segment)) cur = child(cur, segment);
        else return fallback;
    }
    return cur;
}

/** data_set($target, $key, $value, $overwrite) with `*` support. Returns the (possibly replaced) target. */
export function dataSet(target: unknown, key: string | string[], value: unknown, overwrite = true): unknown {
    const segments = Array.isArray(key) ? [...key] : key.split('.');
    const segment = segments.shift()!;
    if (segment === '*') {
        if (!isArray(target)) target = [];
        const t = target as Bag | unknown[];
        if (segments.length > 0) {
            for (const [k, v] of entries(t)) (t as Record<string, unknown>)[k] = dataSet(v, segments, value, overwrite);
        } else if (overwrite) {
            for (const [k] of entries(t)) (t as Record<string, unknown>)[k] = value;
        }
        return t;
    }
    if (isArray(target)) {
        const t = target as Record<string, unknown>;
        if (segments.length > 0) {
            if (!exists(target, segment)) t[segment] = [];
            t[segment] = dataSet(t[segment], segments, value, overwrite);
        } else if (overwrite || !exists(target, segment)) {
            t[segment] = value;
        }
        return target;
    }
    const fresh: Record<string, unknown> = {};
    if (segments.length > 0) fresh[segment] = dataSet(undefined, segments, value, overwrite);
    else if (overwrite) fresh[segment] = value;
    return fresh;
}

/**
 * Deep copy of plain data (files and other objects are kept by reference).
 * A `__proto__` key (JSON.parse keeps it as an own key) is dropped: writing it
 * would change the copy's prototype and the validator would stop seeing it as
 * an array.
 */
export function cloneData<T>(value: T): T {
    if (Array.isArray(value)) return value.map((v) => cloneData(v)) as T;
    if (isArray(value)) {
        const out: Bag = {};
        for (const [k, v] of Object.entries(value)) if (k !== '__proto__') out[k] = cloneData(v);
        return out as T;
    }
    return value;
}

/**
 * The shape json_encode() gives a PHP array: objects whose keys are exactly
 * 0..n-1 become lists. Used on validated() output, which Arr::set builds.
 */
export function toPhpShape(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => toPhpShape(v));
    if (isArray(value)) {
        const ks = Object.keys(value).filter((k) => k !== '__proto__');
        const mapped: Bag = {};
        for (const k of ks) mapped[k] = toPhpShape((value as Bag)[k]);
        if (ks.length > 0 && ks.every((k, i) => k === String(i))) return ks.map((k) => mapped[k]);
        return mapped;
    }
    return value;
}
