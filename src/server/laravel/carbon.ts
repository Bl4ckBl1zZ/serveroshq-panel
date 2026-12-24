/**
 * A Carbon-shaped, immutable date (UTC, like config('app.timezone')).
 * It extends Date, so it can be passed anywhere a Date goes (Kysely params are
 * written as 'Y-m-d H:i:s' by the db layer).
 *
 * Semantics follow Carbon 3 (Laravel 11+): `a.diffInSeconds(b)` is `b - a`,
 * signed and fractional unless `absolute` is passed. Mutators return new instances.
 * Precision is milliseconds (Date's): `format('u')` and toJSON() print microseconds
 * as ms * 1000, and endOfDay() is 23:59:59.999 (PHP: .999999).
 *
 * diffForHumans() follows DateTime::diff's calendar rules (years, months, then
 * weeks/days), pinned by tests/fixtures/laravel/carbon.json and carbon_pairs.json.
 *
 *   Carbon.parse(row.created_at).diffForHumans()        // '5 minutes ago'
 *   now().subDays(7).toIso8601String()
 *   JSON.stringify({ at: now() })                       // '2026-12-03T10:00:00.000000Z'
 */

import { nowMs } from './clockState';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, '0');

export type CarbonInput = Carbon | Date | string | number | null | undefined;

// Carbon::parse() returns a Carbon while Date.parse() returns a number; the static side
// intentionally differs from Date's.
// @ts-expect-error TS2417
export class Carbon extends Date {
    constructor(value?: Date | string | number) {
        if (value === undefined) {
            super(Carbon.clockMs());
        } else if (value instanceof Date) {
            super(value.getTime());
        } else if (typeof value === 'string') {
            super(Carbon.parseToMs(value));
        } else {
            super(value);
        }
    }

    /** The travelled clock (clock.ts). */
    static clockMs(): number {
        return nowMs();
    }

    static override now(): Carbon {
        return new Carbon(Carbon.clockMs());
    }

    /**
     * Parse what Laravel stores and accepts: 'Y-m-d H:i:s' (UTC), 'Y-m-d', ISO 8601,
     * unix timestamps and relative words ('now', 'today', 'tomorrow', 'yesterday').
     */
    static override parse(value: CarbonInput): Carbon {
        if (value instanceof Carbon) return value;
        if (value instanceof Date) return new Carbon(value.getTime());
        if (value === null || value === undefined || value === '') return Carbon.now();
        if (typeof value === 'number') return new Carbon(value);
        return new Carbon(Carbon.parseToMs(value));
    }

    /** Like parse() but null-safe: null/'' gives null. */
    static make(value: CarbonInput): Carbon | null {
        if (value === null || value === undefined || value === '') return null;
        return Carbon.parse(value);
    }

    static createFromTimestamp(seconds: number): Carbon {
        return new Carbon(seconds * 1000);
    }

    static createFromTimestampMs(ms: number): Carbon {
        return new Carbon(ms);
    }

    static createFromTimestampMsUTC(ms: number): Carbon {
        return new Carbon(ms);
    }

    /** CarbonImmutable::instance($dateTime). */
    static instance(date: Date): Carbon {
        return new Carbon(date.getTime());
    }

    /** Carbon::DIFF_* syntax constants for diffForHumans(). */
    static readonly DIFF_RELATIVE_AUTO = 0;
    static readonly DIFF_ABSOLUTE = 1;
    static readonly DIFF_RELATIVE_TO_NOW = 2;
    static readonly DIFF_RELATIVE_TO_OTHER = 3;

    static create(year: number, month = 1, day = 1, hour = 0, minute = 0, second = 0): Carbon {
        return new Carbon(Date.UTC(year, month - 1, day, hour, minute, second));
    }

    static today(): Carbon {
        return Carbon.now().startOfDay();
    }

    static tomorrow(): Carbon {
        return Carbon.today().addDays(1);
    }

