/**
 * The parts of PHP's date handling the validator uses, in UTC (config('app.timezone')):
 *
 *   strtotime(value)                 // seconds, or null when PHP returns false
 *   dateParse(value)                 // date_parse(): which y/m/d the string spells out
 *   parseDateTime(value)             // Date::parse() / new DateTime($value), seconds or null
 *   createFromFormat('!Y-m-d', v)    // DateTime::createFromFormat
 *   formatDate(seconds, 'Y-m-d')     // DateTime::format
 *
 * The parser covers the formats timelib accepts that a form or API sends:
 * ISO 8601 dates and datetimes (with fractions and offsets), Y/m/d, m/d/Y,
 * d-m-Y, d.m.Y, YYYYMMDD, textual months ("1 March 2024", "March 1, 2024"),
 * times (24h and am/pm), "@timestamp", ISO week dates, timezone abbreviations
 * and identifiers, and the relative words and phrases (now, today, midnight,
 * noon, tomorrow, yesterday, "+1 day", "2 weeks ago", "next monday",
 * "last month", weekday names, "first/last day of", "first monday of").
 * Anything else is treated as unparseable (timelib accepts more; see
 * port/stubs/validation.md).
 */
import { clockState, nowMs } from '@/server/laravel/clockState';
import timezones from './timezones.json';

const ABBREVIATIONS = (timezones as unknown as { ABBREVIATIONS: Record<string, number> }).ABBREVIATIONS;
const IDENTIFIERS = new Set((timezones as unknown as { ALL_WITH_BC: string[] }).ALL_WITH_BC);

