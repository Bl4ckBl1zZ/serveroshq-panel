/**
 * Illuminate\Support\Str (and the fluent Stringable / str() helper) for the helpers
 * app/ uses, with PHP's multibyte semantics (code points, not UTF-16 units).
 *
 *   Str.slug('Hello World')            // 'hello-world'
 *   Str.limit(text, 120)               // width-based, like mb_strimwidth
 *   Str.random(40)                     // crypto, [A-Za-z0-9]
 *   str(message).before('\n').limit(120).toString()
 *
 * ascii/slug use voku/portable-ascii's 'en' map (data/strData.ts, generated from
 * the oracle). Behaviour is pinned by tests/fixtures/laravel/str.json.
 */
import crypto from 'node:crypto';
import { ASCII_EN, BIDI, MSWORD, TRANSLIT_BANKS, UNKNOWN_TRANSLITERATION_MARKERS, WHITESPACE } from './data/strData';

// ----------------------------------------------------------------------------
// internals
// ----------------------------------------------------------------------------

/** Code points (PHP mb_* functions count these). */
const chars = (s: string): string[] => Array.from(s);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\-/#]/g, '\\$&');

/** PCRE's \s with the u modifier (PHP sets UCP): Unicode spaces, not U+FEFF. */
const WS = '\\t\\n\\v\\f\\r \\x85\\p{Z}';

/** PHP strtr($str, $map): longest key first at each position, never re-scans output. */
export function strtr(str: string, map: Record<string, string>): string {
    const keys = Object.keys(map).filter((k) => k !== '');
    if (!keys.length) return str;
    const lengths = [...new Set(keys.map((k) => k.length))].sort((a, b) => b - a);
    let out = '';
    let i = 0;
    outer: while (i < str.length) {
        for (const len of lengths) {
            if (i + len > str.length) continue;
            const piece = str.substr(i, len);
            if (Object.prototype.hasOwnProperty.call(map, piece)) {
                out += map[piece];
                i += len;
                continue outer;
            }
        }
        out += str[i];
        i++;
    }
    return out;
}

/** str_replace with arrays: each search applied in order over the whole string. */
function strReplace(search: string[], replace: string[] | string, subject: string): string {
    let s = subject;
    search.forEach((needle, i) => {
        if (needle === '') return;
        const r = Array.isArray(replace) ? (replace[i] ?? '') : replace;
        s = s.split(needle).join(r);
    });
    return s;
}

