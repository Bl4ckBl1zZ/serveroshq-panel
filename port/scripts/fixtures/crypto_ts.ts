/**
 * Step 1 of the "PHP reads ours" fixture: payloads, hashes and serialize() output made
 * by the TypeScript port. Step 2 (crypto_verify.php) checks them in the PHP oracle.
 *   cd next && npx tsx ../port/scripts/fixtures/crypto_ts.ts > /tmp/ts-made.json
 *   port/oracle/run.sh php port/scripts/fixtures/crypto_verify.php /tmp/ts-made.json > next/tests/fixtures/laravel/crypto.ts-made.json
 * (the JSON must be under the repo for the container to read it).
 */
import { Encrypter, parseKey } from '../../../next/src/server/laravel/encrypter';
import { makeSync } from '../../../next/src/server/laravel/hash';
import { PhpFloat, serialize } from '../../../next/src/server/laravel/php';

const APP_KEY = 'base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0=';
const enc = new Encrypter(parseKey(APP_KEY));
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const codes = ['Xb3kd9Lm2Q-aZ81pVr4Tc', 'Mn7yU2wqPs-Lk09dFh5Jb'];

const encrypted = [
    { label: 'encrypt($secret) serialized (Fortify 2FA secret)', payload: enc.encrypt(secret), unserialize: true, expected: secret },
    { label: 'encrypt(json_encode($codes)) serialized (recovery codes)', payload: enc.encrypt(JSON.stringify(codes)), unserialize: true, expected: JSON.stringify(codes) },
    { label: 'encryptString', payload: enc.encryptString('hook-token-123'), unserialize: false, expected: 'hook-token-123' },
    { label: 'encrypted:array', payload: enc.encrypt(JSON.stringify({ token: 'abc', zone: 7 }), false), unserialize: false, expected: JSON.stringify({ token: 'abc', zone: 7 }) },
    { label: 'encrypt(array) serialized', payload: enc.encrypt({ a: 1, b: [true, null, 'x'], c: 0.5 }), unserialize: true, expected: { a: 1, b: [true, null, 'x'], c: 0.5 } },
    { label: 'multibyte encryptString', payload: enc.encryptString('Grüße 日本 😀'), unserialize: false, expected: 'Grüße 日本 😀' },
    { label: 'empty encryptString', payload: enc.encryptString(''), unserialize: false, expected: '' },
    { label: 'exactly one block (16 bytes)', payload: enc.encryptString('0123456789abcdef'), unserialize: false, expected: '0123456789abcdef' },
];

const bcrypt = [
    { password: 'password', hash: makeSync('password', { rounds: 4 }) },
    { password: 'password', hash: makeSync('password', { rounds: 12 }) },
    { password: 'Grüße 日本 😀', hash: makeSync('Grüße 日本 😀', { rounds: 4 }) },
];

const serialized = [
    { label: 'string', serialized: serialize('Grüße "x";') },
    { label: 'int', serialized: serialize(-42) },
    { label: 'float', serialized: serialize(0.1) },
    { label: 'PhpFloat(1)', serialized: serialize(new PhpFloat(1)) },
    { label: 'float 1e25', serialized: serialize(1e25) },
    { label: 'float 1e-5', serialized: serialize(0.00001) },
    { label: 'float 1e17', serialized: serialize(1e17) },
    { label: 'bools/null', serialized: serialize([true, false, null]) },
    { label: 'assoc', serialized: serialize({ name: 'web', port: 8080, nested: { list: [1, 2], empty: [] } }) },
    { label: 'numeric string keys', serialized: serialize({ '1': 'one', x: 'ex', '01': 'zero-one' }) },
];

process.stdout.write(JSON.stringify({ app_key: APP_KEY, encrypted, bcrypt, serialized }, null, 4) + '\n');