    static yesterday(): Carbon {
        return Carbon.today().subDays(1);
    }

    private static parseToMs(value: string): number {
        const v = value.trim();
        const lower = v.toLowerCase();
        const base = Carbon.clockMs();
        if (lower === 'now') return base;
        if (lower === 'today') return new Carbon(base).startOfDay().getTime();
        if (lower === 'tomorrow') return new Carbon(base).startOfDay().addDays(1).getTime();
        if (lower === 'yesterday') return new Carbon(base).startOfDay().subDays(1).getTime();
        if (/^@-?\d+(\.\d+)?$/.test(v)) return Math.round(Number(v.slice(1)) * 1000);
        if (/^-?\d+$/.test(v) && v.length >= 9) return Number(v) * 1000;
        const rel = /^([+-]?\d+)\s*(second|minute|hour|day|week|month|year)s?(\s+ago)?$/i.exec(v);
        if (rel) {
            const n = Number(rel[1]) * (rel[3] ? -1 : 1);
            return new Carbon(base).add(n, rel[2].toLowerCase() as Unit).getTime();
        }
        // 'Y-m-d' and 'Y-m-d H:i:s(.u)' are UTC in Laravel.
        const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
        if (m) {
            const ms = m[7] ? Number(m[7].padEnd(6, '0').slice(0, 3)) : 0;
            let t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), ms);
            const tz = m[8];
            if (tz && tz !== 'Z') {
                const sign = tz.startsWith('-') ? -1 : 1;
                const digits = tz.slice(1).replace(':', '');
                t -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60_000;
            }
            return t;
        }
        const parsed = Date.parse(v);
        if (Number.isNaN(parsed)) throw new Error(`Could not parse '${value}': Failed to parse time string`);
        return parsed;
    }

    copy(): Carbon {
        return new Carbon(this.getTime());
    }

    get timestamp(): number {
        return Math.floor(this.getTime() / 1000);
    }

    getTimestamp(): number {
        return this.timestamp;
    }

    getTimestampMs(): number {
        return this.getTime();
    }

    get year(): number {
        return this.getUTCFullYear();
    }
    get month(): number {
        return this.getUTCMonth() + 1;
    }
    get day(): number {
        return this.getUTCDate();
    }
    get hour(): number {
        return this.getUTCHours();
    }
    get minute(): number {
        return this.getUTCMinutes();
    }
    get second(): number {
        return this.getUTCSeconds();
    }
    /** 0 (Sunday) to 6, like Carbon's dayOfWeek. */
    get dayOfWeek(): number {
        return this.getUTCDay();
    }
    /** 1 (Monday) to 7 (Sunday). */
    get dayOfWeekIso(): number {
        return this.getUTCDay() || 7;
    }
    /** 1 to 366. */
    get dayOfYear(): number {
        return Math.floor((Date.UTC(this.year, this.month - 1, this.day) - Date.UTC(this.year, 0, 1)) / 86_400_000) + 1;
    }
    get micro(): number {
        return this.getUTCMilliseconds() * 1000;
    }
    get daysInMonth(): number {
        return new Date(Date.UTC(this.year, this.month, 0)).getUTCDate();
    }

    // ----- arithmetic (immutable) -----

    add(amount: number, unit: Unit): Carbon {
        const d = new Date(this.getTime());
        switch (unit) {
            case 'millisecond':
                return new Carbon(this.getTime() + amount);
            case 'second':
                return new Carbon(this.getTime() + amount * 1000);
            case 'minute':
                return new Carbon(this.getTime() + amount * 60_000);
            case 'hour':
                return new Carbon(this.getTime() + amount * 3_600_000);
            case 'day':
                d.setUTCDate(d.getUTCDate() + amount);
                return new Carbon(d);
            case 'week':
                d.setUTCDate(d.getUTCDate() + amount * 7);
                return new Carbon(d);
            case 'month': {
                // Carbon's addMonths overflows (Jan 31 + 1 month = Mar 3); addMonthsNoOverflow clamps.
                d.setUTCMonth(d.getUTCMonth() + amount);
                return new Carbon(d);
            }
            case 'year':
                d.setUTCFullYear(d.getUTCFullYear() + amount);
                return new Carbon(d);
        }
    }

    sub(amount: number, unit: Unit): Carbon {
        return this.add(-amount, unit);
    }

    addSeconds(n = 1) { return this.add(n, 'second'); }
    addSecond() { return this.add(1, 'second'); }
    subSeconds(n = 1) { return this.sub(n, 'second'); }
    subSecond() { return this.sub(1, 'second'); }
    addMinutes(n = 1) { return this.add(n, 'minute'); }
    addMinute() { return this.add(1, 'minute'); }
    subMinutes(n = 1) { return this.sub(n, 'minute'); }
    subMinute() { return this.sub(1, 'minute'); }
    addHours(n = 1) { return this.add(n, 'hour'); }
    addHour() { return this.add(1, 'hour'); }
    subHours(n = 1) { return this.sub(n, 'hour'); }
    subHour() { return this.sub(1, 'hour'); }
    addDays(n = 1) { return this.add(n, 'day'); }
    addDay() { return this.add(1, 'day'); }
    subDays(n = 1) { return this.sub(n, 'day'); }
    subDay() { return this.sub(1, 'day'); }
    addWeeks(n = 1) { return this.add(n, 'week'); }
    addWeek() { return this.add(1, 'week'); }
    subWeeks(n = 1) { return this.sub(n, 'week'); }
    subWeek() { return this.sub(1, 'week'); }
    addMonths(n = 1) { return this.add(n, 'month'); }
    addMonth() { return this.add(1, 'month'); }
    subMonths(n = 1) { return this.sub(n, 'month'); }
    subMonth() { return this.sub(1, 'month'); }
    addYears(n = 1) { return this.add(n, 'year'); }
    addYear() { return this.add(1, 'year'); }
    subYears(n = 1) { return this.sub(n, 'year'); }
    subYear() { return this.sub(1, 'year'); }

    /** Like addMonths, but clamps to the last day (Jan 31 + 1 = Feb 28). */
    addMonthsNoOverflow(n = 1): Carbon {
        const target = new Date(Date.UTC(this.year, this.month - 1 + n, 1, this.hour, this.minute, this.second, this.getUTCMilliseconds()));
        const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
        target.setUTCDate(Math.min(this.day, last));
        return new Carbon(target);
    }
    subMonthsNoOverflow(n = 1): Carbon {
        return this.addMonthsNoOverflow(-n);
    }

    /** setTimestamp($unix): same instant as the timestamp (seconds). */
    setTimestamp(seconds: number): Carbon {
        return new Carbon(seconds * 1000);
    }

    /** Already UTC (config('app.timezone')): utc() / setTimezone('UTC') return a copy. */
    utc(): Carbon {
        return this.copy();
    }
    toImmutable(): Carbon {
        return this.copy();
    }

    /** Carbon's max($other) / min($other): the later / earlier of the two. */
    max(other?: CarbonInput): Carbon {
        const o = other === undefined ? Carbon.now() : Carbon.parse(other);
        return this.gte(o) ? this : o;
    }
    min(other?: CarbonInput): Carbon {
        const o = other === undefined ? Carbon.now() : Carbon.parse(other);
        return this.lte(o) ? this : o;
    }

    startOfMinute(): Carbon {
        return new Carbon(Math.floor(this.getTime() / 60_000) * 60_000);
    }
    startOfHour(): Carbon {
        return new Carbon(Math.floor(this.getTime() / 3_600_000) * 3_600_000);
    }
    startOfDay(): Carbon {
        return new Carbon(Date.UTC(this.year, this.month - 1, this.day));
    }
    endOfDay(): Carbon {
        return new Carbon(Date.UTC(this.year, this.month - 1, this.day, 23, 59, 59, 999));
    }
    /** Monday, like Carbon's default week start. */
    startOfWeek(): Carbon {
        const dow = (this.dayOfWeek + 6) % 7;
        return this.startOfDay().subDays(dow);
    }
    /** Sunday 23:59:59.999. */
    endOfWeek(): Carbon {
        return this.startOfWeek().addDays(6).endOfDay();
    }
    startOfYear(): Carbon {
        return new Carbon(Date.UTC(this.year, 0, 1));
    }
    endOfYear(): Carbon {
        return new Carbon(Date.UTC(this.year, 11, 31, 23, 59, 59, 999));
    }
    endOfHour(): Carbon {
        return this.startOfHour().add(3_599_999, 'millisecond');
    }
    endOfMinute(): Carbon {
        return this.startOfMinute().add(59_999, 'millisecond');
    }
    startOfMonth(): Carbon {
        return new Carbon(Date.UTC(this.year, this.month - 1, 1));
    }
    endOfMonth(): Carbon {
        return new Carbon(Date.UTC(this.year, this.month, 0, 23, 59, 59, 999));
    }
    /** Carbon's setTime(h, i, s): Date.setTime is kept for epoch milliseconds. */
    setTimeOfDay(hour: number, minute = 0, second = 0): Carbon {
        return new Carbon(Date.UTC(this.year, this.month - 1, this.day, hour, minute, second));
    }

    // ----- comparison -----

    private static ms(other: CarbonInput): number {
        return Carbon.parse(other).getTime();
    }
    eq(o: CarbonInput) { return this.getTime() === Carbon.ms(o); }
    equalTo(o: CarbonInput) { return this.eq(o); }
    ne(o: CarbonInput) { return !this.eq(o); }
    gt(o: CarbonInput) { return this.getTime() > Carbon.ms(o); }
    greaterThan(o: CarbonInput) { return this.gt(o); }
    gte(o: CarbonInput) { return this.getTime() >= Carbon.ms(o); }
    lt(o: CarbonInput) { return this.getTime() < Carbon.ms(o); }
    lessThan(o: CarbonInput) { return this.lt(o); }
    lte(o: CarbonInput) { return this.getTime() <= Carbon.ms(o); }
    isBefore(o: CarbonInput) { return this.lt(o); }
    isAfter(o: CarbonInput) { return this.gt(o); }
    isPast() { return this.getTime() < Carbon.clockMs(); }
    isFuture() { return this.getTime() > Carbon.clockMs(); }
    isToday() { return this.toDateString() === Carbon.now().toDateString(); }
    isYesterday() { return this.toDateString() === Carbon.now().subDay().toDateString(); }
    isTomorrow() { return this.toDateString() === Carbon.now().addDay().toDateString(); }
    isWeekend() { return this.dayOfWeek === 0 || this.dayOfWeek === 6; }
    isWeekday() { return !this.isWeekend(); }
    isSameMonth(o: CarbonInput) { return this.format('Y-m') === Carbon.parse(o).format('Y-m'); }
    isSameYear(o: CarbonInput) { return this.year === Carbon.parse(o).year; }
    isSameDay(o: CarbonInput) { return this.toDateString() === Carbon.parse(o).toDateString(); }
    between(a: CarbonInput, b: CarbonInput, inclusive = true) {
        const lo = Math.min(Carbon.ms(a), Carbon.ms(b));
        const hi = Math.max(Carbon.ms(a), Carbon.ms(b));
        const t = this.getTime();
        return inclusive ? t >= lo && t <= hi : t > lo && t < hi;
    }

    /** Carbon 3: other - this, signed and fractional unless absolute. Defaults to now. */
    diffInMilliseconds(other?: CarbonInput, absolute = false): number {
        const d = (other === undefined ? Carbon.clockMs() : Carbon.ms(other)) - this.getTime();
        return absolute ? Math.abs(d) : d;
    }
    diffInSeconds(other?: CarbonInput, absolute = false) { return this.diffInMilliseconds(other, absolute) / 1000; }
    diffInMinutes(other?: CarbonInput, absolute = false) { return this.diffInMilliseconds(other, absolute) / 60_000; }
    diffInHours(other?: CarbonInput, absolute = false) { return this.diffInMilliseconds(other, absolute) / 3_600_000; }
    diffInDays(other?: CarbonInput, absolute = false) { return this.diffInMilliseconds(other, absolute) / 86_400_000; }
    diffInWeeks(other?: CarbonInput, absolute = false) { return this.diffInDays(other, absolute) / 7; }

    /**
     * Carbon::diffForHumans() in English: '5 minutes ago', '2 days from now',
     * '1 week before' (with `other`), '3h ago' (short), '2 weeks' (DIFF_ABSOLUTE).
     *
     *   at.diffForHumans()                                  // relative to now
     *   at.diffForHumans({ short: true })                   // ['short' => true]
     *   at.diffForHumans(null, { syntax: Carbon.DIFF_ABSOLUTE })
     *   a.diffForHumans(b)                                  // 'x before' / 'x after'
     */
    diffForHumans(other?: CarbonInput | DiffForHumansOptions, options: DiffForHumansOptions = {}): string {
        let opts = options;
        let against: CarbonInput = undefined;
        if (other !== null && other !== undefined && typeof other === 'object' && !(other instanceof Date)) opts = { ...other, ...options };
        else against = other as CarbonInput;
        const hasOther = against !== undefined && against !== null;
        const base = hasOther ? Carbon.parse(against).getTime() : Carbon.clockMs();
        const parts = Math.min(7, Math.max(1, opts.parts ?? 1));
        const short = opts.short ?? false;
        let syntax = opts.syntax ?? Carbon.DIFF_RELATIVE_AUTO;
        if (syntax === Carbon.DIFF_RELATIVE_AUTO) syntax = hasOther ? Carbon.DIFF_RELATIVE_TO_OTHER : Carbon.DIFF_RELATIVE_TO_NOW;

        const diff = calendarDiff(this.getTime(), base);
        const units: [number, string, string][] = [
            [diff.y, 'year', 'yr'],
            [diff.m, 'month', 'mo'],
            [Math.floor(diff.days / 7), 'week', 'w'],
            [diff.days % 7, 'day', 'd'],
            [diff.h, 'hour', 'h'],
            [diff.i, 'minute', 'm'],
            [diff.s, 'second', 's'],
        ];
        const lang = HUMAN_LANGS[carbonLocale().replace('_', '-')] ?? null;
        if (lang !== null) return localHumans(lang, units, parts, short, syntax, this.getTime() > base);
        const pieces: string[] = [];
        for (const [n, long, abbr] of units) {
            if (n === 0 || pieces.length >= parts) continue;
            pieces.push(humanUnit(n, long, abbr, short));
        }
        const text = pieces.length ? pieces.join(' ') : humanUnit(0, 'second', 's', short);
        if (syntax === Carbon.DIFF_ABSOLUTE) return text;
        const future = this.getTime() > base;
        if (syntax === Carbon.DIFF_RELATIVE_TO_NOW) return future ? `${text} from now` : `${text} ago`;
        return future ? `${text} after` : `${text} before`;
    }

    // ----- formatting -----

    /** PHP date() format characters. */
    format(fmt: string): string {
        let out = '';
        for (let i = 0; i < fmt.length; i++) {
            const c = fmt[i];
            if (c === '\\') {
                out += fmt[++i] ?? '';
                continue;
            }
            out += this.formatChar(c);
        }
        return out;
    }

    private formatChar(c: string): string {
        const y = this.year, mo = this.month, d = this.day, h = this.hour, mi = this.minute, s = this.second, dow = this.dayOfWeek;
        switch (c) {
            case 'd': return pad(d);
            case 'D': return DAY_NAMES[dow].slice(0, 3);
            case 'j': return String(d);
            case 'l': return DAY_NAMES[dow];
            case 'N': return String(dow === 0 ? 7 : dow);
            case 'S': return d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th';
            case 'w': return String(dow);
            case 'z': return String(Math.floor((Date.UTC(y, mo - 1, d) - Date.UTC(y, 0, 1)) / 86_400_000));
            case 'W': return pad(isoWeek(this));
            case 'F': return MONTH_NAMES[mo - 1];
            case 'm': return pad(mo);
            case 'M': return MONTH_NAMES[mo - 1].slice(0, 3);
            case 'n': return String(mo);
            case 't': return String(new Date(Date.UTC(y, mo, 0)).getUTCDate());
            case 'L': return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? '1' : '0';
            case 'Y': return String(y);
            case 'y': return pad(y % 100);
            case 'a': return h < 12 ? 'am' : 'pm';
            case 'A': return h < 12 ? 'AM' : 'PM';
            case 'g': return String(h % 12 === 0 ? 12 : h % 12);
            case 'G': return String(h);
            case 'h': return pad(h % 12 === 0 ? 12 : h % 12);
            case 'H': return pad(h);
            case 'i': return pad(mi);
            case 's': return pad(s);
            case 'u': return pad(this.getUTCMilliseconds() * 1000, 6);
            case 'v': return pad(this.getUTCMilliseconds(), 3);
            case 'e': return 'UTC';
            case 'T': return 'UTC';
            case 'P': return '+00:00';
            case 'p': return 'Z';
            case 'O': return '+0000';
            case 'Z': return '0';
            case 'c': return this.format('Y-m-d\\TH:i:sP');
            case 'r': return this.format('D, d M Y H:i:s O');
            case 'U': return String(this.timestamp);
            default: return c;
        }
    }

    override toDateString(): string {
        return this.format('Y-m-d');
    }
    override toTimeString(): string {
        return this.format('H:i:s');
    }
    /** 'Y-m-d H:i:s': the database format. */
    toDateTimeString(): string {
        return this.format('Y-m-d H:i:s');
    }
    toIso8601String(): string {
        return this.format('Y-m-d\\TH:i:sP');
    }
    toIso8601ZuluString(): string {
        return this.format('Y-m-d\\TH:i:s\\Z');
    }
    toAtomString(): string {
        return this.toIso8601String();
    }
    /** 'Sat, Mar 7, 2026 2:05 PM' */
    toDayDateTimeString(): string {
        return this.format('D, M j, Y g:i A');
    }
    /** 'Mar 7, 2026' */
    toFormattedDateString(): string {
        return this.format('M j, Y');
    }
    toRfc7231String(): string {
        return this.format('D, d M Y H:i:s \\G\\M\\T');
    }
    /** Laravel's model/JSON date serialisation: 2026-12-03T10:00:00.000000Z. */
    override toJSON(): string {
        return this.format('Y-m-d\\TH:i:s.u\\Z');
    }
    override toString(): string {
        return this.toDateTimeString();
    }
}

