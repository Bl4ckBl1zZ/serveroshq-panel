/**
 * php.ts serialize()/unserialize() against PHP's output (crypto.php-made.json,
 * crypto.ts-made.json from the oracle) and the PHP cast helpers.
 */
import { describe, expect, it } from 'vitest';
import { PhpFloat, UnserializeError, boolval, floatval, intval, parseUrlHost, phpFloat, serialize, strval, unserialize } from '@/server/laravel/php';
import phpMade from '../../fixtures/laravel/crypto.php-made.json';
import tsMade from '../../fixtures/laravel/crypto.ts-made.json';

/** JS can't represent these PHP values exactly (see port/stubs/compat.md). */
const NOT_ROUND_TRIPPABLE: Record<string, string> = {
    'float 1.0': 'JS has no 1.0: an integral number serializes as i:1; (use PhpFloat)',
    'float 1e15': 'integral float: serializes as i:',
    'out of order int keys': 'JS objects list integer keys first',
};

describe('unserialize() reads what PHP serialize() wrote', () => {
    for (const c of phpMade.serialize) {
        it(c.label, () => {
            expect(unserialize(c.serialized)).toEqual(JSON.parse(c.json));
        });
    }
});

describe('serialize() writes what PHP serialize() writes', () => {
    for (const c of phpMade.serialize) {
        if (NOT_ROUND_TRIPPABLE[c.label]) continue;
        it(c.label, () => {
            expect(serialize(JSON.parse(c.json))).toBe(c.serialized);
        });
    }

    it('writes integral floats as d: through PhpFloat', () => {
        expect(serialize(new PhpFloat(1))).toBe(phpMade.serialize.find((c) => c.label === 'float 1.0')!.serialized);
        expect(serialize(new PhpFloat(1e15))).toBe(phpMade.serialize.find((c) => c.label === 'float 1e15')!.serialized);
    });
});

describe('PHP unserialize() reads what we serialize()', () => {
    for (const c of tsMade.serialized) {
        it(c.label, () => {
            expect(c.php_ok).toBe(true);
            expect(c.php_reserialized).toBe(c.serialized);
        });
    }
});

describe('unserialize() errors', () => {
    it('throws on malformed input and objects', () => {
        expect(() => unserialize('s:5:"abc";')).toThrow(UnserializeError);
        expect(() => unserialize('i:1;x')).toThrow(UnserializeError);
        expect(() => unserialize('O:8:"stdClass":0:{}')).toThrow(UnserializeError);
    });
});

describe('PHP casts', () => {
    it('phpFloat matches serialize_precision -1', () => {
        expect(phpFloat(0.1)).toBe('0.1');
        expect(phpFloat(1e25)).toBe('1.0E+25');
        expect(phpFloat(0.00001)).toBe('1.0E-5');
        expect(phpFloat(0.0001)).toBe('0.0001');
        expect(phpFloat(1e17)).toBe('1.0E+17');
        expect(phpFloat(1e16)).toBe('10000000000000000');
        expect(phpFloat(-0.5)).toBe('-0.5');
    });

    it('strval matches (string) $float (oracle: 1.0E+14, 10000000000000, 0.3, 0.0001, 1.0E-5, 1.2345678901235E+14, 1.0E+15, 99999999999999, 1.5, -2.25E-7, 1.0E+100)', () => {
        const input = [1e14, 1e13, 0.1 + 0.2, 0.0001, 0.00001, 123456789012345.67, 1e15, 99999999999999.0, 1.5, -2.25e-7, 1e100];
        expect(input.map(strval)).toEqual(['1.0E+14', '10000000000000', '0.3', '0.0001', '1.0E-5', '1.2345678901235E+14', '1.0E+15', '99999999999999', '1.5', '-2.25E-7', '1.0E+100']);
        expect(strval(true)).toBe('1');
        expect(strval(false)).toBe('');
        expect(strval(null)).toBe('');
    });

    it('boolval follows PHP truthiness', () => {
        expect([boolval('0'), boolval(''), boolval('false'), boolval('off'), boolval('no'), boolval(null), boolval(0), boolval([]), boolval({})]).toEqual([false, false, true, true, true, false, false, false, false]);
        expect([boolval('1'), boolval(' '), boolval(0.1), boolval([0]), boolval({ a: 1 })]).toEqual([true, true, true, true, true]);
    });

    it('intval/floatval read the numeric prefix', () => {
        expect([intval('12abc'), intval('abc'), intval(' 42'), intval('1e3'), intval('-7.9'), intval(true), intval(null), intval(3.99)]).toEqual([12, 0, 42, 1000, -7, 1, 0, 3]);
        expect([floatval('1.5x'), floatval('.5'), floatval('x'), floatval('2e2')]).toEqual([1.5, 0.5, 0, 200]);
    });

    it('parseUrlHost is parse_url(PHP_URL_HOST)', () => {
        expect(parseUrlHost('https://serveros.test')).toBe('serveros.test');
        expect(parseUrlHost('http://user:pw@cloud.serveros.test:8080/x?y')).toBe('cloud.serveros.test');
        expect(parseUrlHost('')).toBeNull();
        expect(parseUrlHost('localhost')).toBeNull();
        expect(parseUrlHost('http://[::1]:80/')).toBe('[::1]');
        // A host and port without a scheme (checked with PHP 8.4's parse_url).
        expect(parseUrlHost('minio.local:9000')).toBe('minio.local');
        expect(parseUrlHost('minio.local:9000/b')).toBe('minio.local');
        expect(parseUrlHost('a:123456')).toBeNull();
        expect(parseUrlHost('localhost:80?x')).toBeNull();
        expect(parseUrlHost('s3.x.com')).toBeNull();
    });
});
