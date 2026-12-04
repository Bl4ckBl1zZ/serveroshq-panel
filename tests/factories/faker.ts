/**
 * Laravel's fake() for factories: @faker-js/faker plus Faker's `unique()` modifier.
 *
 *   fake().person.fullName()
 *   unique('email', () => safeEmail())     // fake()->unique()->safeEmail()
 *
 * Unique values are remembered per key until resetFaker() (each test, like the
 * fresh Faker instance Laravel's app gets per test). After 10,000 repeats it
 * throws like Faker's OverflowException.
 */
import { faker } from '@faker-js/faker';

const seen = new Map<string, Set<unknown>>();

export function fake(): typeof faker {
    return faker;
}

export class OverflowException extends Error {
    override name = 'OverflowException';
}

/** fake()->unique()->x(): a value `generate` has not returned before under `key`. */
export function unique<T>(key: string, generate: () => T, maxRetries = 10_000): T {
    let set = seen.get(key);
    if (!set) seen.set(key, (set = new Set()));
    for (let i = 0; i <= maxRetries; i++) {
        const value = generate();
        if (!set.has(value)) {
            set.add(value);
            return value;
        }
    }
    throw new OverflowException(`Maximum retries of ${maxRetries} reached without finding a unique value`);
}

/** Forget every unique value (a fresh fake() per test). */
export function resetFaker(): void {
    seen.clear();
}

/** Faker's safeEmail(): a user name at example.com, example.org or example.net. */
export function safeEmail(): string {
    return faker.internet.exampleEmail().toLowerCase();
}

/** Faker's bothify(): '#' a digit, '?' a letter, '*' either. */
export function bothify(pattern: string): string {
    return faker.helpers.replaceSymbols(pattern);
}

/** Faker's sha1(): 40 lowercase hex characters. */
export function sha1(): string {
    return faker.string.hexadecimal({ length: 40, casing: 'lower', prefix: '' });
}