type Unit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

export interface DiffForHumansOptions {
    /** Carbon.DIFF_ABSOLUTE, DIFF_RELATIVE_TO_NOW, DIFF_RELATIVE_TO_OTHER, or AUTO (default). */
    syntax?: number;
    /** '3h ago' instead of '3 hours ago'. */
    short?: boolean;
    /** How many units to show (1 to 7, joined with spaces). */
    parts?: number;
}

/**
 * Carbon's translations (vendor/nesbot/carbon/src/Carbon/Lang/<locale>.php) for the app's
 * other languages, only the keys diffForHumans() reads. Carbon follows the app locale
 * (Laravel sets it on LocaleUpdated); translator.ts registers getLocale() here.
 * Pinned by tests/fixtures/laravel/carbon_locales.json (port/oracle/probes/carbon_humans.php).
 */
interface HumanLang {
    plural: (n: number) => number;
    lines: Record<string, string>;
}

const oneOther = (n: number) => (n === 1 ? 0 : 1);

const HUMAN_LANGS: Record<string, HumanLang> = {
    de: {
        plural: oneOther,
        lines: {
            year: ':count Jahr|:count Jahre', y: ':count J.', month: ':count Monat|:count Monate', m: ':count Mon.',
            week: ':count Woche|:count Wochen', w: ':count Wo.', day: ':count Tag|:count Tage', d: ':count Tg.',
            hour: ':count Stunde|:count Stunden', h: ':count Std.', minute: ':count Minute|:count Minuten', min: ':count Min.',
            second: ':count Sekunde|:count Sekunden', s: ':count Sek.',
            ago: 'vor :time', from_now: 'in :time', after: ':time später', before: ':time zuvor',
            year_from_now: ':count Jahr|:count Jahren', month_from_now: ':count Monat|:count Monaten',
            week_from_now: ':count Woche|:count Wochen', day_from_now: ':count Tag|:count Tagen',
            year_ago: ':count Jahr|:count Jahren', month_ago: ':count Monat|:count Monaten',
            week_ago: ':count Woche|:count Wochen', day_ago: ':count Tag|:count Tagen',
        },
    },
    es: {
        plural: oneOther,
        lines: {
            year: ':count año|:count años', y: ':count año|:count años', month: ':count mes|:count meses', m: ':count mes|:count meses',
            week: ':count semana|:count semanas', w: ':countsem', day: ':count día|:count días', d: ':countd',
            hour: ':count hora|:count horas', h: ':counth', minute: ':count minuto|:count minutos', min: ':countm',
            second: ':count segundo|:count segundos', s: ':counts',
            ago: 'hace :time', from_now: 'en :time', after: ':time después', before: ':time antes',
        },
    },
    hi: {
        plural: (n) => (n === 0 || n === 1 ? 0 : 1),
        lines: {
            year: 'एक वर्ष|:count वर्ष', y: '1 वर्ष|:count वर्षों', month: 'एक महीने|:count महीने', m: '1 माह|:count महीने',
            week: '1 सप्ताह|:count सप्ताह', w: '1 सप्ताह|:count सप्ताह', day: 'एक दिन|:count दिन', d: '1 दिन|:count दिनों',
            hour: 'एक घंटा|:count घंटे', h: '1 घंटा|:count घंटे', minute: 'एक मिनट|:count मिनट', min: '1 मिनट|:count मिनटों',
            second: 'कुछ ही क्षण|:count सेकंड', s: '1 सेकंड|:count सेकंड',
            ago: ':time पहले', from_now: ':time में', after: ':time के बाद', before: ':time के पहले',
        },
    },
    ko: {
        plural: () => 0,
        lines: {
            year: ':count년', y: ':count년', month: ':count개월', m: ':count개월',
            week: ':count주', w: ':count주일', day: ':count일', d: ':count일',
            hour: ':count시간', h: ':count시간', minute: ':count분', min: ':count분',
            second: ':count초', s: ':count초',
            ago: ':time 전', from_now: ':time 후', after: ':time 후', before: ':time 전',
        },
    },
    'zh-CN': {
        plural: () => 0,
        lines: {
            year: ':count:optional-space年', y: ':count:optional-space年', month: ':count:optional-space个月', m: ':count:optional-space个月',
            week: ':count:optional-space周', w: ':count:optional-space周', day: ':count:optional-space天', d: ':count:optional-space天',
            hour: ':count:optional-space小时', h: ':count:optional-space小时', minute: ':count:optional-space分钟', min: ':count:optional-space分钟',
            second: ':count:optional-space秒', s: ':count:optional-space秒',
            ago: ':time前', from_now: ':time后', after: ':time后', before: ':time前',
        },
    },
};

