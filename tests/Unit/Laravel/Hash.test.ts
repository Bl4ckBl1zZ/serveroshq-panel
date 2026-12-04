/**
 * Bcrypt compatibility with PHP's password_hash/password_verify (oracle fixtures)
 * and Laravel's BcryptHasher rules (HASH_VERIFY, rounds, needsRehash, isHashed).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { Hash, check, checkSync, info, isHashed, make, makeSync, needsRehash } from '@/server/laravel/hash';
import phpMade from '../../fixtures/laravel/crypto.php-made.json';
import tsMade from '../../fixtures/laravel/crypto.ts-made.json';

beforeEach(() => resetConfig());
afterEach(() => resetConfig());

describe('verifying PHP hashes', () => {
    for (const b of phpMade.bcrypt) {
        it(`cost ${b.cost}: ${b.hash.slice(0, 7)}`, async () => {
            expect(await check(b.password, b.hash)).toBe(true);
            expect(checkSync(b.password, b.hash)).toBe(true);
            expect(await check(b.password + 'x', b.hash)).toBe(false);
        });
    }
});

describe('PHP verifying our hashes', () => {
    for (const b of tsMade.bcrypt) {
        it(b.hash.slice(0, 7), () => {
            expect(b.hash.startsWith('$2y$')).toBe(true);
            expect(b.php_verify).toBe(true);
            expect(b.php_verify_wrong).toBe(false);
            expect(b.php_algo).toBe('bcrypt');
        });
    }
});

describe('password_get_info like PHP', () => {
    for (const a of phpMade.password_get_info) {
        it(a.label, () => {
            expect(info(a.hash).algoName).toBe(a.algoName);
            expect(needsRehash(a.hash, { rounds: 4 })).toBe(a.needs_rehash_cost4);
        });
    }
});

describe('Hash facade', () => {
    it('makes $2y$ hashes with the configured rounds (hashing.bcrypt.rounds, a string from env)', async () => {
        setConfig({ 'hashing.bcrypt.rounds': '5' });
        const h = await make('secret');
        expect(h).toMatch(/^\$2y\$05\$/);
        expect(await Hash.check('secret', h)).toBe(true);
        expect(needsRehash(h)).toBe(false);
        expect(needsRehash(h, { rounds: 6 })).toBe(true);
        expect(makeSync('secret', { rounds: 4 })).toMatch(/^\$2y\$04\$/);
    });

    it('returns false for an empty or null hash', async () => {
        expect(await check('x', null)).toBe(false);
        expect(await check('x', '')).toBe(false);
    });

    it('throws for non-bcrypt hashes while HASH_VERIFY is on, like Laravel', async () => {
        const plain = phpMade.password_get_info.find((a) => a.label === 'plain')!;
        const twoA = phpMade.password_get_info.find((a) => a.label === '$2a$')!;
        await expect(check('x', plain.hash)).rejects.toThrow('This password does not use the Bcrypt algorithm.');
        await expect(check('x', twoA.hash)).rejects.toThrow('This password does not use the Bcrypt algorithm.');
    });

    it('falls back to password_verify when HASH_VERIFY is off', async () => {
        setConfig({ 'hashing.bcrypt.verify': false });
        for (const a of phpMade.password_get_info.filter((x) => x.label.startsWith('$2'))) {
            expect(await check('x', a.hash)).toBe(a.verify_x);
        }
        expect(await check('x', 'not-a-hash')).toBe(false);
    });

    it('isHashed recognises what password_get_info does', () => {
        for (const a of phpMade.password_get_info) expect(isHashed(a.hash)).toBe(a.algoName !== 'unknown');
    });

    it('enforces hashing.bcrypt.limit when set', () => {
        setConfig({ 'hashing.bcrypt.limit': 8 });
        expect(() => makeSync('123456789', { rounds: 4 })).toThrow('Value is too long to hash. Value must be less than 8 bytes.');
    });
});
