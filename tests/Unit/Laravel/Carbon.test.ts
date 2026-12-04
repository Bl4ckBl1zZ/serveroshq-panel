/**
 * Carbon against Carbon 3 in the PHP oracle (tests/fixtures/laravel/carbon.json):
 * diffForHumans boundaries, formats, JSON serialisation, signed diffs, arithmetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Carbon } from '@/server/laravel/carbon';
import { now, travelBack, travelTo } from '@/server/laravel/clock';
import fixture from '../../fixtures/laravel/carbon.json';
import pairs from '../../fixtures/laravel/carbon_pairs.json';
import locales from '../../fixtures/laravel/carbon_locales.json';
import { setLocale } from '@/server/laravel/translator';

const NOW = '2026-12-03 10:00:00';
beforeEach(() => travelTo(NOW));
afterEach(() => travelBack());

describe('diffForHumans', () => {
    for (const h of fixture.humans) {
        it(`${h.offset > 0 ? '+' : ''}${h.offset}s: ${h.default}`, () => {
            const at = now().addSeconds(h.offset);
            expect(at.diffForHumans()).toBe(h.default);
            expect(at.diffForHumans({ short: true })).toBe(h.short);
            expect(at.diffForHumans(null, { syntax: Carbon.DIFF_ABSOLUTE })).toBe(h.absolute);
            expect(at.diffForHumans(now())).toBe(h.other);
        });
    }

    for (const s of fixture.spans) {
        it(`${s.a} vs ${s.b}`, () => {
            const a = Carbon.parse(s.a);
            const b = Carbon.parse(s.b);
            expect(a.diffForHumans(b)).toBe(s.a_vs_b);
            expect(b.diffForHumans(a)).toBe(s.b_vs_a);
            expect(a.diffInSeconds(b)).toBeCloseTo(s.diffInSeconds, 6);
            expect(a.diffInDays(b)).toBeCloseTo(s.diffInDays, 9);
            expect(b.diffInMinutes(a)).toBeCloseTo(s.diffInMinutes, 9);
        });
    }
});

describe('format', () => {
    const at = Carbon.parse('2026-03-07 14:05:09.123');
    for (const f of fixture.formats) {
        it(f.format, () => {
            // Carbon keeps microseconds; Date keeps milliseconds (123456 -> 123000).
            expect(at.format(f.format)).toBe(f.result.replace('09.123456', '09.123000'));
        });
    }
});

describe('string forms', () => {
    const at = Carbon.parse('2026-03-07 14:05:09.123');
    const strings = fixture.strings as Record<string, string>;
    for (const name of ['toIso8601String', 'toIso8601ZuluString', 'toDateString', 'toDateTimeString', 'toAtomString', 'toDayDateTimeString', 'toFormattedDateString', 'toRfc7231String'] as const) {
        it(name, () => expect(at[name]()).toBe(strings[name]));
    }

    it('serialises to JSON like Laravel models (Y-m-d\\TH:i:s.u\\Z)', () => {
        expect(JSON.parse(JSON.stringify({ at: now() })).at).toBe(strings.json_whole_second);
        expect(at.toJSON()).toBe(strings.json.replace('.123456', '.123000'));
    });

    it('casts to the database format', () => {
        expect(String(at)).toBe(strings.toString);
    });
});

describe('arithmetic and getters', () => {
    const a = fixture.arithmetic as Record<string, string | number>;
    const at = Carbon.parse('2026-03-07 14:05:09.123');
    const us = (s: string) => s.replace(/\.999999$/, '.999000').replace(/\.000000$/, '.000000');

    it('adds months with overflow, like PHP', () => {
        expect(Carbon.parse('2026-01-31 08:00:00').addMonth().toDateTimeString()).toBe(a['addMonth from Jan 31']);
        expect(Carbon.parse('2026-01-31 08:00:00').addMonthsNoOverflow(1).toDateTimeString()).toBe(a['addMonthsNoOverflow from Jan 31']);
        expect(Carbon.parse('2026-03-31 08:00:00').subMonth().toDateTimeString()).toBe(a['subMonth from Mar 31']);
        expect(Carbon.parse('2024-02-29 08:00:00').addYear().toDateTimeString()).toBe(a['addYear from Feb 29']);
    });

    it('start and end of units', () => {
        expect(at.startOfWeek().toDateTimeString()).toBe(a.startOfWeek);
        expect(at.endOfWeek().format('Y-m-d H:i:s.u')).toBe(us(a.endOfWeek as string));
        expect(at.startOfMonth().toDateTimeString()).toBe(a.startOfMonth);
        expect(at.endOfMonth().format('Y-m-d H:i:s.u')).toBe(us(a.endOfMonth as string));
        expect(at.startOfDay().format('Y-m-d H:i:s.u')).toBe(a.startOfDay);
        expect(at.endOfDay().format('Y-m-d H:i:s.u')).toBe(us(a.endOfDay as string));
        expect(at.startOfHour().toDateTimeString()).toBe(a.startOfHour);
        expect(at.startOfMinute().format('Y-m-d H:i:s.u')).toBe(a.startOfMinute);
        expect(at.setTimeOfDay(9, 30).format('Y-m-d H:i:s.u')).toBe(a.setTime);
    });

    it('timestamps and getters', () => {
        expect(at.setTimestamp(1700000000).toIso8601String()).toBe(a.setTimestamp);
        expect(Carbon.createFromTimestamp(1700000000).toIso8601String()).toBe(a.createFromTimestamp);
        expect(Carbon.createFromTimestampMs(1700000000123).format('Y-m-d H:i:s.v')).toBe(a.createFromTimestampMs);
        expect(at.dayOfWeekIso).toBe(a.dayOfWeekIso);
        expect(at.dayOfWeek).toBe(a.dayOfWeek);
        expect(at.dayOfYear).toBe(a.dayOfYear);
        expect(now().max(Carbon.parse('2027-01-01')).toDateTimeString()).toBe(a.max);
        expect(now().min(Carbon.parse('2027-01-01')).toDateTimeString()).toBe(a.min);
    });
});

describe('Carbon 3 signed diffs', () => {
    const d = fixture.diffs as Record<string, number>;
    it('other - this, signed and fractional', () => {
        expect(now().subSeconds(90).diffInSeconds()).toBe(d['past.diffInSeconds(now)']);
        expect(now().diffInSeconds(now().subSeconds(90))).toBe(d['now.diffInSeconds(past)']);
        expect(now().diffInSeconds(now().subSeconds(90), true)).toBe(d['now.diffInSeconds(past, absolute)']);
        expect(now().subSeconds(90).diffInMinutes()).toBe(d['past.diffInMinutes()']);
        expect(now().subHours(36).diffInDays()).toBe(d['past.diffInDays()']);
        expect(now().addMinutes(90).diffInHours()).toBe(d['future.diffInHours()']);
    });
});

describe('parse', () => {
    const p = fixture.parse as Record<string, string>;
    for (const input of ['2026-12-03', '2026-12-03 10:11:12', '2026-12-03T10:11:12+02:00', 'tomorrow', '+2 hours', '3 days ago', '@1700000000']) {
        it(input, () => expect(Carbon.parse(input).toIso8601String()).toBe(p[input]));
    }
    it('fractions', () => {
        expect(Carbon.parse('2026-12-03T10:11:12.5Z').format('Y-m-d H:i:s.u')).toBe(p['2026-12-03T10:11:12.5Z']);
    });
});

describe('diffForHumans on 500 seeded random pairs (carbon_pairs.json)', () => {
    it('matches Carbon in both directions', () => {
        const mismatches: string[] = [];
        for (const p of pairs) {
            const a = Carbon.parse(p.a);
            const b = Carbon.parse(p.b);
            const got = { a_vs_b: a.diffForHumans(b), b_vs_a: b.diffForHumans(a), a_short_abs: a.diffForHumans(b, { short: true, syntax: Carbon.DIFF_ABSOLUTE }) };
            for (const k of ['a_vs_b', 'b_vs_a', 'a_short_abs'] as const) if (got[k] !== p[k]) mismatches.push(`${p.a} / ${p.b} ${k}: ${got[k]} != ${p[k]}`);
        }
        expect(mismatches).toEqual([]);
    });
});

describe('diffForHumans in the app locale (tests/fixtures/laravel/carbon_locales.json)', () => {
    it('matches Carbon for every language ServerOS speaks', () => {
        travelTo(locales.now);
        const mismatches: string[] = [];
        for (const [locale, at, other, syntax, short, expected] of locales.cases as [string, string, string | null, string, boolean, string][]) {
            setLocale(locale);
            const date = Carbon.parse(at);
            const got =
                syntax === 'absolute'
                    ? date.diffForHumans(null, { syntax: Carbon.DIFF_ABSOLUTE })
                    : other !== null
                      ? date.diffForHumans(Carbon.parse(other))
                      : short
                        ? date.diffForHumans({ short: true })
                        : date.diffForHumans();
            if (got !== expected) mismatches.push(`${locale} ${at} vs ${other ?? 'now'} ${syntax}${short ? ' short' : ''}: ${got} != ${expected}`);
        }
        setLocale('en');
        expect(mismatches).toEqual([]);
    });
});
