/**
 * Illuminate\Encryption\Encrypter, AES-256-CBC with an HMAC-SHA256 MAC.
 *
 * Payload: base64(json{iv, value, mac, tag:""}) where `value` is the base64
 * output of openssl_encrypt, `mac` = hex hmac_sha256(iv_b64 . value_b64, key).
 * The key is APP_KEY decoded (`base64:` stripped). APP_PREVIOUS_KEYS are tried on decrypt.
 *
 *   encrypt(v)          // serialize()s first, like the encrypt() helper / Crypt::encrypt
 *   encryptString(v)    // no serialisation: Eloquent `encrypted` casts, OAuth state...
 */
import crypto from 'node:crypto';
import { config } from './config';
import { serialize, unserialize, type PhpValue } from './php';

export class DecryptException extends Error {}
export class EncryptException extends Error {}

/** `base64:...` -> raw bytes (EncryptionServiceProvider::parseKey). */
export function parseKey(key: string): Buffer {
    return key.startsWith('base64:') ? Buffer.from(key.slice(7), 'base64') : Buffer.from(key, 'utf8');
}

const CIPHER = 'aes-256-cbc';

export class Encrypter {
    private readonly key: Buffer;
    private readonly previousKeys: Buffer[];

    constructor(key: Buffer, previousKeys: Buffer[] = []) {
        if (key.length !== 32) throw new Error('Unsupported cipher or incorrect key length. Supported ciphers are: aes-128-cbc, aes-256-cbc, aes-128-gcm, aes-256-gcm.');
        this.key = key;
        this.previousKeys = previousKeys;
    }

    static fromConfig(): Encrypter {
        const key = config<string | null>('app.key');
        if (!key) throw new Error('No application encryption key has been specified.');
        return new Encrypter(parseKey(key), config<string[]>('app.previous_keys', []).map(parseKey));
    }

    static generateKey(): string {
        return 'base64:' + crypto.randomBytes(32).toString('base64');
    }

    getKey(): Buffer {
        return this.key;
    }

    getAllKeys(): Buffer[] {
        return [this.key, ...this.previousKeys];
    }

    encrypt(value: unknown, doSerialize = true): string {
        const plaintext = doSerialize ? serialize(value) : String(value);
        const iv = crypto.randomBytes(16);
        const cipher = crypto.createCipheriv(CIPHER, this.key, iv);
        const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
        const ivB64 = iv.toString('base64');
        const mac = hmacHex(ivB64 + encrypted, this.key);
        // JSON_UNESCAPED_SLASHES, key order iv, value, mac, tag.
        const json = JSON.stringify({ iv: ivB64, value: encrypted, mac, tag: '' });
        return Buffer.from(json, 'utf8').toString('base64');
    }

    encryptString(value: string): string {
        return this.encrypt(value, false);
    }

    decrypt(payload: unknown, doUnserialize = true): PhpValue {
        const decrypted = this.decryptRaw(payload);
        return doUnserialize ? unserialize(decrypted) : decrypted;
    }

    decryptString(payload: unknown): string {
        return this.decryptRaw(payload);
    }

    private decryptRaw(payload: unknown): string {
        const p = this.getJsonPayload(payload);
        const iv = Buffer.from(p.iv, 'base64');
        if (p.tag) throw new DecryptException('Unable to use tag because the cipher algorithm does not support AEAD.');
        const validKey = this.getAllKeys().find((key) => timingSafeEqualStr(hmacHex(p.iv + p.value, key), p.mac));
        if (!validKey) throw new DecryptException('The MAC is invalid.');
        try {
            const decipher = crypto.createDecipheriv(CIPHER, validKey, iv);
            return Buffer.concat([decipher.update(Buffer.from(p.value, 'base64')), decipher.final()]).toString('utf8');
        } catch {
            throw new DecryptException('Could not decrypt the data.');
        }
    }

    private getJsonPayload(payload: unknown): { iv: string; value: string; mac: string; tag?: string } {
        if (typeof payload !== 'string') throw new DecryptException('The payload is invalid.');
        let decoded: unknown;
        try {
            decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
        } catch {
            throw new DecryptException('The payload is invalid.');
        }
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new DecryptException('The payload is invalid.');
        const p = decoded as Record<string, unknown>;
        for (const item of ['iv', 'value', 'mac']) {
            if (typeof p[item] !== 'string') throw new DecryptException('The payload is invalid.');
        }
        if (p.tag !== undefined && p.tag !== null && typeof p.tag !== 'string') throw new DecryptException('The payload is invalid.');
        if (Buffer.from(p.iv as string, 'base64').length !== 16) throw new DecryptException('The payload is invalid.');
        return p as { iv: string; value: string; mac: string; tag?: string };
    }
}

function hmacHex(data: string, key: Buffer): string {
    return crypto.createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

let cached: { key: string | null; prev: string; enc: Encrypter } | null = null;

/** The app encrypter (Crypt facade), rebuilt if app.key / app.previous_keys change (tests). */
export function crypt(): Encrypter {
    const key = config<string | null>('app.key');
    const prev = JSON.stringify(config<string[]>('app.previous_keys', []));
    if (!cached || cached.key !== key || cached.prev !== prev) cached = { key, prev, enc: Encrypter.fromConfig() };
    return cached.enc;
}

/** encrypt() helper: serialises by default. */
export function encrypt(value: unknown, doSerialize = true): string {
    return crypt().encrypt(value, doSerialize);
}

/** decrypt() helper: unserialises by default. */
export function decrypt(payload: unknown, doUnserialize = true): PhpValue {
    return crypt().decrypt(payload, doUnserialize);
}

export function encryptString(value: string): string {
    return crypt().encryptString(value);
}

export function decryptString(payload: unknown): string {
    return crypt().decryptString(payload);
}
