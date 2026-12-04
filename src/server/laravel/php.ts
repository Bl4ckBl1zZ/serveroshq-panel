/**
 * PHP serialize()/unserialize() for scalars and arrays: what Laravel's
 * `encrypt()` (serialize=true) wraps around values, e.g. Fortify's
 * `users.two_factor_secret` = encrypt('BASE32...') -> plaintext `s:32:"BASE32...";`.
 *
 * PHP arrays map to JS arrays when their keys are 0..n-1 in order, otherwise to
 * plain objects. Objects (`O:`) are not supported (the app never serialises them).
 */

export type PhpValue = null | boolean | number | string | PhpValue[] | { [key: string]: PhpValue };

/**
 * PHP float formatting with serialize_precision = -1 (serialize, json_encode, var_export):
 * the shortest round-trip digits, printed like zend_gcvt(precision 17): exponent form
 * ('1.0E+25', '1.0E-5') when the decimal point would sit before -3 or after 17 digits.
 */
export function phpFloat(n: number): string {
    if (Number.isNaN(n)) return 'NAN';
    if (n === Infinity) return 'INF';
    if (n === -Infinity) return '-INF';
    if (Object.is(n, -0)) return '-0';
    if (n === 0) return '0';
    const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(n.toExponential());
    if (!m) return String(n);
    const sign = m[1];
    const digits = m[2] + (m[3] ?? '');
    const decpt = Number(m[4]) + 1;
    if (decpt < -3 || decpt > 17) {
        const exp = decpt - 1;
        return `${sign}${digits[0]}.${digits.slice(1) || '0'}E${exp < 0 ? '-' : '+'}${Math.abs(exp)}`;
    }
    if (decpt <= 0) return `${sign}0.${'0'.repeat(-decpt)}${digits}`;
    if (decpt >= digits.length) return `${sign}${digits}${'0'.repeat(decpt - digits.length)}`;
    return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
}

/**
 * A float that serialize() must write as `d:` even when it has no fraction (PHP's 1.0).
 * JS numbers can't tell 1.0 from 1, so plain integral numbers serialize as `i:`.
 */
export class PhpFloat {
    constructor(readonly value: number) {}
    valueOf(): number {
        return this.value;
    }
}

function serializeKey(key: string | number): string {
    if (typeof key === 'number') return `i:${key};`;
    // PHP casts decimal integer strings to int keys.
    if (/^(0|-?[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key))) return `i:${key};`;
    return `s:${Buffer.byteLength(key, 'utf8')}:"${key}";`;
}

export function serialize(value: unknown): string {
    if (value === null || value === undefined) return 'N;';
    if (typeof value === 'boolean') return `b:${value ? 1 : 0};`;
    if (typeof value === 'number') {
        return Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER && !Object.is(value, -0) ? `i:${value};` : `d:${phpFloat(value)};`;
    }
    if (typeof value === 'bigint') return `i:${value.toString()};`;
    if (value instanceof PhpFloat) return `d:${phpFloat(value.value)};`;
    if (typeof value === 'string') return `s:${Buffer.byteLength(value, 'utf8')}:"${value}";`;
    if (Array.isArray(value)) {
        return `a:${value.length}:{${value.map((v, i) => `i:${i};${serialize(v)}`).join('')}}`;
    }
    if (value instanceof Date) throw new Error('serialize(): DateTime objects are not supported (store a timestamp or a string).');
    if (typeof value === 'object') {
        // Only plain objects stand for PHP arrays; a Map, Set or class instance would lose data.
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) {
            throw new Error(`serialize(): ${(value as object).constructor?.name ?? 'object'} instances are not supported (use plain objects and arrays).`);
        }
        const entries = Object.entries(value as Record<string, unknown>);
        return `a:${entries.length}:{${entries.map(([k, v]) => serializeKey(k) + serialize(v)).join('')}}`;
    }
    throw new Error(`serialize(): unsupported type ${typeof value}`);
}

export class UnserializeError extends Error {}

/** unserialize(). Throws UnserializeError on malformed input (PHP returns false + notice). */
export function unserialize(input: string): PhpValue {
    const buf = Buffer.from(input, 'utf8');
    let pos = 0;

    const expect = (ch: string) => {
        if (String.fromCharCode(buf[pos]) !== ch) throw new UnserializeError(`unserialize(): expected '${ch}' at offset ${pos}`);
        pos++;
    };
    const readUntil = (ch: string): string => {
        const end = buf.indexOf(ch, pos, 'latin1');
        if (end === -1) throw new UnserializeError(`unserialize(): unterminated value at offset ${pos}`);
        const s = buf.toString('latin1', pos, end);
        pos = end + 1;
        return s;
    };

    const parse = (): PhpValue => {
        const type = String.fromCharCode(buf[pos]);
        pos++;
        switch (type) {
            case 'N':
                expect(';');
                return null;
            case 'b': {
                expect(':');
                return readUntil(';') === '1';
            }
            case 'i': {
                expect(':');
                return Number(readUntil(';'));
            }
            case 'd': {
                expect(':');
                const raw = readUntil(';');
                if (raw === 'NAN') return Number.NaN;
                if (raw === 'INF') return Infinity;
                if (raw === '-INF') return -Infinity;
                return Number(raw);
            }
            case 's': {
                expect(':');
                const len = Number(readUntil(':'));
                expect('"');
                const s = buf.toString('utf8', pos, pos + len);
                pos += len;
                expect('"');
                expect(';');
                return s;
            }
            case 'a': {
                expect(':');
                const count = Number(readUntil(':'));
                expect('{');
                const keys: (string | number)[] = [];
                const values: PhpValue[] = [];
                for (let i = 0; i < count; i++) {
                    const key = parse();
                    if (typeof key !== 'string' && typeof key !== 'number') throw new UnserializeError('unserialize(): invalid array key');
                    keys.push(key);
                    values.push(parse());
                }
                expect('}');
                const isList = keys.every((k, i) => k === i);
                if (isList) return values;
                const obj: Record<string, PhpValue> = {};
                keys.forEach((k, i) => (obj[String(k)] = values[i]));
                return obj;
            }
            default:
                throw new UnserializeError(`unserialize(): unsupported type '${type}' at offset ${pos - 1}`);
        }
    };

    const value = parse();
    if (pos !== buf.length) throw new UnserializeError('unserialize(): trailing data');
    return value;
}

