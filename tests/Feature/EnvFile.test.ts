/** tests/Feature/EnvFileTest.php */
import { expect, test } from 'vitest';
import { EnvFile } from '@/server/support/Deploys/EnvFile';

test('a pasted .env reads the way dotenv tools read it', () => {
    const parsed = EnvFile.parse(`# Comments and blank lines are skipped

export APP_NAME=Shop
PLAIN = spaced out   # a note after it
URL=https://example.com/#anchor
SINGLE='kept as $IS \\n'
DOUBLE="a \\"quoted\\" word\\tand a tab"
EMPTY=
KEY="-----BEGIN KEY-----
line two
-----END KEY-----"
AFTER=1`);

    expect(parsed.errors).toEqual({});
    expect(parsed.variables).toEqual({
        APP_NAME: 'Shop',
        PLAIN: 'spaced out',
        URL: 'https://example.com/#anchor',
        SINGLE: 'kept as $IS \\n',
        DOUBLE: 'a "quoted" word\tand a tab',
        EMPTY: '',
        KEY: '-----BEGIN KEY-----\nline two\n-----END KEY-----',
        AFTER: '1',
    });
    expect(Object.keys(parsed.variables)).toEqual(['APP_NAME', 'PLAIN', 'URL', 'SINGLE', 'DOUBLE', 'EMPTY', 'KEY', 'AFTER']);
});

test('a bad line or a quote that never closes is pointed out by its line', () => {
    expect(EnvFile.parse('A=1\n2BAD=x').errors).toEqual({ 2: 'Line 2 should look like NAME=value.' });
    expect(EnvFile.parse('A=1\nB="open\nC=2').errors).toEqual({ 2: 'The value of B on line 2 opens a " quote that never closes.' });
    expect(EnvFile.parse('LONG=' + 'x'.repeat(EnvFile.MAX_VALUE_BYTES + 1)).errors).toEqual({ 1: 'LONG is longer than 64 KB.' });
});

test('a value written out reads back the same', () => {
    for (const value of ['plain', 'two\nlines', 'with "quotes" and $dollars', '']) {
        expect(EnvFile.parse(EnvFile.line('X', value)).variables).toEqual({ X: value });
    }
});