/** The short keys Carbon's translations use, by the long unit. */
const SHORT_KEY: Record<string, string> = { year: 'y', month: 'm', week: 'w', day: 'd', hour: 'h', minute: 'min', second: 's' };

let localeResolver: () => string = () => 'en';

/** translator.ts hands Carbon the app locale (getLocale) when it loads. */
export function setCarbonLocaleResolver(fn: () => string): void {
    localeResolver = fn;
}

function carbonLocale(): string {
    return localeResolver();
}

function localHumans(lang: HumanLang, units: [number, string, string][], parts: number, short: boolean, syntax: number, future: boolean): string {
    const mode = syntax === Carbon.DIFF_ABSOLUTE ? null : syntax === Carbon.DIFF_RELATIVE_TO_NOW ? (future ? 'from_now' : 'ago') : future ? 'after' : 'before';
    const line = (n: number, long: string): string => {
        const key = short ? SHORT_KEY[long] : long;
        const text = (mode !== null ? lang.lines[`${key}_${mode}`] : undefined) ?? lang.lines[key];
        const forms = text.split('|');
        const form = forms[Math.min(lang.plural(n), forms.length - 1)];
        return form.replaceAll(':count', String(n)).replaceAll(':optional-space', ' ');
    };
    const pieces: string[] = [];
    for (const [n, long] of units) {
        if (n === 0 || pieces.length >= parts) continue;
        pieces.push(line(n, long));
    }
    const time = pieces.length ? pieces.join(' ') : line(0, 'second');
    return mode === null ? time : lang.lines[mode].replace(':time', time);
}