// ----------------------------------------------------------------------------
// PHP casts, for config files and code ported from `(bool)` / `(int)` / `(float)`.
// ----------------------------------------------------------------------------

/** `(bool) $v`: '' and '0' are false, every other string is true ('false', 'off' too). */
export function boolval(v: unknown): boolean {
    if (v === null || v === undefined || v === false) return false;
    if (v === true) return true;
    if (typeof v === 'number') return v !== 0; // NAN is true in PHP too
    if (typeof v === 'string') return v !== '' && v !== '0';
    if (Array.isArray(v)) return v.length > 0;
    // A plain object stands for a PHP array (empty is false); anything else is an object (true).
    if (typeof v === 'object') return Object.getPrototypeOf(v) !== Object.prototype || Object.keys(v as object).length > 0;
    return Boolean(v);
}

/** The leading numeric part of a string, as PHP reads it for casts ('12abc' -> 12, ' 1e3' -> 1000). */
function leadingNumber(s: string): number {
    const m = /^[ \t\n\r\v\f]*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/.exec(s);
    return m ? Number(m[1]) : 0;
}

/** `(int) $v`: truncates toward zero, numeric prefix of strings, 0 for non-numeric. */
export function intval(v: unknown): number {
    if (v === null || v === undefined || v === false) return 0;
    if (v === true) return 1;
    if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
    if (typeof v === 'string') {
        const n = leadingNumber(v);
        return Number.isFinite(n) ? Math.trunc(n) : 0;
    }
    if (Array.isArray(v)) return v.length ? 1 : 0;
    return 1;
}

/** `(float) $v`. */
export function floatval(v: unknown): number {
    if (v === null || v === undefined || v === false) return 0;
    if (v === true) return 1;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return leadingNumber(v);
    if (Array.isArray(v)) return v.length ? 1 : 0;
    return 1;
}

/** `(string) $v` for scalars: true -> '1', false/null -> '', floats with precision 14 like echo. */
export function strval(v: unknown): string {
    if (v === null || v === undefined || v === false) return '';
    if (v === true) return '1';
    if (typeof v === 'number') return phpFloatToString(v);
    return String(v);
}

/** PHP's float-to-string: %.14G ('0.3' for 0.1 + 0.2, '1.0E+25'). */
function phpFloatToString(n: number): string {
    if (Number.isNaN(n)) return 'NAN';
    if (!Number.isFinite(n)) return n > 0 ? 'INF' : '-INF';
    if (n === 0) return Object.is(n, -0) ? '-0' : '0';
    const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(n.toExponential(13));
    if (!m) return String(n);
    const sign = m[1];
    const digits = (m[2] + (m[3] ?? '')).replace(/0+$/, '') || '0';
    const exp = Number(m[4]);
    if (exp < -4 || exp >= 14) return `${sign}${digits[0]}.${digits.slice(1) || '0'}E${exp < 0 ? '-' : '+'}${Math.abs(exp)}`;
    const decpt = exp + 1;
    if (decpt <= 0) return `${sign}0.${'0'.repeat(-decpt)}${digits}`;
    if (decpt >= digits.length) return `${sign}${digits}${'0'.repeat(decpt - digits.length)}`;
    return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
}

/** parse_url($url, PHP_URL_HOST): the host or null ('' and bare paths have none). */
export function parseUrlHost(url: string | null | undefined): string | null {
    if (!url) return null;
    const m = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/.exec(url);
    // 'example.com:9000' and 'example.com:9000/x': PHP reads a short run of digits after the colon as a port, not a scheme.
    const port = /^([a-zA-Z0-9+.-]+):\d{1,5}(?:\/|$)/.exec(url);
    if (!m && port) return port[1];
    if (!m) return null;
    let authority = m[1];
    const at = authority.lastIndexOf('@');
    if (at !== -1) authority = authority.slice(at + 1);
    if (authority.startsWith('[')) {
        const end = authority.indexOf(']');
        return end === -1 ? authority : authority.slice(0, end + 1);
    }
    const host = authority.replace(/:\d*$/, '');
    return host === '' ? null : host;
}

/** rtrim($s, $chars) with PHP's default whitespace set. */
export function rtrim(s: string, chars = ' \t\n\r\0\x0B'): string {
    let end = s.length;
    while (end > 0 && chars.includes(s[end - 1])) end--;
    return s.slice(0, end);
}

/** ltrim($s, $chars). */
export function ltrim(s: string, chars = ' \t\n\r\0\x0B'): string {
    let start = 0;
    while (start < s.length && chars.includes(s[start])) start++;
    return s.slice(start);
}

/** trim($s, $chars). */
export function trim(s: string, chars = ' \t\n\r\0\x0B'): string {
    return ltrim(rtrim(s, chars), chars);
}
