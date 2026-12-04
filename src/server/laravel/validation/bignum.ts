/**
 * Exact number comparison as Brick\Math's BigNumber::of() does it for the size
 * rules (min, max, size, between, gt...): decimals, exponents and rationals
 * ("1/3"), compared without float rounding. `of()` returns null where Brick throws.
 */

export interface Rational {
    num: bigint;
    den: bigint;
}

const PATTERN = /^([-+])?(?:(\d+)?(\.)?(\d+)?(?:[eE]([-+]?\d+))?|(\d+)\/(\d+))$/;

/** BigNumber::of($value); null when Brick would throw (not a number, or a zero denominator). */
export function of(value: string | number): Rational | null {
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
        value = Number.isInteger(value) && Math.abs(value) < 1e21 ? value.toFixed(0) : String(value);
    }
    const m = PATTERN.exec(value);
    if (!m) return null;
    const negative = m[1] === '-';
    if (m[6] !== undefined) {
        const den = BigInt(m[7]);
        if (den === 0n) return null;
        const num = BigInt(m[6]);
        return { num: negative ? -num : num, den };
    }
    const integral = m[2];
    const fractional = m[4];
    if (integral === undefined && fractional === undefined) return null;
    if (m[3] === undefined && fractional !== undefined && integral !== undefined) return null;
    const exponent = m[5] !== undefined ? Number(m[5]) : 0;
    if (Math.abs(exponent) > 100000) return null;
    const digits = (integral ?? '') + (fractional ?? '');
    let num = BigInt(digits === '' ? '0' : digits);
    let scale = (fractional ?? '').length - exponent;
    let den = 1n;
    if (scale > 0) den = 10n ** BigInt(scale);
    else if (scale < 0) {
        num *= 10n ** BigInt(-scale);
        scale = 0;
    }
    return { num: negative ? -num : num, den };
}

/** -1, 0 or 1. */
export function compare(a: Rational, b: Rational): number {
    const left = a.num * b.den;
    const right = b.num * a.den;
    return left === right ? 0 : left < right ? -1 : 1;
}

/** Compares two values parsed with of(); null when either does not parse. */
export function compareValues(a: string | number, b: string | number): number | null {
    const x = of(a);
    const y = of(b);
    if (!x || !y) return null;
    return compare(x, y);
}

/** BigDecimal remainder is zero (multiple_of). */
export function isMultipleOf(value: Rational, step: Rational): boolean {
    // value / step is an integer <=> (value.num * step.den) % (step.num * value.den) === 0
    const left = value.num * step.den;
    const right = step.num * value.den;
    return left % right === 0n;
}
