/**
 * Pest's `expect($value)->toMatchArray([...])`: every listed key is there, and each value
 * equals the listed one in full (PHPUnit's assertEquals), nested arrays included. Vitest's
 * toMatchObject is looser: a nested object only has to contain the listed keys.
 *
 *   matchArray(job, { commit, env: { APP_ENV: 'good' } }); // env must be exactly { APP_ENV: 'good' }
 */
import { expect } from 'vitest';

export function matchArray(actual: unknown, expected: Record<string, unknown>): void {
    expect(actual !== null && typeof actual === 'object', 'Failed asserting that the value is an array.').toBe(true);
    for (const [key, value] of Object.entries(expected)) {
        expect(actual, `Failed asserting that an array has the key '${key}'.`).toHaveProperty([key]);
        expect((actual as Record<string, unknown>)[key], `Failed asserting that the value at '${key}' matches.`).toEqual(value);
    }
}