function humanUnit(n: number, long: string, abbr: string, short: boolean): string {
    if (short) return `${n}${abbr}${n !== 1 && (abbr === 'mo' || abbr === 'yr') ? 's' : ''}`;
    return `${n} ${long}${n === 1 ? '' : 's'}`;
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * DateTime::diff() (timelib, UTC) as Carbon's diffForHumans() uses it: field-wise
 * differences between the earlier and the later date, borrowing seconds/minutes/hours,
 * then days from whole months. When this date is the earlier one, the days come from the
 * months before the later date (counting back); when it is the later one, from the
 * earlier date's month onward. So Jan 31 -> Mar 1 is 29 days, Mar 1 -> Jan 31 a month and
 * a day. Checked against 500 random pairs from the oracle (carbon_pairs.json).
 */
function calendarDiff(thisMs: number, otherMs: number): { y: number; m: number; days: number; h: number; i: number; s: number } {
    const invert = thisMs > otherMs;
    const e = new Date(Math.min(thisMs, otherMs));
    const l = new Date(Math.max(thisMs, otherMs));
    let y = l.getUTCFullYear() - e.getUTCFullYear();
    let m = l.getUTCMonth() - e.getUTCMonth();
    let d = l.getUTCDate() - e.getUTCDate();
    let h = l.getUTCHours() - e.getUTCHours();
    let i = l.getUTCMinutes() - e.getUTCMinutes();
    let s = l.getUTCSeconds() - e.getUTCSeconds();
    const ms = l.getUTCMilliseconds() - e.getUTCMilliseconds();
    if (ms < 0) s--;
    if (s < 0) { s += 60; i--; }
    if (i < 0) { i += 60; h--; }
    if (h < 0) { h += 24; d--; }
    let year: number;
    let month: number;
    let step: number;
    if (invert) {
        year = e.getUTCFullYear();
        month = e.getUTCMonth() + 1;
        step = 1;
    } else {
        year = l.getUTCFullYear();
        month = l.getUTCMonth();
        if (month < 1) { month += 12; year--; }
        step = -1;
    }
    while (d < 0) {
        d += daysInMonth(year, month);
        m--;
        month += step;
        if (month > 12) { month -= 12; year++; }
        if (month < 1) { month += 12; year--; }
    }
    while (m < 0) { m += 12; y--; }
    return { y, m, days: d, h, i, s };
}

function isoWeek(date: Carbon): number {
    const d = new Date(Date.UTC(date.year, date.month - 1, date.day));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}
