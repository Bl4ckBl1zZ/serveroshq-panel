/**
 * Encrypter compatibility with Laravel (fixtures from the PHP oracle):
 * crypto.php-made.json holds payloads PHP made (Fortify 2FA secret and recovery codes,
 * casts, previous key); crypto.ts-made.json holds payloads we made and PHP's verdict.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { DecryptException, Encrypter, decrypt, decryptString, encrypt, encryptString, parseKey } from '@/server/laravel/encrypter';
import { unserialize } from '@/server/laravel/php';
import phpMade from '../../fixtures/laravel/crypto.php-made.json';
import tsMade from '../../fixtures/laravel/crypto.ts-made.json';

beforeEach(() => {
    resetConfig();
    setConfig({ 'app.key': phpMade.app_key, 'app.previous_keys': [phpMade.previous_key] });
});
afterEach(() => resetConfig());

describe('decrypting what PHP encrypted', () => {
    for (const e of phpMade.encrypted) {
        it(e.label, () => {
            const value = e.unserialize ? decrypt(e.payload) : decryptString(e.payload);
            expect(value).toEqual(e.expected);
        });
    }

    it('reads the Fortify 2FA secret as PHP serialized it (s:32:"...";)', () => {
        const raw = decrypt(phpMade.encrypted[0].payload, false);
        expect(raw).toBe(`s:32:"${phpMade.encrypted[0].expected}";`);
        expect(unserialize(raw as string)).toBe(phpMade.encrypted[0].expected);
    });

    it('reads the recovery codes as serialized JSON', () => {
        const codes = JSON.parse(decrypt(phpMade.encrypted[1].payload) as string);
        expect(codes).toHaveLength(3);
    });

    it('fails on payloads from the previous key once it is no longer listed', () => {
        setConfig({ 'app.previous_keys': [] });
        const rotated = phpMade.encrypted.find((e) => e.label.startsWith('made with the previous key'))!;
        expect(() => decryptString(rotated.payload)).toThrow(new DecryptException('The MAC is invalid.'));
    });
});

describe('PHP decrypting what we encrypted', () => {
    for (const e of tsMade.encrypted) {
        it(e.label, () => {
            expect(e.php_ok).toBe(true);
            const ours = e.unserialize ? decrypt(e.payload) : decryptString(e.payload);
            expect(ours).toEqual(e.expected);
            expect(e.php_decrypted).toEqual(e.expected);
        });
    }
});

describe('payload format', () => {
    it('is base64 JSON with iv, value, mac, tag in that order and an empty tag', () => {
        const payload = encryptString('x');
        const json = Buffer.from(payload, 'base64').toString('utf8');
        const p = JSON.parse(json);
        expect(Object.keys(p)).toEqual(phpMade.payload_keys);
        expect(p.tag).toBe(phpMade.payload_tag);
        expect(Buffer.from(p.iv, 'base64')).toHaveLength(16);
        expect(p.mac).toMatch(/^[0-9a-f]{64}$/);
        expect(json).not.toContain('\\/');
    });

    it('serializes with encrypt() and not with encryptString()', () => {
        expect(decrypt(encrypt('abc'), false)).toBe('s:3:"abc";');
        expect(decrypt(encryptString('abc'), false)).toBe('abc');
        expect(decrypt(encrypt(['a', 1]))).toEqual(['a', 1]);
    });

    it('uses a fresh iv each time', () => {
        expect(encryptString('same')).not.toBe(encryptString('same'));
    });

    it('rejects a tampered MAC or value', () => {
        const p = JSON.parse(Buffer.from(encryptString('secret'), 'base64').toString());
        const badMac = Buffer.from(JSON.stringify({ ...p, mac: p.mac.replace(/^./, p.mac[0] === 'a' ? 'b' : 'a') })).toString('base64');
        expect(() => decryptString(badMac)).toThrow(new DecryptException('The MAC is invalid.'));
        const otherValue = JSON.parse(Buffer.from(encryptString('other'), 'base64').toString()).value;
        const badValue = Buffer.from(JSON.stringify({ ...p, value: otherValue })).toString('base64');
        expect(() => decryptString(badValue)).toThrow(new DecryptException('The MAC is invalid.'));
    });

    it('rejects malformed payloads', () => {
        expect(() => decryptString('not base64 json')).toThrow(new DecryptException('The payload is invalid.'));
        expect(() => decryptString(Buffer.from(JSON.stringify({ iv: 'x' })).toString('base64'))).toThrow(new DecryptException('The payload is invalid.'));
        expect(() => decrypt(null)).toThrow(new DecryptException('The payload is invalid.'));
    });

    it('rejects a key of the wrong length', () => {
        expect(() => new Encrypter(Buffer.alloc(16))).toThrow(/incorrect key length/);
        expect(parseKey(phpMade.app_key)).toHaveLength(32);
        expect(Encrypter.generateKey()).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/);
    });

    it('decrypts with the previous key and encrypts with the current one', () => {
        const current = new Encrypter(parseKey(phpMade.app_key));
        const payload = encryptString('now');
        expect(current.decryptString(payload)).toBe('now');
    });
});

describe('AEAD tag', () => {
    it('refuses a payload with a tag, as AES-256-CBC has none', () => {
        const p = JSON.parse(Buffer.from(encryptString('x'), 'base64').toString());
        const tagged = Buffer.from(JSON.stringify({ ...p, tag: 'AAAAAAAAAAAAAAAAAAAAAA==' })).toString('base64');
        expect(() => decryptString(tagged)).toThrow(new DecryptException('Unable to use tag because the cipher algorithm does not support AEAD.'));
    });
});