const MONTHS: Record<string, number> = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
    dec: 12, december: 12, i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12,
};
const MONTH_RE = 'january|february|march|april|may|june|july|august|september|october|november|december|sept|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec';
const DAYS: Record<string, number> = {
    sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednes: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const DAY_RE = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|wednes|thurs|tues|thur|sun|mon|tue|wed|thu|fri|sat';
const UNIT_RE = 'msecs?|millisecond|milliseconds|µsecs?|usecs?|microseconds?|seconds?|secs?|minutes?|mins?|hours?|days?|weeks?|fortnights?|forthnights?|months?|years?|weekdays?';
const RELTEXT: Record<string, number> = {
    next: 1, last: -1, previous: -1, this: 0, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
    eighth: 8, eight: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
};

interface Parsed {
    y: number | null;
    m: number | null;
    d: number | null;
    h: number | null;
    i: number | null;
    s: number | null;
    frac: number;
    tz: number | null; // offset seconds
    tzId: string | null; // a timezone identifier (offset depends on the instant)
    timestamp: number | null;
    rel: { y: number; m: number; d: number; h: number; i: number; s: number; weekdays: number };
    weekday: { day: number; behavior: number } | null;
    resetTime: boolean;
    firstLast: 'first' | 'last' | null;
    /** "first monday of", "last friday of": [n (-1 = last), weekday]. */
    nthWeekdayOf: [number, number] | null;
}

function emptyParsed(): Parsed {
    return {
        y: null, m: null, d: null, h: null, i: null, s: null, frac: 0, tz: null, tzId: null, timestamp: null,
        rel: { y: 0, m: 0, d: 0, h: 0, i: 0, s: 0, weekdays: 0 }, weekday: null, resetTime: false, firstLast: null, nthWeekdayOf: null,
    };
}

function year(raw: string): number {
    const n = Number(raw);
    if (raw.length <= 2) return n < 70 ? 2000 + n : 1900 + n;
    return n;
}

const validMonth = (m: number) => m >= 1 && m <= 12;
const validDay = (d: number) => d >= 0 && d <= 31;
const validHour24 = (h: number) => h >= 0 && h <= 24;

function addUnit(p: Parsed, amount: number, unitRaw: string): boolean {
    const unit = unitRaw.toLowerCase();
    if (/^(msec|millisecond|µsec|usec|microsecond)/.test(unit)) return true;
    if (/^sec/.test(unit)) p.rel.s += amount;
    else if (/^min/.test(unit)) p.rel.i += amount;
    else if (/^hour/.test(unit)) p.rel.h += amount;
    else if (/^weekday/.test(unit)) p.rel.weekdays += amount;
    else if (/^day/.test(unit)) p.rel.d += amount;
    else if (/^week/.test(unit)) p.rel.d += 7 * amount;
    else if (/^fort/.test(unit)) p.rel.d += 14 * amount;
    else if (/^month/.test(unit)) p.rel.m += amount;
    else if (/^year/.test(unit)) p.rel.y += amount;
    else return false;
    return true;
}

type Rule = [RegExp, (m: RegExpExecArray, p: Parsed) => boolean];

const TZ = '(?:\\s*(z|utc|gmt|[+-]\\d{1,2}(?::?\\d{2})?))?';

function setTz(p: Parsed, raw: string | undefined): boolean {
    if (!raw) return true;
    const t = raw.toLowerCase();
    if (t === 'z' || t === 'utc' || t === 'gmt') {
        p.tz = 0;
        return true;
    }
    const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(t)!;
    const sign = m[1] === '-' ? -1 : 1;
    p.tz = sign * (Number(m[2]) * 3600 + Number(m[3] ?? 0) * 60);
    return true;
}

function setTime(p: Parsed, h: number, i: number, s: number, meridian?: string): boolean {
    if (p.h !== null) return false; // "Double time specification"
    if (meridian) {
        if (h < 1 || h > 12) return false;
        const pm = meridian.startsWith('p');
        h = h % 12 + (pm ? 12 : 0);
    }
    if (!validHour24(h) || i > 59 || s > 60) return false;
    p.h = h;
    p.i = i;
    p.s = s;
    return true;
}

function setDate(p: Parsed, y: number | null, m: number, d: number): boolean {
    if (p.m !== null) return false; // "Double date specification"
    if (!validMonth(m) || !validDay(d)) return false;
    p.y = y;
    p.m = m;
    p.d = d;
    return true;
}

const RULES: Rule[] = [
    [/^@(-?\d+)(?:\.\d+)?/, (m, p) => {
        p.timestamp = Number(m[1]);
        p.y = 1970;
        p.m = 1;
        p.d = 1;
        return true;
    }],
    // ISO 8601 datetime: 2024-01-02T03:04:05.678+01:00
    [new RegExp(`^(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:t|\\s+)(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,](\\d+))?)?${TZ}`), (m, p) =>
        setDate(p, Number(m[1]), Number(m[2]), Number(m[3])) && setTime(p, Number(m[4]), Number(m[5]), Number(m[6] ?? 0)) && setTz(p, m[8])],
    // ISO week date: 2024-W03, 2024W03, 2024-W03-2
    [/^(\d{4})-?w(\d{2})(?:-?([0-7]))?(?!\d)/, (m, p) => {
        const week = Number(m[2]);
        if (week < 1 || week > 53) return false;
        const yr = Number(m[1]);
        const dow = m[3] !== undefined ? Number(m[3]) : 1;
        const jan4 = new Date(utcMs(yr, 0, 4));
        const mondayWeek1 = 4 - ((jan4.getUTCDay() + 6) % 7);
        if (!setDate(p, yr, 1, 1)) return false;
        p.rel.d += mondayWeek1 - 1 + (week - 1) * 7 + (dow === 0 ? 6 : dow - 1);
        return true;
    }],
    [/^(\d{4})-(\d{1,2})-(\d{1,2})/, (m, p) => setDate(p, Number(m[1]), Number(m[2]), Number(m[3]))],
    [/^(\d{2})-(\d{1,2})-(\d{1,2})(?!\d)/, (m, p) => setDate(p, year(m[1]), Number(m[2]), Number(m[3]))],
    [/^(\d{4})\/(\d{1,2})\/(\d{1,2})/, (m, p) => setDate(p, Number(m[1]), Number(m[2]), Number(m[3]))],
    [/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/, (m, p) => setDate(p, year(m[3]), Number(m[1]), Number(m[2]))],
    [/^(\d{1,2})\/(\d{1,2})(?![\d/])/, (m, p) => setDate(p, null, Number(m[1]), Number(m[2]))],
    [/^(\d{1,2})-(\d{1,2})-(\d{4})/, (m, p) => setDate(p, Number(m[3]), Number(m[2]), Number(m[1]))],
    [/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\d:])/, (m, p) => setDate(p, year(m[3]), Number(m[2]), Number(m[1]))],
    [/^(\d{4})(\d{2})(\d{2})(?!\d)/, (m, p) => setDate(p, Number(m[1]), Number(m[2]), Number(m[3]))],
    // 1 March 2024, 1st-Mar-2024, 1 March
    [new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[ \\t.\\-]*(${MONTH_RE})\\.?(?:[ \\t.\\-,]*(\\d{4}))?(?![a-z])`), (m, p) =>
        setDate(p, m[3] ? Number(m[3]) : null, MONTHS[m[2]], Number(m[1]))],
    // March 1, 2024 / March 1st / March 2024
    [new RegExp(`^(${MONTH_RE})\\.?[ \\t.\\-]*(\\d{4})(?!\\d)`), (m, p) => setDate(p, Number(m[2]), MONTHS[m[1]], 1)],
    [new RegExp(`^(${MONTH_RE})\\.?[ \\t.\\-]*(\\d{1,2})(?:st|nd|rd|th)?(?:[ \\t,.\\-]+(\\d{4}))?(?![\\d:])`), (m, p) =>
        setDate(p, m[3] ? Number(m[3]) : null, MONTHS[m[1]], Number(m[2]))],
    [new RegExp(`^(${MONTH_RE})(?![a-z])\\.?`), (m, p) => setDate(p, null, MONTHS[m[1]], 1) && ((p.d = null), true)],
    // Times
    [/^t?(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,:](\d+))?)?\s*(a\.?m\.?|p\.?m\.?)?/, (m, p) =>
        setTime(p, Number(m[1]), Number(m[2]), Number(m[3] ?? 0), m[5]?.replace(/\./g, ''))],
    [/^(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)/, (m, p) => setTime(p, Number(m[1]), 0, 0, m[2].replace(/\./g, ''))],
    [/^t?(\d{2})(\d{2})(?!\d)/, (m, p) => setTime(p, Number(m[1]), Number(m[2]), 0)],
    [/^(z|utc|gmt)(?![a-z])/, (m, p) => setTz(p, m[1])],
    [/^([+-]\d{1,2}:?\d{2})(?!\d)/, (m, p) => setTz(p, m[1])],
    // Relative words
    [/^(now)(?![a-z])/, () => true],
    [/^(today|midnight)(?![a-z])/, (_m, p) => ((p.resetTime = true), true)],
    [/^(noon)(?![a-z])/, (_m, p) => {
        p.resetTime = true;
        p.rel.h += 12;
        return true;
    }],
    [/^(tomorrow)(?![a-z])/, (_m, p) => {
        p.resetTime = true;
        p.rel.d += 1;
        return true;
    }],
    [/^(yesterday)(?![a-z])/, (_m, p) => {
        p.resetTime = true;
        p.rel.d -= 1;
        return true;
    }],
    [new RegExp(`^(first|second|third|fourth|fifth|last|next|previous|this)\\s+(${DAY_RE})\\s+of(?![a-z])`), (m, p) => {
        const n = m[1] === 'last' ? -1 : m[1] === 'previous' ? -1 : m[1] === 'this' ? 1 : (RELTEXT[m[1]] ?? 1);
        p.nthWeekdayOf = [n, DAYS[m[2]]];
        p.resetTime = true;
        return true;
    }],
    [/^(first|last) day of(?![a-z])/, (m, p) => {
        p.firstLast = m[1] as 'first' | 'last';
        return true;
    }],
    [new RegExp(`^([+-]?\\d+)\\s*(${UNIT_RE})(?![a-z])`), (m, p) => addUnit(p, Number(m[1]), m[2])],
    [new RegExp(`^(next|last|previous|this|first|second|third|fourth|fifth|sixth|seventh|eighth|eight|ninth|tenth|eleventh|twelfth)\\s+(${UNIT_RE})(?![a-z])`), (m, p) => {
        const amount = RELTEXT[m[1]];
        if (m[1] === 'this') return true;
        return addUnit(p, amount, m[2]);
    }],
    [new RegExp(`^(next|last|previous|this)\\s+(${DAY_RE})(?![a-z])`), (m, p) => {
        p.resetTime = true;
        p.weekday = { day: DAYS[m[2]], behavior: m[1] === 'this' ? 0 : RELTEXT[m[1]] };
        return true;
    }],
    [new RegExp(`^(${DAY_RE})(?![a-z])\\.?`), (m, p) => {
        p.resetTime = true;
        p.weekday = { day: DAYS[m[1]], behavior: 0 };
        return true;
    }],
    [/^(ago)(?![a-z])/, (_m, p) => {
        for (const k of Object.keys(p.rel) as (keyof Parsed['rel'])[]) p.rel[k] = -p.rel[k];
        return true;
    }],
    // Timezone abbreviations timelib knows (est, cet, military a..z).
    [/^([a-z]{1,6})(?![a-z])/, (m, p) => {
        const offset = ABBREVIATIONS[m[1]];
        if (offset === undefined || p.tz !== null || p.tzId !== null) return false;
        p.tz = offset;
        return true;
    }],
];

const TZ_ID = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+|^UTC(?![A-Za-z])/;

/** Parses like timelib; null on any token it does not understand. */
function parse(input: string): Parsed | null {
    const p = emptyParsed();
    let original = input.replace(/^[\s,]+|[\s,]+$/g, '');
    if (original === '') return p;
    while (original.length > 0) {
        let matched = false;
        const id = TZ_ID.exec(original);
        if (id && IDENTIFIERS.has(id[0]) && p.tz === null && p.tzId === null) {
            p.tzId = id[0];
            original = original.slice(id[0].length).replace(/^[\s,]+/, '');
            continue;
        }
        const s = original.toLowerCase();
        for (const [re, apply] of RULES) {
            const m = re.exec(s);
            if (m && m[0].length > 0) {
                if (!apply(m, p)) return null;
                original = original.slice(m[0].length).replace(/^[\s,]+/, '');
                matched = true;
                break;
            }
        }
        if (!matched) return null;
    }
    return p;
}

/** Date.UTC without its mapping of years 0 to 99 onto 1900 to 1999. */
function utcMs(y: number, monthIndex: number, d = 1, h = 0, i = 0, s = 0): number {
    const dt = new Date(0);
    dt.setUTCFullYear(y, monthIndex, d);
    dt.setUTCHours(h, i, s, 0);
    return dt.getTime();
}

function daysInMonth(y: number, m: number): number {
    return new Date(utcMs(y, m, 0)).getUTCDate();
}

function resolve(p: Parsed, baseMs: number): number {
    if (p.timestamp !== null) {
        return p.timestamp + p.rel.s + p.rel.i * 60 + p.rel.h * 3600 + p.rel.d * 86400;
    }
    const base = new Date(baseMs);
    let y = base.getUTCFullYear();
    let mo = base.getUTCMonth() + 1;
    let d = base.getUTCDate();
    let h = base.getUTCHours();
    let i = base.getUTCMinutes();
    let s = base.getUTCSeconds();
    if (p.m !== null) {
        if (p.y !== null) y = p.y;
        mo = p.m;
        if (p.d !== null) d = p.d;
        if (p.h === null) {
            h = 0;
            i = 0;
            s = 0;
        }
    }
    if (p.h !== null) {
        h = p.h;
        i = p.i ?? 0;
        s = p.s ?? 0;
    }
    if (p.resetTime && p.h === null) {
        h = 0;
        i = 0;
        s = 0;
    }
    y += p.rel.y;
    mo += p.rel.m;
    // "first/last day of" keeps the time (timelib); only "first monday of" resets it.
    if (p.firstLast) {
        const norm = new Date(utcMs(y, mo - 1, 1));
        y = norm.getUTCFullYear();
        mo = norm.getUTCMonth() + 1;
        d = p.firstLast === 'first' ? 1 : daysInMonth(y, mo);
    }
    if (p.nthWeekdayOf) {
        const norm = new Date(utcMs(y, mo - 1, 1));
        y = norm.getUTCFullYear();
        mo = norm.getUTCMonth() + 1;
        const [n, wd] = p.nthWeekdayOf;
        if (n > 0) {
            const firstDow = new Date(utcMs(y, mo - 1, 1)).getUTCDay();
            d = 1 + ((wd - firstDow + 7) % 7) + (n - 1) * 7;
        } else {
            const last = daysInMonth(y, mo);
            const lastDow = new Date(utcMs(y, mo - 1, last)).getUTCDay();
            d = last - ((lastDow - wd + 7) % 7);
        }
        if (p.h === null) {
            h = 0;
            i = 0;
            s = 0;
        }
    }
    let ms = utcMs(y, mo - 1, d + p.rel.d, h + p.rel.h, i + p.rel.i, s + p.rel.s);
    if (p.weekday) {
        const cur = new Date(ms).getUTCDay();
        let diff = (p.weekday.day - cur + 7) % 7;
        if (p.weekday.behavior > 0 && diff === 0) diff = 7;
        if (p.weekday.behavior > 0) diff += (p.weekday.behavior - 1) * 7;
        if (p.weekday.behavior < 0) diff = diff === 0 ? -7 : diff - 7;
        ms += diff * 86400000;
    }
    if (p.rel.weekdays) {
        let left = Math.abs(p.rel.weekdays);
        const step = p.rel.weekdays > 0 ? 1 : -1;
        while (left > 0) {
            ms += step * 86400000;
            const wd = new Date(ms).getUTCDay();
            if (wd !== 0 && wd !== 6) left--;
        }
    }
    let seconds = Math.floor(ms / 1000);
    if (p.tz !== null) seconds -= p.tz;
    else if (p.tzId !== null) seconds -= tzOffset(p.tzId, seconds * 1000);
    return seconds;
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** The UTC offset (seconds) of a timezone identifier at an instant. */
function offsetAt(id: string, ms: number): number {
    let fmt = offsetFormatters.get(id);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', { timeZone: id, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
        offsetFormatters.set(id, fmt);
    }
    const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    const local = utcMs(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    return Math.round((local - Math.floor(ms / 1000) * 1000) / 1000);
}

/** The UTC offset (seconds) of a timezone identifier for a wall-clock time given as if it were UTC. */
function tzOffset(id: string, wallAsUtcMs: number): number {
    // Two passes: guess the instant with the offset at the wall time, then re-read the offset there.
    const first = offsetAt(id, wallAsUtcMs);
    return offsetAt(id, wallAsUtcMs - first * 1000);
}

/** strtotime(): seconds, or null for false. */
export function strtotime(value: string, baseMs: number = nowMs()): number | null {
    const p = parse(value);
    if (!p || value.trim() === '') return null;
    return resolve(p, baseMs);
}

/** date_parse(): the y/m/d spelled out (null when absent), and whether it parsed. */
export function dateParse(value: string): { year: number | null; month: number | null; day: number | null; ok: boolean } {
    const p = parse(value);
    if (!p) return { year: null, month: null, day: null, ok: false };
    return { year: p.y, month: p.m, day: p.d, ok: true };
}

/** checkdate(). */
export function checkdate(month: number | null, day: number | null, year: number | null): boolean {
    if (!month || !day || !year) return false;
    if (month < 1 || month > 12 || day < 1 || year < 1 || year > 32767) return false;
    return day <= daysInMonth(year, month);
}

const BASE_A = Date.UTC(2000, 0, 1);
const BASE_B = Date.UTC(2001, 11, 25);

/**
 * Date::parse($value)->getTimestamp(), or null when it throws.
 *
 * With the clock frozen (Carbon::setTestNow, `travelTo`), Carbon applies a
 * string with relative parts ("tomorrow", "+1 day", "x", "Europe/Berlin") to
 * the test "now" with DateTime::modify(), which ignores a timezone in the string.
 */
export function parseDateTime(value: unknown, baseMs: number = nowMs()): number | null {
    if (value instanceof Date) return Math.floor(value.getTime() / 1000);
    if (typeof value === 'number') return Math.floor(value);
    if (typeof value !== 'string') return null;
    if (value === '') return Math.floor(baseMs / 1000);
    const p = parse(value);
    if (!p) return null;
    if (clockState.frozenMs !== null && hasRelativeKeywords(p)) {
        return resolve({ ...p, tz: null, tzId: null }, baseMs);
    }
    return resolve(p, baseMs);
}

/** Carbon::hasRelativeKeywords: the result depends on the date it is applied to. */
function hasRelativeKeywords(p: Parsed): boolean {
    return resolve(p, BASE_A) !== resolve(p, BASE_B);
}

// --- createFromFormat / format ----------------------------------------------

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export class UnsupportedFormatError extends Error {}

/** The timezone a parsed date carries: a UTC offset, an abbreviation (with its offset) or an identifier. */
export type DateZone = { kind: 'offset'; offset: number } | { kind: 'abbr'; abbr: string; offset: number } | { kind: 'id'; id: string };

/** A createFromFormat result: the instant, the zone it was written in and its microseconds. */
export interface ParsedDate {
    seconds: number;
    zone: DateZone;
    micros: number;
}

const UTC_ZONE: DateZone = { kind: 'id', id: 'UTC' };

/**
 * DateTime::createFromFormat($format, $value) in UTC: seconds since the epoch, or
 * null when PHP returns false. Supports d j D l S z m n M F Y y a A g G h H i s u v U e T O P p Z ! | \ and literals.
 */
export function createFromFormat(format: string, value: string, baseMs: number = nowMs()): number | null {
    return createFromFormatParsed(format, value, baseMs)?.seconds ?? null;
}

/** A timezone at the start of `rest` for the `e`/`T` format characters. */
function readZone(rest: string): [DateZone, number] | null {
    const offset = /^([+-])(\d{1,2})(?::?(\d{2}))?/.exec(rest);
    if (offset) return [{ kind: 'offset', offset: (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 3600 + Number(offset[3] ?? 0) * 60) }, offset[0].length];
    const id = TZ_ID.exec(rest);
    if (id && IDENTIFIERS.has(id[0])) return [{ kind: 'id', id: id[0] }, id[0].length];
    const abbr = /^[A-Za-z]{1,6}(?![A-Za-z])/.exec(rest);
    if (abbr && ABBREVIATIONS[abbr[0].toLowerCase()] !== undefined) {
        return [{ kind: 'abbr', abbr: abbr[0].toUpperCase(), offset: ABBREVIATIONS[abbr[0].toLowerCase()] }, abbr[0].length];
    }
    return null;
}

/** createFromFormat, keeping the zone and the fraction the value was written with. */
export function createFromFormatParsed(format: string, value: string, baseMs: number = nowMs()): ParsedDate | null {
    const base = new Date(baseMs);
    let y: number | null = null;
    let mo: number | null = null;
    let d: number | null = null;
    let h: number | null = null;
    let i: number | null = null;
    let s: number | null = null;
    let pm: boolean | null = null;
    let zone: DateZone = UTC_ZONE;
    let micros = 0;
    let unix: number | null = null;
    let reset = false;
    let pos = 0;
    const num = (min: number, max: number): number | null => {
        const m = new RegExp(`^\\d{${min},${max}}`).exec(value.slice(pos));
        if (!m) return null;
        pos += m[0].length;
        return Number(m[0]);
    };
    for (let k = 0; k < format.length; k++) {
        const c = format[k];
        switch (c) {
            case 'd':
            case 'j': {
                const v = num(c === 'd' ? 2 : 1, 2);
                if (v === null) return null;
                d = v;
                break;
            }
            case 'S': {
                if (/^(st|nd|rd|th)/i.test(value.slice(pos))) pos += 2;
                else return null;
                break;
            }
            case 'D':
            case 'l': {
                const m = new RegExp(`^(${DAY_RE})`, 'i').exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                break;
            }
            case 'm':
            case 'n': {
                const v = num(c === 'm' ? 2 : 1, 2);
                if (v === null) return null;
                mo = v;
                break;
            }
            case 'M':
            case 'F': {
                const m = new RegExp(`^(${MONTH_RE})`, 'i').exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                mo = MONTHS[m[1].toLowerCase()];
                break;
            }
            case 'Y': {
                const m = /^-?\d{1,4}/.exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                y = Number(m[0]);
                break;
            }
            case 'y': {
                const v = num(2, 2);
                if (v === null) return null;
                y = v < 70 ? 2000 + v : 1900 + v;
                break;
            }
            case 'a':
            case 'A': {
                const m = /^(am|pm)/i.exec(value.slice(pos));
                if (!m) return null;
                pos += 2;
                pm = m[1].toLowerCase() === 'pm';
                break;
            }
            case 'g':
            case 'h':
            case 'G':
            case 'H': {
                const v = num(c === 'h' || c === 'H' ? 2 : 1, 2);
                if (v === null) return null;
                h = v;
                break;
            }
            case 'i': {
                const v = num(2, 2);
                if (v === null) return null;
                i = v;
                break;
            }
            case 's': {
                const v = num(2, 2);
                if (v === null) return null;
                s = v;
                break;
            }
            case 'u':
            case 'v': {
                const m = new RegExp(`^\\d{1,${c === 'u' ? 9 : 3}}`).exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                micros = c === 'u' ? Number(m[0].padEnd(6, '0').slice(0, 6)) : Number(m[0]) * 1000;
                break;
            }
            case 'U': {
                const m = /^-?\d+/.exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                unix = Number(m[0]);
                break;
            }
            case 'e':
            case 'T': {
                const read = readZone(value.slice(pos));
                if (!read) return null;
                zone = read[0];
                pos += read[1];
                break;
            }
            case 'O':
            case 'P':
            case 'p': {
                const m = /^(z|[+-]\d{2}:?\d{2})/i.exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                if (m[1].toLowerCase() === 'z') zone = { kind: 'offset', offset: 0 };
                else {
                    const mm = /^([+-])(\d{2}):?(\d{2})$/.exec(m[1])!;
                    zone = { kind: 'offset', offset: (mm[1] === '-' ? -1 : 1) * (Number(mm[2]) * 3600 + Number(mm[3]) * 60) };
                }
                break;
            }
            case 'Z': {
                const m = /^-?\d+/.exec(value.slice(pos));
                if (!m) return null;
                pos += m[0].length;
                zone = { kind: 'offset', offset: Number(m[0]) };
                break;
            }
            case '!':
            case '|':
                reset = true;
                if (c === '!') {
                    y = mo = d = h = i = s = null;
                }
                break;
            case '+':
                pos = value.length;
                break;
            case '\\':
                k++;
                if (value[pos] !== format[k]) return null;
                pos++;
                break;
            case '*': {
                const m = /^[^\s,;:/.\-()]*/.exec(value.slice(pos))!;
                pos += m[0].length;
                break;
            }
            case '#': {
                if (!/^[;:/.,\-()]/.test(value.slice(pos))) return null;
                pos++;
                break;
            }
            case '?':
                if (pos >= value.length) return null;
                pos++;
                break;
            default:
                if (/[A-Za-z]/.test(c) && 'zWtLoBGIN'.includes(c)) throw new UnsupportedFormatError(`Unsupported date format character [${c}]`);
                if (value[pos] !== c) return null;
                pos++;
        }
    }
    if (pos < value.length) return null; // Trailing data
    if (unix !== null) return { seconds: unix, zone: UTC_ZONE, micros };
    const fill = (v: number | null, now: number) => (v !== null ? v : reset ? null : now);
    const Y = fill(y, base.getUTCFullYear()) ?? 1970;
    const M = fill(mo, base.getUTCMonth() + 1) ?? 1;
    const D = fill(d, base.getUTCDate()) ?? 1;
    const anyTime = h !== null || i !== null || s !== null;
    let H = h ?? (reset || anyTime ? 0 : base.getUTCHours());
    const I = i ?? (reset || anyTime ? 0 : base.getUTCMinutes());
    const S = s ?? (reset || anyTime ? 0 : base.getUTCSeconds());
    if (pm !== null) {
        if (H > 12) return null;
        H = (H % 12) + (pm ? 12 : 0);
    }
    if (M > 12 || D > 31 || H > 24 || I > 59 || S > 59) return null;
    const wall = utcMs(Y, M - 1, D, H, I, S);
    const offset = zone.kind === 'id' ? tzOffset(zone.id, wall) : zone.offset;
    return { seconds: Math.floor(wall / 1000) - offset, zone, micros };
}

/** "+02:00" (or "+0200" without the colon) for an offset in seconds. */
function formatOffset(offset: number, colon: boolean): string {
    const abs = Math.abs(offset);
    const hh = String(Math.floor(abs / 3600)).padStart(2, '0');
    const mm = String(Math.floor((abs % 3600) / 60)).padStart(2, '0');
    return `${offset < 0 ? '-' : '+'}${hh}${colon ? ':' : ''}${mm}`;
}

/** The abbreviation PHP's `T` prints for an identifier, or the short offset ("+03") when there is none. */
function zoneAbbreviation(id: string, ms: number, offset: number): string {
    if (id === 'UTC') return 'UTC';
    const name = new Intl.DateTimeFormat('en-US', { timeZone: id, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName')?.value;
    if (name && /^[A-Z]{2,5}$/.test(name)) return name;
    const full = formatOffset(offset, true);
    return full.endsWith(':00') ? full.slice(0, 3) : full;
}

/**
 * DateTime::format for the characters createFromFormat supports, in UTC or in the zone a
 * createFromFormat result carries (with its microseconds).
 */
export function formatDate(seconds: number, format: string, zone: DateZone = UTC_ZONE, micros = 0): string {
    const offset = zone.kind === 'id' ? (zone.id === 'UTC' ? 0 : offsetAt(zone.id, seconds * 1000)) : zone.offset;
    const dt = new Date((seconds + offset) * 1000);
    const p2 = (n: number) => String(n).padStart(2, '0');
    let out = '';
    for (let k = 0; k < format.length; k++) {
        const c = format[k];
        const yr = dt.getUTCFullYear();
        switch (c) {
            case 'd': out += p2(dt.getUTCDate()); break;
            case 'j': out += String(dt.getUTCDate()); break;
            case 'D': out += DAY_SHORT[dt.getUTCDay()]; break;
            case 'l': out += DAY_LONG[dt.getUTCDay()]; break;
            case 'S': {
                const day = dt.getUTCDate();
                out += day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th';
                break;
            }
            case 'm': out += p2(dt.getUTCMonth() + 1); break;
            case 'n': out += String(dt.getUTCMonth() + 1); break;
            case 'M': out += MONTH_SHORT[dt.getUTCMonth()]; break;
            case 'F': out += MONTH_LONG[dt.getUTCMonth()]; break;
            case 'Y': out += yr < 0 ? `-${String(-yr).padStart(4, '0')}` : String(yr).padStart(4, '0'); break;
            case 'y': out += p2(yr % 100); break;
            case 'a': out += dt.getUTCHours() < 12 ? 'am' : 'pm'; break;
            case 'A': out += dt.getUTCHours() < 12 ? 'AM' : 'PM'; break;
            case 'g': out += String(dt.getUTCHours() % 12 || 12); break;
            case 'h': out += p2(dt.getUTCHours() % 12 || 12); break;
            case 'G': out += String(dt.getUTCHours()); break;
            case 'H': out += p2(dt.getUTCHours()); break;
            case 'i': out += p2(dt.getUTCMinutes()); break;
            case 's': out += p2(dt.getUTCSeconds()); break;
            case 'u': out += String(micros).padStart(6, '0'); break;
            case 'v': out += String(Math.floor(micros / 1000)).padStart(3, '0'); break;
            case 'U': out += String(seconds); break;
            case 'e': out += zone.kind === 'id' ? zone.id : zone.kind === 'abbr' ? zone.abbr : formatOffset(offset, true); break;
            case 'T': out += zone.kind === 'id' ? zoneAbbreviation(zone.id, seconds * 1000, offset) : zone.kind === 'abbr' ? zone.abbr : formatOffset(offset, true); break;
            case 'O': out += formatOffset(offset, false); break;
            case 'P': out += formatOffset(offset, true); break;
            case 'p': out += offset === 0 ? 'Z' : formatOffset(offset, true); break;
            case 'Z': out += String(offset); break;
            case '\\':
                k++;
                out += format[k] ?? '';
                break;
            default:
                out += c;
        }
    }
    return out;
}
