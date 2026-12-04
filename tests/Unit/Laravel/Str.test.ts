/**
 * Str helpers against Laravel's output (tests/fixtures/laravel/str.json, made by
 * port/scripts/fixtures/str_cases.php in the PHP oracle), plus the random/uuid helpers.
 */
import { describe, expect, it } from 'vitest';
import { Str, str } from '@/server/laravel/str';
import cases from '../../fixtures/laravel/str.json';

type Case = { method: string; args: unknown[]; result: unknown };

describe('Str matches Laravel', () => {
    for (const c of cases as Case[]) {
        it(`${c.method}(${JSON.stringify(c.args)})`, () => {
            const fn = (Str as unknown as Record<string, (...a: unknown[]) => unknown>)[c.method];
            expect(fn(...c.args)).toEqual(c.result);
        });
    }
});

describe('Str random values', () => {
    it('random() is alphanumeric with the asked length', () => {
        for (const n of [0, 1, 16, 40, 64]) {
            const s = Str.random(n);
            expect(s).toHaveLength(n);
            expect(s).toMatch(/^[A-Za-z0-9]*$/);
        }
        expect(Str.random(40)).not.toBe(Str.random(40));
    });

    it('uuid() is a v4 uuid', () => {
        const u = Str.uuid();
        expect(Str.isUuid(u, 4)).toBe(true);
    });

    it('uuid7() is a v7 uuid, time-ordered and monotonic', () => {
        const ids = Array.from({ length: 50 }, () => Str.uuid7());
        for (const id of ids) expect(Str.isUuid(id, 7)).toBe(true);
        expect([...ids].sort()).toEqual(ids);
        const at = Str.uuid7(new Date('2026-12-03T10:00:00Z'));
        expect(at.slice(0, 13)).toBe(Date.parse('2026-12-03T10:00:00Z').toString(16).padStart(12, '0').replace(/^(.{8})/, '$1-'));
    });

    it('orderedUuid() starts with the timestamp and sorts by time', () => {
        const a = Str.orderedUuid(1_700_000_000_000);
        const b = Str.orderedUuid(1_700_000_000_001);
        expect(Str.isUuid(a, 4)).toBe(true);
        expect(a < b).toBe(true);
        expect(a.replace(/-/g, '').slice(0, 12)).toBe((1_700_000_000_000n * 100n).toString(16).padStart(12, '0'));
    });

    it('ulid() is valid, time-ordered and monotonic', () => {
        const ids = Array.from({ length: 50 }, () => Str.ulid());
        for (const id of ids) expect(Str.isUlid(id)).toBe(true);
        expect([...ids].sort()).toEqual(ids);
        expect(Str.ulid(0).slice(0, 10)).toBe('0000000000');
    });

    it('password() has one of each pool and the asked length', () => {
        for (let i = 0; i < 20; i++) {
            const p = Str.password(12);
            expect(p).toHaveLength(12);
            expect(p).toMatch(/[a-zA-Z]/);
            expect(p).toMatch(/[0-9]/);
            expect(p).toMatch(/[~!#$%^&*()\-_.,<>?/\\{}[\]|:;]/);
        }
        expect(Str.password(8, true, false, false)).toMatch(/^[a-zA-Z]{8}$/);
        expect(() => Str.password(8, false, false, false)).toThrow('At least one character pool must be enabled.');
    });
});

describe('Stringable', () => {
    it('chains like str()->before()->limit()', () => {
        const message = 'Fix the deploy button so it stays enabled while a long deploy runs in the background\nBody text';
        expect(str(message).before('\n').limit(40).toString()).toBe(Str.limit(Str.before(message, '\n'), 40));
        expect(String(str('  x ').trim())).toBe('x');
        expect(str('a/b/c').afterLast('/').toString()).toBe('c');
        expect(`${str('Hello World').slug()}`).toBe('hello-world');
    });
});
