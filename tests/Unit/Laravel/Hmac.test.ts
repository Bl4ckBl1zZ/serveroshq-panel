/**
 * hash()/hash_hmac() and the APP_KEY-derived values (oracle fixtures): cookie value
 * prefix (decoded key), passkey user handle and session id display (literal key).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { appKeyBytes, appKeyRaw, cookieValuePrefix, hash, hashEquals, hashHmac, md5, passkeyUserHandle, sha1, sha256, validateCookieValuePrefix } from '@/server/laravel/hmac';
import phpMade from '../../fixtures/laravel/crypto.php-made.json';

beforeEach(() => {
    resetConfig();
    setConfig({ 'app.key': phpMade.app_key, 'app.previous_keys': [], 'passkeys.user_handle_secret': phpMade.app_key });
});
afterEach(() => resetConfig());

describe('hash_hmac', () => {
    for (const h of phpMade.hash_hmac) {
        it(`${h.algo}(${JSON.stringify(h.data)})`, () => {
            const key = Buffer.from(h.key_b64, 'base64');
            expect(hashHmac(h.algo, h.data, key)).toBe(h.hex);
            expect(hashHmac(h.algo, h.data, key, true).toString('base64')).toBe(h.binary_b64);
        });
    }
});

describe('hash', () => {
    for (const h of phpMade.hash) {
        it(`${h.algo}(${JSON.stringify(h.data)})`, () => {
            expect(hash(h.algo, h.data)).toBe(h.hex);
        });
    }

    it('has sha256/sha1/md5 shorthands', () => {
        expect(sha256('sos_abc')).toBe(phpMade.hash[0].hex);
        expect(sha1('abc')).toBe(phpMade.hash[1].hex);
        expect(md5('Grüße')).toBe(phpMade.hash[2].hex);
    });
});

describe('APP_KEY forms', () => {
    it('appKeyRaw is the literal and appKeyBytes the decoded key', () => {
        expect(appKeyRaw()).toBe(phpMade.app_key);
        expect(appKeyBytes()).toEqual(Buffer.from(phpMade.app_key.slice(7), 'base64'));
    });

    it('the session id display uses the literal key', () => {
        for (const s of phpMade.session_id_display) expect(hashHmac('sha256', s.id, appKeyRaw()).slice(0, 32)).toBe(s.shown);
    });
});

describe('cookie value prefix', () => {
    for (const c of phpMade.cookie_value_prefix) {
        it(c.name, () => {
            expect(cookieValuePrefix(c.name)).toBe(c.prefix);
            expect(validateCookieValuePrefix(c.name, c.prefix + 'value')).toBe('value');
            expect(validateCookieValuePrefix(c.name, 'x'.repeat(41) + 'value')).toBeNull();
        });
    }

    it('accepts a prefix made with a previous key', () => {
        const old = Buffer.from(phpMade.previous_key.slice(7), 'base64');
        setConfig({ 'app.previous_keys': [phpMade.previous_key] });
        expect(validateCookieValuePrefix('serveros-session', cookieValuePrefix('serveros-session', old) + 'v')).toBe('v');
    });
});

describe('passkey user handle', () => {
    for (const p of phpMade.passkey_user_handle) {
        it(`user ${p.id} with ${p.secret === phpMade.app_key ? 'APP_KEY' : 'a pinned secret'}`, () => {
            setConfig({ 'passkeys.user_handle_secret': p.secret });
            expect(passkeyUserHandle(p.id).toString('base64')).toBe(p.handle_b64);
        });
    }
});

describe('hash_equals', () => {
    it('compares in constant time and handles length mismatches', () => {
        expect(hashEquals('abc', 'abc')).toBe(true);
        expect(hashEquals('abc', 'abd')).toBe(false);
        expect(hashEquals('abc', 'abcd')).toBe(false);
        expect(hashEquals(Buffer.from('x'), 'x')).toBe(true);
    });
});
