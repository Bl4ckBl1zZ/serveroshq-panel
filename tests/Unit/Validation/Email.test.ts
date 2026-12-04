/**
 * The `email` rule against Laravel's validateEmail (tests/fixtures/validation/email.json,
 * made by port/scripts/fixtures/validation/email.php in the PHP oracle).
 */
import { describe, expect, it } from 'vitest';
import { validateEmailValue } from '@/server/laravel/validation/email';
import cases from '../../fixtures/validation/email.json';

type Case = { value: unknown; mode: string; valid: boolean };

const params = (mode: string): string[] => (mode === '' ? [] : mode.split(','));

describe('email rule matches Laravel', () => {
    for (const c of cases as Case[]) {
        it(`email${c.mode === '' ? '' : `:${c.mode}`} ${JSON.stringify(c.value)}`, () => {
            expect(validateEmailValue(c.value, params(c.mode))).toBe(c.valid);
        });
    }
});

describe('email rule edge cases', () => {
    it('throws for dns and spoof', () => {
        expect(() => validateEmailValue('user@example.com', ['dns'])).toThrow('email:dns is not supported (see port/stubs/validation.md)');
        expect(() => validateEmailValue('user@example.com', ['rfc', 'spoof'])).toThrow('email:spoof is not supported (see port/stubs/validation.md)');
    });

    it('rejects before choosing validations', () => {
        expect(validateEmailValue('user\n@example.com', ['dns'])).toBe(false);
        expect(validateEmailValue(42, ['spoof'])).toBe(false);
    });

    it('answers inputs where PHP hits pcre.backtrack_limit (left out of the fixture)', () => {
        // PHP: false for both, by its backtrack limit; the patterns also fail them.
        for (const mode of [['filter'], ['filter_unicode']]) {
            expect(validateEmailValue('a@' + 'a.'.repeat(120) + 'a-', mode)).toBe(false);
            expect(validateEmailValue('a@' + 'xn--a.'.repeat(40) + '-', mode)).toBe(false);
        }
        // PHP: false (limit hit from about 6 quoted segments); the pattern itself matches.
        expect(validateEmailValue(Array(8).fill('"a"').join('.') + '@example.com', ['filter'])).toBe(true);
        expect(validateEmailValue(Array(60).fill('"a"').join('.') + '@x.io', ['filter_unicode'])).toBe(false);
        expect(validateEmailValue('a@[IPv6:' + 'a:'.repeat(60) + '1]', ['filter'])).toBe(false);
    });
});