/** East Asian Wide/Fullwidth ranges, as mb_strwidth counts them (2 columns). */
const WIDE: [number, number][] = [
    [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
    [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
    [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
    [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
    [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
    [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
    [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
    [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4],
    [0x17000, 0x18cff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e],
    [0x1f191, 0x1f19a], [0x1f200, 0x1f251], [0x1f300, 0x1f320], [0x1f32d, 0x1f335], [0x1f337, 0x1f37c],
    [0x1f37e, 0x1f393], [0x1f3a0, 0x1f3ca], [0x1f3cf, 0x1f3d3], [0x1f3e0, 0x1f3f0], [0x1f3f4, 0x1f3f4],
    [0x1f3f8, 0x1f43e], [0x1f440, 0x1f440], [0x1f442, 0x1f4fc], [0x1f4ff, 0x1f53d], [0x1f54b, 0x1f54e],
    [0x1f550, 0x1f567], [0x1f57a, 0x1f57a], [0x1f595, 0x1f596], [0x1f5a4, 0x1f5a4], [0x1f5fb, 0x1f64f],
    [0x1f680, 0x1f6c5], [0x1f6cc, 0x1f6cc], [0x1f6d0, 0x1f6d2], [0x1f6d5, 0x1f6d7], [0x1f6dc, 0x1f6df],
    [0x1f6eb, 0x1f6ec], [0x1f6f4, 0x1f6fc], [0x1f7e0, 0x1f7eb], [0x1f7f0, 0x1f7f0], [0x1f90c, 0x1f93a],
    [0x1f93c, 0x1f945], [0x1f947, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x2fffd], [0x30000, 0x3fffd],
];

function charWidth(ch: string): number {
    const cp = ch.codePointAt(0) ?? 0;
    for (const [lo, hi] of WIDE) {
        if (cp < lo) return 1;
        if (cp <= hi) return 2;
    }
    return 1;
}

/** mb_strwidth. */
export function mbStrwidth(s: string): number {
    let w = 0;
    for (const ch of s) w += charWidth(ch);
    return w;
}

/** mb_strimwidth($s, 0, $width, ''): the longest prefix that fits in $width columns. */
function strimwidth(s: string, width: number): string {
    let w = 0;
    let out = '';
    for (const ch of s) {
        const cw = charWidth(ch);
        if (w + cw > width) break;
        w += cw;
        out += ch;
    }
    return out;
}

/** mb_substr. */
function mbSubstr(s: string, start: number, length: number | null = null): string {
    const cs = chars(s);
    const n = cs.length;
    let from = start < 0 ? Math.max(0, n + start) : Math.min(start, n);
    let to: number;
    if (length === null) to = n;
    else if (length < 0) to = Math.max(from, n + length);
    else to = Math.min(n, from + length);
    if (from > n) from = n;
    return cs.slice(from, to).join('');
}

/** mb_strrpos in code points, or -1. */
function mbStrrpos(haystack: string, needle: string): number {
    const at = haystack.lastIndexOf(needle);
    return at === -1 ? -1 : chars(haystack.slice(0, at)).length;
}

/** mb_str_pad. */
function mbStrPad(value: string, length: number, pad: string, type: 'left' | 'right' | 'both'): string {
    const current = chars(value).length;
    const padChars = chars(pad);
    if (length <= current || padChars.length === 0) return value;
    const total = length - current;
    const make = (n: number) => {
        let out = '';
        for (let i = 0; i < n; i++) out += padChars[i % padChars.length];
        return out;
    };
    if (type === 'left') return make(total) + value;
    if (type === 'right') return value + make(total);
    const left = Math.floor(total / 2);
    return make(left) + value + make(total - left);
}

/** mb_convert_case(MB_CASE_TITLE): first cased letter of each word upper, the rest lower. */
function mbTitle(value: string): string {
    const cased = /[\p{Lowercase}\p{Uppercase}\p{Lt}]/u;
    const ignorable = /[\p{Mn}\p{Me}\p{Cf}\p{Lm}\p{Sk}'.:··՟״‘’․‧︓﹒﹕＇．：­]/u;
    let out = '';
    let inWord = false;
    for (const ch of value) {
        if (cased.test(ch)) {
            out += inWord ? ch.toLowerCase() : titleChar(ch);
            inWord = true;
        } else {
            out += ch;
            if (!ignorable.test(ch)) inWord = false;
        }
    }
    return out;
}

const TITLECASE: Record<string, string> = { 'ǆ': 'ǅ', 'Ǆ': 'ǅ', 'ǅ': 'ǅ', 'ǉ': 'ǈ', 'Ǉ': 'ǈ', 'ǈ': 'ǈ', 'ǌ': 'ǋ', 'Ǌ': 'ǋ', 'ǋ': 'ǋ', 'ǳ': 'ǲ', 'Ǳ': 'ǲ', 'ǲ': 'ǲ', 'ß': 'Ss' };

function titleChar(ch: string): string {
    return TITLECASE[ch] ?? ch.toUpperCase();
}

/** PHP's ucwords() (ASCII, default delimiters). */
function ucwords(value: string): string {
    return value.replace(/(^|[ \t\r\n\f\v])([a-z])/g, (_, d: string, c: string) => d + c.toUpperCase());
}

function randomInt(maxExclusive: number): number {
    return crypto.randomInt(0, maxExclusive);
}

function shuffle<T>(items: T[]): T[] {
    const a = [...items];
    for (let i = a.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

let lastUuid7: { ms: number; rand: Buffer } | null = null;
let lastUlid: { ms: number; rand: number[] } | null = null;

const PRINTABLE_ASCII_ONLY = /^[\x20-\x7E]*$/;
/** voku's $REGEX_ASCII: what remove_unsupported_chars strips (\x10 and \x13 are kept, as upstream). */
const UNSUPPORTED = /[^\x09\x10\x13\x0A\x0D\x20-\x7E]/gu;

// ----------------------------------------------------------------------------
// Str
// ----------------------------------------------------------------------------

type Needles = string | Iterable<string>;
const toList = (needles: Needles): string[] => (typeof needles === 'string' ? [needles] : [...needles]);

export const Str = {
    /** Str::after: everything after the first occurrence. */
    after(subject: string, search: string): string {
        if (search === '') return subject;
        const at = subject.indexOf(search);
        return at === -1 ? subject : subject.slice(at + search.length);
    },

    afterLast(subject: string, search: string): string {
        if (search === '') return subject;
        const pos = mbStrrpos(subject, search);
        if (pos === -1) return subject;
        return mbSubstr(subject, pos + chars(search).length);
    },

    before(subject: string, search: string): string {
        if (search === '') return subject;
        const at = subject.indexOf(search);
        return at === -1 ? subject : subject.slice(0, at);
    },

    beforeLast(subject: string, search: string): string {
        if (search === '') return subject;
        const pos = mbStrrpos(subject, search);
        if (pos === -1) return subject;
        return mbSubstr(subject, 0, pos);
    },

    between(subject: string, from: string, to: string): string {
        if (from === '' || to === '') return subject;
        return Str.beforeLast(Str.after(subject, from), to);
    },

    /** Str::betweenFirst: the smallest part between from and to. */
    betweenFirst(subject: string, from: string, to: string): string {
        if (from === '' || to === '') return subject;
        return Str.before(Str.after(subject, from), to);
    },

    /** Str::ascii($value, 'en'): voku/portable-ascii transliteration, unsupported chars removed. */
    ascii(value: string, language = 'en'): string {
        if (language !== 'en') throw new Error(`Str.ascii(): only the 'en' map is ported (got '${language}').`);
        const str = String(value);
        if (str === '' || PRINTABLE_ASCII_ONLY.test(str)) return str;
        let out = strtr(str, ASCII_EN);
        if (PRINTABLE_ASCII_ONLY.test(out)) return out;
        out = strReplace(['\r\n', '\n', '\r', '\t'], ' ', out);
        return out.replace(UNSUPPORTED, '');
    },

    /**
     * Str::transliterate($string, $unknown = '?'): voku's to_transliterate. Only the
     * Latin, Greek, Cyrillic, Armenian, punctuation and fullwidth banks are embedded;
     * a character from another bank becomes $unknown (see port/stubs/compat.md).
     */
    transliterate(value: string, unknown: string | null = '?', strict = false): string {
        void strict;
        let str = String(value);
        if (str === '' || !/[^\x09\x10\x13\x0A\x0D\x20-\x7E]/u.test(str)) return str;
        if (unknown === '?' || str.includes(' ') || /[ -⿿]/u.test(str) || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(str)) {
            const before = str;
            str = strReplace(BIDI, '', str);
            str = strReplace(WHITESPACE, ' ', str);
            str = strReplace(Object.keys(MSWORD), Object.values(MSWORD), str);
            str = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
            str = str.replace(/﻿/g, '');
            if (str !== before && !/[^\x09\x10\x13\x0A\x0D\x20-\x7E]/u.test(str)) return str;
        }
        let out = '';
        for (const ch of str) {
            const cp = ch.codePointAt(0) ?? 0;
            if (cp < 0x80) {
                out += ch;
                continue;
            }
            const bank = TRANSLIT_BANKS[(cp >> 8).toString(16).padStart(3, '0')];
            const hit = bank?.[String(cp & 255)];
            if (hit !== undefined && !UNKNOWN_TRANSLITERATION_MARKERS.includes(hit)) {
                out += hit === '' && unknown === null ? ch : hit;
            } else {
                out += unknown === null ? ch : unknown;
            }
        }
        return out;
    },

    camel(value: string): string {
        return Str.lcfirst(Str.studly(value));
    },

    /** Str::contains (case-sensitive unless ignoreCase). */
    contains(haystack: string | null | undefined, needles: Needles, ignoreCase = false): boolean {
        if (haystack === null || haystack === undefined) return false;
        const h = ignoreCase ? Str.lower(haystack) : haystack;
        return toList(needles).some((n) => {
            const needle = ignoreCase ? Str.lower(n) : n;
            return needle !== '' && h.includes(needle);
        });
    },

    containsAll(haystack: string, needles: Iterable<string>, ignoreCase = false): boolean {
        return [...needles].every((n) => Str.contains(haystack, n, ignoreCase));
    },

    doesntContain(haystack: string, needles: Needles, ignoreCase = false): boolean {
        return !Str.contains(haystack, needles, ignoreCase);
    },

    startsWith(haystack: string | null | undefined, needles: Needles): boolean {
        if (haystack === null || haystack === undefined) return false;
        return toList(needles).some((n) => String(n) !== '' && haystack.startsWith(String(n)));
    },

    endsWith(haystack: string | null | undefined, needles: Needles): boolean {
        if (haystack === null || haystack === undefined) return false;
        return toList(needles).some((n) => String(n) !== '' && haystack.endsWith(String(n)));
    },

    doesntStartWith(haystack: string, needles: Needles): boolean {
        return !Str.startsWith(haystack, needles);
    },

    doesntEndWith(haystack: string, needles: Needles): boolean {
        return !Str.endsWith(haystack, needles);
    },

    /** Str::is: '*' wildcards, whole-string match. */
    is(pattern: Needles, value: string, ignoreCase = false): boolean {
        const v = String(value);
        for (const p of toList(pattern)) {
            const pat = String(p);
            if (pat === '*' || pat === v) return true;
            if (ignoreCase && Str.lower(pat) === Str.lower(v)) return true;
            const re = new RegExp('^' + escapeRe(pat).replace(/\\\*/g, '.*') + '$', ignoreCase ? 'isu' : 'su');
            if (re.test(v)) return true;
        }
        return false;
    },

    finish(value: string, cap: string): string {
        if (cap === '') return value;
        if (!value.endsWith(cap)) return value + cap;
        if (!value.endsWith(cap + cap)) return value;
        return value.replace(new RegExp('(?:' + escapeRe(cap) + ')+$', 'u'), '') + cap;
    },

    start(value: string, prefix: string): string {
        if (prefix === '') return value;
        if (!value.startsWith(prefix)) return prefix + value;
        if (!value.startsWith(prefix + prefix)) return value;
        return prefix + value.replace(new RegExp('^(?:' + escapeRe(prefix) + ')+', 'u'), '');
    },

    /** Str::headline: 'emailNotificationSent' / 'email_notification' -> 'Email Notification Sent'. */
    headline(value: string): string {
        let parts = value.split(new RegExp(`[${WS}]+`, 'u')).filter((p) => p !== '');
        parts = parts.length > 1 ? parts.map(Str.title) : Str.ucsplit(parts.join('_')).map(Str.title);
        const collapsed = strReplace(['-', '_', ' '], '_', parts.join('_'));
        return collapsed
            .split('_')
            .filter((p) => p !== '' && p !== '0')
            .join(' ');
    },

    /** Str::ucsplit: split before each uppercase letter. */
    ucsplit(value: string): string[] {
        return value.split(/(?=\p{Lu})/u).filter((p) => p !== '');
    },

    kebab(value: string): string {
        return Str.snake(value, '-');
    },

    length(value: string): number {
        return chars(value).length;
    },

    /**
     * Str::limit: cut to `limit` display columns (wide characters count 2), rtrim, add `end`.
     * preserveWords cuts back to the last whole word.
     */
    limit(value: string | null | undefined, limit = 100, end = '...', preserveWords = false): string {
        let v = value ?? '';
        if (mbStrwidth(v) <= limit) return v;
        if (!preserveWords) return strimwidth(v, limit).replace(/[ \t\n\r\0\x0B]+$/, '') + end;
        v = v
            .replace(/<[^>]*>/g, '')
            .replace(/[\n\r]+/g, ' ')
            .replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
        const trimmed = strimwidth(v, limit).replace(/[ \t\n\r\0\x0B]+$/, '');
        if (mbSubstr(v, limit, 1) === ' ') return trimmed + end;
        return trimmed.replace(/^(.*)\s.*/, '$1') + end;
    },

    lower(value: string): string {
        return String(value).toLowerCase();
    },

    upper(value: string): string {
        return String(value).toUpperCase();
    },

    ucfirst(value: string): string {
        const cs = chars(value);
        if (!cs.length) return value;
        return titleChar(cs[0]) + cs.slice(1).join('');
    },

    lcfirst(value: string): string {
        const cs = chars(value);
        if (!cs.length) return value;
        return cs[0].toLowerCase() + cs.slice(1).join('');
    },

    /** Str::title (mb_convert_case MB_CASE_TITLE). */
    title(value: string): string {
        return mbTitle(value);
    },

    /** Str::words: the first N words plus `end`. */
    words(value: string, words = 100, end = '...'): string {
        const m = new RegExp(`^[${WS}]*(?:[^${WS}]+[${WS}]*){1,${words}}`, 'u').exec(value);
        if (!m || Str.length(value) === Str.length(m[0])) return value;
        return m[0].replace(/[ \t\n\r\0\x0B]+$/, '') + end;
    },

    /** Str::mask('taylor@example.com', '*', 3) */
    mask(value: string, character: string, index: number, length: number | null = null): string {
        if (character === '') return value;
        const segment = mbSubstr(value, index, length);
        if (segment === '') return value;
        const strlen = Str.length(value);
        let startIndex = index;
        if (index < 0) startIndex = index < -strlen ? 0 : strlen + index;
        const start = mbSubstr(value, 0, startIndex);
        const segmentLen = Str.length(segment);
        const end = mbSubstr(value, startIndex + segmentLen);
        return start + chars(character)[0].repeat(segmentLen) + end;
    },

    padBoth(value: string, length: number, pad = ' '): string {
        return mbStrPad(value, length, pad, 'both');
    },

    padLeft(value: string, length: number, pad = ' '): string {
        return mbStrPad(value, length, pad, 'left');
    },

    padRight(value: string, length: number, pad = ' '): string {
        return mbStrPad(value, length, pad, 'right');
    },

    /** Str::password: at least one character from each enabled pool. */
    password(length = 32, letters = true, numbers = true, symbols = true, spaces = false): string {
        const pools: string[][] = [];
        if (letters) pools.push([...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ']);
        if (numbers) pools.push([...'0123456789']);
        if (symbols) pools.push([...'~!#$%^&*()-_.,<>?/\\{}[]|:;']);
        if (spaces) pools.push([' ']);
        if (!pools.length) throw new Error('At least one character pool must be enabled.');
        const all = pools.flat();
        const out = shuffle(pools)
            .slice(0, Math.max(0, length))
            .map((pool) => pool[randomInt(pool.length)]);
        const rest = Math.max(0, length - out.length);
        for (let i = 0; i < rest; i++) out.push(all[randomInt(all.length)]);
        return shuffle(out).join('');
    },

    /** Str::plural for English (the doctrine/inflector rules the app hits) with count. */
    plural(value: string, count: number | unknown[] = 2): string {
        const n = Array.isArray(count) ? count.length : count;
        if (Math.abs(n) === 1 || uncountable(value)) return value;
        return matchCase(pluralize(value), value);
    },

    singular(value: string): string {
        if (uncountable(value)) return value;
        return matchCase(singularize(value), value);
    },

    pluralStudly(value: string, count: number | unknown[] = 2): string {
        const parts = value.split(/(?=[A-Z])/);
        const last = parts.pop() ?? '';
        return parts.join('') + Str.plural(last, count);
    },

    /** Str::random: [A-Za-z0-9] from random_bytes, like Laravel's base64 strip. */
    random(length = 16): string {
        let out = '';
        while (out.length < length) {
            const size = length - out.length;
            const bytes = crypto.randomBytes(Math.ceil(size / 3) * 3);
            out += bytes.toString('base64').replace(/[/+=]/g, '').slice(0, size);
        }
        return out;
    },

    remove(search: Needles, subject: string, caseSensitive = true): string {
        let s = subject;
        for (const n of toList(search)) {
            if (n === '') continue;
            s = caseSensitive ? s.split(n).join('') : s.replace(new RegExp(escapeRe(n), 'giu'), '');
        }
        return s;
    },

    replace(search: Needles, replace: string | string[], subject: string, caseSensitive = true): string {
        const list = toList(search);
        if (caseSensitive) return strReplace(list, Array.isArray(replace) ? replace : list.map(() => replace), subject);
        let s = subject;
        list.forEach((n, i) => {
            if (n === '') return;
            const r = Array.isArray(replace) ? (replace[i] ?? '') : replace;
            s = s.replace(new RegExp(escapeRe(n), 'giu'), () => r);
        });
        return s;
    },

    replaceFirst(search: string, replace: string, subject: string): string {
        if (search === '') return subject;
        const at = subject.indexOf(search);
        return at === -1 ? subject : subject.slice(0, at) + replace + subject.slice(at + search.length);
    },

    replaceLast(search: string, replace: string, subject: string): string {
        if (search === '') return subject;
        const at = subject.lastIndexOf(search);
        return at === -1 ? subject : subject.slice(0, at) + replace + subject.slice(at + search.length);
    },

    replaceStart(search: string, replace: string, subject: string): string {
        if (search === '') return subject;
        return subject.startsWith(search) ? Str.replaceFirst(search, replace, subject) : subject;
    },

    replaceEnd(search: string, replace: string, subject: string): string {
        if (search === '') return subject;
        return subject.endsWith(search) ? Str.replaceLast(search, replace, subject) : subject;
    },

    chopStart(subject: string, needles: Needles): string {
        for (const n of toList(needles)) if (n !== '' && subject.startsWith(n)) return subject.slice(n.length);
        return subject;
    },

    chopEnd(subject: string, needles: Needles): string {
        for (const n of toList(needles)) if (n !== '' && subject.endsWith(n)) return subject.slice(0, -n.length);
        return subject;
    },

    reverse(value: string): string {
        return chars(value).reverse().join('');
    },

    /**
     * Str::slug: ascii('en'), the other separator folded in, '@' -> 'at', lowercase,
     * anything but letters/digits/whitespace/separator dropped, runs collapsed.
     */
    slug(title: string, separator = '-', language: string | null = 'en', dictionary: Record<string, string> = { '@': 'at' }): string {
        let t = language ? Str.ascii(title, language) : String(title);
        const flip = separator === '-' ? '_' : '-';
        t = t.replace(new RegExp('[' + escapeRe(flip) + ']+', 'gu'), separator);
        const dict: Record<string, string> = {};
        for (const [k, v] of Object.entries(dictionary)) dict[k] = separator + v + separator;
        t = strReplace(Object.keys(dict), Object.values(dict), t);
        t = Str.lower(t).replace(new RegExp('[^' + escapeRe(separator) + '\\p{L}\\p{N}' + WS + ']+', 'gu'), '');
        t = t.replace(new RegExp('[' + escapeRe(separator) + WS + ']+', 'gu'), separator);
        return separator === '' ? t : trimChars(t, separator);
    },

    /** Str::snake: 'fooBar' -> 'foo_bar'. */
    snake(value: string, delimiter = '_'): string {
        if (/^[a-z]+$/.test(value)) return value;
        const v = ucwords(value).replace(new RegExp(`[${WS}]+`, 'gu'), '');
        return Str.lower(v.replace(/(.)(?=[A-Z])/gu, '$1' + delimiter));
    },

    /** Str::squish: trim and collapse internal whitespace. */
    squish(value: string): string {
        return Str.trim(value).replace(new RegExp(`([${WS}]|\\u3164|\\u1160)+`, 'gu'), ' ');
    },

    /** Str::trim: Unicode whitespace plus BOM, zero-width space and LRM. */
    trim(value: string, charlist: string | null = null): string {
        if (charlist !== null) return trimChars(value, charlist);
        return value.replace(new RegExp(`^[${WS}\\uFEFF\\u200B\\u200E]+|[${WS}\\uFEFF\\u200B\\u200E]+$`, 'gu'), '');
    },

    ltrim(value: string, charlist: string | null = null): string {
        if (charlist !== null) return value.replace(new RegExp('^[' + escapeRe(charlist) + ']+', 'u'), '');
        return value.replace(new RegExp(`^[${WS}\\uFEFF\\u200B\\u200E]+`, 'u'), '');
    },

    rtrim(value: string, charlist: string | null = null): string {
        if (charlist !== null) return value.replace(new RegExp('[' + escapeRe(charlist) + ']+$', 'u'), '');
        return value.replace(new RegExp(`[${WS}\\uFEFF\\u200B\\u200E]+$`, 'u'), '');
    },

    /** Str::studly: 'foo_bar-baz qux' -> 'FooBarBazQux'. */
    studly(value: string): string {
        return strReplace(['-', '_'], ' ', value)
            .split(new RegExp(`[${WS}]+`, 'u'))
            .filter((w) => w !== '')
            .map((w) => Str.ucfirst(w))
            .join('');
    },

    pascal(value: string): string {
        return Str.studly(value);
    },

    substr(value: string, start: number, length: number | null = null): string {
        return mbSubstr(value, start, length);
    },

    substrCount(haystack: string, needle: string): number {
        if (needle === '') throw new Error('Empty substring');
        return haystack.split(needle).length - 1;
    },

    /** str_word_count($string): runs of ASCII letters, ' and - (not leading ', -; no trailing -). */
    wordCount(value: string, characters: string | null = null): number {
        const extra = characters ?? '';
        const isWord = (c: string) => /[A-Za-z]/.test(c) || extra.includes(c) || c === "'" || c === '-';
        let s = value;
        if ((s.startsWith("'") && !extra.includes("'")) || (s.startsWith('-') && !extra.includes('-'))) s = s.slice(1);
        if (s.endsWith('-') && !extra.includes('-')) s = s.slice(0, -1);
        let count = 0;
        let i = 0;
        while (i < s.length) {
            const start = i;
            while (i < s.length && isWord(s[i])) i++;
            if (i > start) count++;
            else i++;
        }
        return count;
    },

    wrap(value: string, before: string, after: string | null = null): string {
        return before + value + (after ?? before);
    },

    unwrap(value: string, before: string, after: string | null = null): string {
        let v = value;
        if (Str.startsWith(v, before)) v = Str.substr(v, Str.length(before));
        const a = after ?? before;
        if (Str.endsWith(v, a)) v = Str.substr(v, 0, -Str.length(a));
        return v;
    },

    /** Str::uuid(): random v4. */
    uuid(): string {
        return crypto.randomUUID();
    },

    /**
     * Str::orderedUuid(): ramsey's timestamp-first COMB, a v4 whose first 48 bits are
     * the time in 10 microsecond units, so they sort by creation.
     */
    orderedUuid(at: Date | number = Date.now()): string {
        const ms = typeof at === 'number' ? at : at.getTime();
        const time = (BigInt(Math.floor(ms)) * 100n).toString(16).padStart(12, '0').slice(-12);
        const h = crypto.randomBytes(10);
        h[0] = (h[0] & 0x0f) | 0x40;
        h[2] = (h[2] & 0x3f) | 0x80;
        const r = h.toString('hex');
        return `${time.slice(0, 8)}-${time.slice(8, 12)}-${r.slice(0, 4)}-${r.slice(4, 8)}-${r.slice(8, 20)}`;
    },

    /** Str::uuid7(): time-ordered UUID v7, monotonic within one millisecond (ramsey). */
    uuid7(at?: Date | number): string {
        const ms = at === undefined ? Date.now() : typeof at === 'number' ? at : at.getTime();
        let rand: Buffer;
        let stamp = ms;
        if (at === undefined && lastUuid7 && ms <= lastUuid7.ms) {
            stamp = lastUuid7.ms;
            rand = Buffer.from(lastUuid7.rand);
            for (let i = rand.length - 1; i >= 0; i--) {
                rand[i] = (rand[i] + 1) & 0xff;
                if (rand[i] !== 0) break;
            }
        } else {
            rand = crypto.randomBytes(10);
        }
        if (at === undefined) lastUuid7 = { ms: stamp, rand: Buffer.from(rand) };
        const bytes = Buffer.alloc(16);
        bytes.writeUIntBE(stamp, 0, 6);
        rand.copy(bytes, 6);
        bytes[6] = (bytes[6] & 0x0f) | 0x70;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const h = bytes.toString('hex');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    },

    /** Str::ulid(): 26 Crockford base32 chars, monotonic within one millisecond (symfony/uid). */
    ulid(at?: Date | number): string {
        const ms = at === undefined ? Date.now() : typeof at === 'number' ? at : at.getTime();
        let stamp = ms;
        let rand: number[];
        if (at === undefined && lastUlid && ms <= lastUlid.ms) {
            stamp = lastUlid.ms;
            rand = [...lastUlid.rand];
            for (let i = rand.length - 1; i >= 0; i--) {
                rand[i] = (rand[i] + 1) % 32;
                if (rand[i] !== 0) break;
            }
        } else {
            const bytes = crypto.randomBytes(16);
            rand = [...bytes].map((b) => b % 32);
        }
        if (at === undefined) lastUlid = { ms: stamp, rand: [...rand] };
        let time = '';
        let t = stamp;
        for (let i = 0; i < 10; i++) {
            time = CROCKFORD[t % 32] + time;
            t = Math.floor(t / 32);
        }
        return time + rand.map((r) => CROCKFORD[r]).join('');
    },

    /** Str::isUuid($value, $version = null). */
    isUuid(value: unknown, version: number | 'nil' | 'max' | null = null): boolean {
        if (typeof value !== 'string') return false;
        if (!/^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/.test(value)) return false;
        if (version === null) return true;
        const hex = value.replace(/-/g, '').toLowerCase();
        if (version === 0 || version === 'nil') return /^0{32}$/.test(hex);
        if (version === 'max') return /^f{32}$/.test(hex);
        const variant = parseInt(hex[16], 16);
        if ((variant & 0xc) !== 0x8) return false;
        return parseInt(hex[12], 16) === version;
    },

    /** Str::isUlid (symfony Ulid::isValid). */
    isUlid(value: unknown): boolean {
        if (typeof value !== 'string' || value.length !== 26) return false;
        if (!/^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/.test(value)) return false;
        return value[0] <= '7';
    },

    isAscii(value: string): boolean {
        return /^[\x00-\x7F]*$/.test(value);
    },

    isJson(value: unknown): boolean {
        if (typeof value !== 'string') return false;
        try {
            JSON.parse(value);
            return true;
        } catch {
            return false;
        }
    },

    isUrl(value: unknown, protocols: string[] = []): boolean {
        if (typeof value !== 'string') return false;
        const scheme = protocols.length ? protocols.map(escapeRe).join('|') : '[a-z][a-z0-9+.-]*';
        return new RegExp(`^(?:${scheme})://[^\\s/?#]+(?:[/?#][^\\s]*)?$`, 'i').test(value);
    },

    /** Str::of() / str(): a fluent Stringable. */
    of(value: unknown): Stringable {
        return new Stringable(value === null || value === undefined ? '' : String(value));
    },
};

function trimChars(value: string, charlist: string): string {
    const cls = '[' + escapeRe(charlist) + ']+';
    return value.replace(new RegExp('^' + cls + '|' + cls + '$', 'gu'), '');
}

// ----------------------------------------------------------------------------
// English inflection (doctrine/inflector rules for the common cases)
// ----------------------------------------------------------------------------

const UNCOUNTABLE = new Set([
    'audio', 'bison', 'cattle', 'chassis', 'compensation', 'coreopsis', 'data', 'deer', 'education', 'emoji', 'equipment',
    'evidence', 'feedback', 'firmware', 'fish', 'furniture', 'gold', 'hardware', 'information', 'jedi', 'kin', 'knowledge',
    'love', 'metadata', 'money', 'moose', 'news', 'nutrition', 'offspring', 'plankton', 'pokemon', 'police', 'rain',
    'recommended', 'related', 'rice', 'series', 'sheep', 'software', 'species', 'swine', 'traffic', 'wheat',
]);

const IRREGULAR: Record<string, string> = {
    atlas: 'atlases', axe: 'axes', beef: 'beefs', brother: 'brothers', cafe: 'cafes', chateau: 'chateaux', child: 'children',
    cookie: 'cookies', corpus: 'corpuses', cow: 'cows', criterion: 'criteria', curriculum: 'curricula', demo: 'demos',
    domino: 'dominoes', echo: 'echoes', foot: 'feet', fungus: 'fungi', ganglion: 'ganglions', genie: 'genies', genus: 'genera',
    goose: 'geese', graffito: 'graffiti', hippopotamus: 'hippopotami', hoof: 'hoofs', human: 'humans', iris: 'irises',
    larva: 'larvae', leaf: 'leaves', lens: 'lenses', loaf: 'loaves', man: 'men', medium: 'media', memorandum: 'memoranda',
    money: 'monies', mongoose: 'mongooses', motto: 'mottoes', move: 'moves', mythos: 'mythoi', niche: 'niches', nucleus: 'nuclei',
    numen: 'numina', occiput: 'occiputs', octopus: 'octopuses', opus: 'opuses', ox: 'oxen', passerby: 'passersby',
    penis: 'penises', person: 'people', plateau: 'plateaux', runner_up: 'runners_up', safe: 'safes', sex: 'sexes',
    sieve: 'sieves', soliloquy: 'soliloquies', son_in_law: 'sons_in_law', syllabus: 'syllabi', testis: 'testes',
    thief: 'thieves', tooth: 'teeth', tornado: 'tornadoes', trilby: 'trilbys', turf: 'turfs', valve: 'valves', wave: 'waves',
    woman: 'women', zombie: 'zombies',
};
const IRREGULAR_SINGULAR: Record<string, string> = Object.fromEntries(Object.entries(IRREGULAR).map(([s, p]) => [p, s]));

const PLURAL_RULES: [RegExp, string][] = [
    [/(s)tatus$/i, '$1tatuses'],
    [/(quiz)$/i, '$1zes'],
    [/^(ox)$/i, '$1en'],
    [/([m|l])ouse$/i, '$1ice'],
    [/(matr|vert|ind)(ix|ex)$/i, '$1ices'],
    [/(x|ch|ss|sh)$/i, '$1es'],
    [/([^aeiouy]|qu)y$/i, '$1ies'],
    [/(hive|gulf)$/i, '$1s'],
    [/(?:([^f])fe|([lr])f)$/i, '$1$2ves'],
    [/sis$/i, 'ses'],
    [/([ti])um$/i, '$1a'],
    [/(tax)on$/i, '$1a'],
    [/(c)riterion$/i, '$1riteria'],
    [/(p)erson$/i, '$1eople'],
    [/(m)an$/i, '$1en'],
    [/(c)hild$/i, '$1hildren'],
    [/(f)oot$/i, '$1eet'],
    [/(buffal|her|potat|tomat|volcan)o$/i, '$1oes'],
    [/(alumn|bacill|cact|foc|fung|nucle|radi|stimul|syllab|termin|vir)us$/i, '$1i'],
    [/us$/i, 'uses'],
    [/(alias)$/i, '$1es'],
    [/(analys|ax|cris|test|thes)is$/i, '$1es'],
    [/s$/, 's'],
    [/^$/, ''],
    [/$/, 's'],
];

const SINGULAR_RULES: [RegExp, string][] = [
    [/(s)tatuses$/i, '$1tatus'],
    [/^(.*)(menu)s$/i, '$1$2'],
    [/(quiz)zes$/i, '$1'],
    [/(matr)ices$/i, '$1ix'],
    [/(vert|ind)ices$/i, '$1ex'],
    [/^(ox)en/i, '$1'],
    [/(alias)(es)*$/i, '$1'],
    [/(buffal|her|potat|tomat|volcan)oes$/i, '$1o'],
    [/(alumn|bacill|cact|foc|fung|nucle|radi|stimul|syllab|termin|viri?)i$/i, '$1us'],
    [/([ftw]ax)es/i, '$1'],
    [/(analys|ax|cris|test|thes)es$/i, '$1is'],
    [/(shoe|slave)s$/i, '$1'],
    [/(o)es$/i, '$1'],
    [/ouses$/i, 'ouse'],
    [/([^a])uses$/i, '$1us'],
    [/([m|l])ice$/i, '$1ouse'],
    [/(x|ch|ss|sh)es$/i, '$1'],
    [/(m)ovies$/i, '$1ovie'],
    [/(s)eries$/i, '$1eries'],
    [/([^aeiouy]|qu)ies$/i, '$1y'],
    [/([lr])ves$/i, '$1f'],
    [/(tive)s$/i, '$1'],
    [/(hive)s$/i, '$1'],
    [/(drive)s$/i, '$1'],
    [/(dive)s$/i, '$1'],
    [/(olive)s$/i, '$1'],
    [/([^fo])ves$/i, '$1fe'],
    [/(^analy)ses$/i, '$1sis'],
    [/(analy|diagno|^ba|(p)arenthe|(p)rogno|(s)ynop|(t)he)ses$/i, '$1$2sis'],
    [/(tax)a$/i, '$1on'],
    [/(c)riteria$/i, '$1riterion'],
    [/([ti])a(?<!regatta)$/i, '$1um'],
    [/(p)eople$/i, '$1erson'],
    [/(m)en$/i, '$1an'],
    [/(c)hildren$/i, '$1hild'],
    [/(f)eet$/i, '$1oot'],
    [/(n)ews$/i, '$1ews'],
    [/eaus$/i, 'eau'],
    [/^(.*us)$/i, '$1'],
    [/s$/i, ''],
];

function uncountable(value: string): boolean {
    const last = value.split(/[\s_-]/).pop() ?? value;
    return UNCOUNTABLE.has(last.toLowerCase());
}

function inflect(word: string, irregular: Record<string, string>, rules: [RegExp, string][]): string {
    const m = /^(.*?)([A-Za-z]+)$/s.exec(word);
    const head = m ? m[1] : '';
    const tail = m ? m[2] : word;
    const lower = tail.toLowerCase();
    if (irregular[lower]) return head + tail[0] + irregular[lower].slice(1);
    for (const [re, rep] of rules) {
        if (re.test(word)) return word.replace(re, rep);
    }
    return word;
}

function pluralize(word: string): string {
    return inflect(word, IRREGULAR, PLURAL_RULES);
}

function singularize(word: string): string {
    return inflect(word, IRREGULAR_SINGULAR, SINGULAR_RULES);
}

/** Pluralizer::matchCase: keep the original's all-upper / ucfirst / lower shape. */
function matchCase(value: string, comparison: string): string {
    if (comparison === comparison.toUpperCase() && comparison !== comparison.toLowerCase()) return value.toUpperCase();
    if (comparison === Str.ucfirst(comparison) && comparison[0] !== comparison[0]?.toLowerCase()) return Str.ucfirst(value);
    if (comparison === comparison.toLowerCase()) return value.toLowerCase();
    return value;
}

// ----------------------------------------------------------------------------
// Stringable
// ----------------------------------------------------------------------------

/** Illuminate\Support\Stringable: the fluent string str() returns. Immutable. */
export class Stringable {
    constructor(private readonly value: string) {}

    toString(): string {
        return this.value;
    }
    valueOf(): string {
        return this.value;
    }
    toJSON(): string {
        return this.value;
    }

    after(search: string) { return new Stringable(Str.after(this.value, search)); }
    afterLast(search: string) { return new Stringable(Str.afterLast(this.value, search)); }
    before(search: string) { return new Stringable(Str.before(this.value, search)); }
    beforeLast(search: string) { return new Stringable(Str.beforeLast(this.value, search)); }
    between(from: string, to: string) { return new Stringable(Str.between(this.value, from, to)); }
    append(...values: string[]) { return new Stringable(this.value + values.join('')); }
    prepend(...values: string[]) { return new Stringable(values.join('') + this.value); }
    ascii(language = 'en') { return new Stringable(Str.ascii(this.value, language)); }
    camel() { return new Stringable(Str.camel(this.value)); }
    finish(cap: string) { return new Stringable(Str.finish(this.value, cap)); }
    start(prefix: string) { return new Stringable(Str.start(this.value, prefix)); }
    headline() { return new Stringable(Str.headline(this.value)); }
    kebab() { return new Stringable(Str.kebab(this.value)); }
    limit(limit = 100, end = '...', preserveWords = false) { return new Stringable(Str.limit(this.value, limit, end, preserveWords)); }
    lower() { return new Stringable(Str.lower(this.value)); }
    upper() { return new Stringable(Str.upper(this.value)); }
    ucfirst() { return new Stringable(Str.ucfirst(this.value)); }
    lcfirst() { return new Stringable(Str.lcfirst(this.value)); }
    title() { return new Stringable(Str.title(this.value)); }
    mask(character: string, index: number, length: number | null = null) { return new Stringable(Str.mask(this.value, character, index, length)); }
    plural(count: number | unknown[] = 2) { return new Stringable(Str.plural(this.value, count)); }
    singular() { return new Stringable(Str.singular(this.value)); }
    replace(search: Needles, replace: string | string[]) { return new Stringable(Str.replace(search, replace, this.value)); }
    replaceFirst(search: string, replace: string) { return new Stringable(Str.replaceFirst(search, replace, this.value)); }
    replaceLast(search: string, replace: string) { return new Stringable(Str.replaceLast(search, replace, this.value)); }
    slug(separator = '-', language: string | null = 'en') { return new Stringable(Str.slug(this.value, separator, language)); }
    snake(delimiter = '_') { return new Stringable(Str.snake(this.value, delimiter)); }
    squish() { return new Stringable(Str.squish(this.value)); }
    studly() { return new Stringable(Str.studly(this.value)); }
    substr(start: number, length: number | null = null) { return new Stringable(Str.substr(this.value, start, length)); }
    trim(charlist: string | null = null) { return new Stringable(Str.trim(this.value, charlist)); }
    ltrim(charlist: string | null = null) { return new Stringable(Str.ltrim(this.value, charlist)); }
    rtrim(charlist: string | null = null) { return new Stringable(Str.rtrim(this.value, charlist)); }
    words(words = 100, end = '...') { return new Stringable(Str.words(this.value, words, end)); }
    wrap(before: string, after: string | null = null) { return new Stringable(Str.wrap(this.value, before, after)); }
    explode(delimiter: string, limit = Number.MAX_SAFE_INTEGER): string[] {
        const parts = this.value.split(delimiter);
        return limit >= parts.length ? parts : [...parts.slice(0, limit - 1), parts.slice(limit - 1).join(delimiter)];
    }
    contains(needles: Needles, ignoreCase = false) { return Str.contains(this.value, needles, ignoreCase); }
    startsWith(needles: Needles) { return Str.startsWith(this.value, needles); }
    endsWith(needles: Needles) { return Str.endsWith(this.value, needles); }
    is(pattern: Needles, ignoreCase = false) { return Str.is(pattern, this.value, ignoreCase); }
    isEmpty() { return this.value === ''; }
    isNotEmpty() { return this.value !== ''; }
    length() { return Str.length(this.value); }
    exactly(value: string | Stringable) { return this.value === String(value); }
    when(condition: unknown, fn: (s: Stringable) => Stringable, otherwise?: (s: Stringable) => Stringable): Stringable {
        if (condition) return fn(this);
        return otherwise ? otherwise(this) : this;
    }
    pipe(fn: (value: string) => string | Stringable) { return new Stringable(String(fn(this.value))); }
}

/** The str() helper. */
export function str(value: unknown = ''): Stringable {
    return Str.of(value);
}
