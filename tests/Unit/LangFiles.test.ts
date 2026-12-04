/**
 * Port of tests/Unit/LangFilesTest.php (lang/ is at the repo root).
 */
import path from 'node:path';
import { expect, test } from 'vitest';
import { langDecode, langEncode, langSorted, langUnsorted, type LangEntries } from '@/server/lang/langFiles';

const root = path.resolve(import.meta.dirname, '..', '..');

test('the translation files are in order, so pull requests that add strings rarely conflict', () => {
    const unsorted = langUnsorted(root).map((file) => `lang/${path.basename(file)}`);

    expect(unsorted, `Out of order: ${unsorted.join(', ')}. Run: npm run lang:sort`).toEqual([]);
});

test('sorting keeps every string, in byte order, and numbers stay keys', () => {
    const input: LangEntries = [
        ['b', '2'],
        ['B', '1'],
        ['404', 'x'],
        ['a b', '3'],
        ['Ä', '4'],
    ];
    const sorted = langSorted(input);

    expect(sorted.map(([k]) => String(k))).toEqual(['404', 'B', 'a b', 'b', 'Ä']);
    expect(langDecode(langEncode(sorted))).toEqual(sorted);
    expect(langEncode([['404', 'x']])).toBe('{\n    "404": "x"\n}\n');
});
