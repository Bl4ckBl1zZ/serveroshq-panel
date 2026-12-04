/** Minimal assertion helper so disk assertions work without importing a test framework into app code. */
export class StorageAssertionError extends Error {}

export function expect(condition: boolean, message: string): void {
    if (!condition) throw new StorageAssertionError(message);
}
