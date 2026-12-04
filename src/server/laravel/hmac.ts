/**
 * PHP's hash()/hash_hmac()/hash_equals() and the APP_KEY-derived values Laravel
 * computes with them.
 *
 * APP_KEY is used in two forms (port/FACTS.md §2), and mixing them breaks existing data:
 *   appKeyRaw()   the literal 'base64:...' string from config('app.key'): signed URLs,
 *                 every app-level hash_hmac(..., config('app.key')), the passkey user handle.
 *   appKeyBytes() the decoded 32 bytes: the encrypter, the cookie value prefix,
 *                 the password-reset token HMAC.
 *
 *   hashHmac('sha256', 'users|1', appKeyRaw())            // hex, like hash_hmac()
 *   hashHmac('sha256', 'users|1', appKeyRaw(), true)      // Buffer, like binary: true
 *   sha256(token)                                         // hash('sha256', $token)
 *   cookieValuePrefix('serveros-session')                 // CookieValuePrefix::create()
 *   passkeyUserHandle(user.id)                            // PasskeyAuthenticatable
 */
import crypto from 'node:crypto';
import { config } from './config';
import { parseKey } from './encrypter';

export type Bytes = string | Buffer;

/** hash_hmac($algo, $data, $key): lowercase hex. */
export function hashHmac(algo: string, data: Bytes, key: Bytes, binary?: false): string;
/** hash_hmac($algo, $data, $key, true): the raw bytes. */
export function hashHmac(algo: string, data: Bytes, key: Bytes, binary: true): Buffer;
export function hashHmac(algo: string, data: Bytes, key: Bytes, binary = false): string | Buffer {
    const mac = crypto.createHmac(algo, key).update(data);
    return binary ? mac.digest() : mac.digest('hex');
}

/** hash($algo, $data): lowercase hex. */
export function hash(algo: string, data: Bytes, binary?: false): string;
/** hash($algo, $data, true): the raw bytes. */
export function hash(algo: string, data: Bytes, binary: true): Buffer;
export function hash(algo: string, data: Bytes, binary = false): string | Buffer {
    const h = crypto.createHash(algo).update(data);
    return binary ? h.digest() : h.digest('hex');
}

export function sha256(data: Bytes): string {
    return hash('sha256', data);
}

export function sha1(data: Bytes): string {
    return hash('sha1', data);
}

export function md5(data: Bytes): string {
    return hash('md5', data);
}

/** hash_equals($known, $user): constant time; false when the lengths differ. */
export function hashEquals(known: Bytes, user: Bytes): boolean {
    const a = Buffer.isBuffer(known) ? known : Buffer.from(known, 'utf8');
    const b = Buffer.isBuffer(user) ? user : Buffer.from(user, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** config('app.key') as written: 'base64:...'. '' when unset (PHP's null key). */
export function appKeyRaw(): string {
    const key = config<string | null>('app.key', null);
    return key === null || key === undefined ? '' : String(key);
}

/** APP_KEY decoded (EncryptionServiceProvider::parseKey). */
export function appKeyBytes(): Buffer {
    const key = appKeyRaw();
    if (key === '') throw new Error('No application encryption key has been specified.');
    return parseKey(key);
}

/** config('app.previous_keys') as written. */
export function previousKeysRaw(): string[] {
    return config<string[]>('app.previous_keys', []) ?? [];
}

export function previousKeysBytes(): Buffer[] {
    return previousKeysRaw().map(parseKey);
}

/** Illuminate\Cookie\CookieValuePrefix::create(): hash_hmac('sha1', $name.'v2', $key).'|'. */
export function cookieValuePrefix(cookieName: string, key: Buffer = appKeyBytes()): string {
    return hashHmac('sha1', cookieName + 'v2', key) + '|';
}

/** CookieValuePrefix::remove(): drops the 41-character prefix. */
export function removeCookieValuePrefix(cookieValue: string): string {
    return cookieValue.slice(41);
}

/**
 * CookieValuePrefix::validate(): the value without its prefix when it carries the
 * prefix for one of the keys (current, then previous), else null.
 */
export function validateCookieValuePrefix(cookieName: string, cookieValue: string, keys: Buffer[] = [appKeyBytes(), ...previousKeysBytes()]): string | null {
    for (const key of keys) {
        if (cookieValue.startsWith(cookieValuePrefix(cookieName, key))) return removeCookieValuePrefix(cookieValue);
    }
    return null;
}

/**
 * The WebAuthn user handle (laravel/passkeys PasskeyAuthenticatable::getPasskeyUserHandle):
 * hash_hmac('sha256', '<table>|<id>', config('passkeys.user_handle_secret'), binary).
 * The secret is PASSKEYS_USER_HANDLE_SECRET, else the APP_KEY literal.
 */
export function passkeyUserHandle(userId: number | string, table = 'users'): Buffer {
    const secret = config<string | null>('passkeys.user_handle_secret', null) ?? config<string | null>('fortify.passkeys.user_handle_secret', null) ?? appKeyRaw();
    return hashHmac('sha256', `${table}|${userId}`, String(secret), true);
}
