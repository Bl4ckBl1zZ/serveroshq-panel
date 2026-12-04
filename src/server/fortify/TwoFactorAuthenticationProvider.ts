/**
 * Laravel\Fortify\TwoFactorAuthenticationProvider on PragmaRX\Google2FA\Google2FA
 * (vendor/pragmarx/google2fa/src): TOTP with HMAC-SHA1, 6 digits, 30 s, window 1,
 * base32 secrets checked like Google2FA (valid characters, power-of-two length,
 * at least 16 characters). Codes and errors match the oracle
 * (tests/fixtures/fortify/google2fa.json).
 *
 * Resolve it from the container under the PHP interface name, so tests can swap a fake:
 *
 *   await twoFactorProvider().verify(secret, code);
 *   app.instance(TWO_FACTOR_PROVIDER, { verify: (s, c) => c === '123456', generateSecretKey: () => 'secret', qrCodeUrl: () => 'otpauth://totp/test' });
 *
 * Time: Google2FA reads PHP's time(), which Laravel's travelTo doesn't move, so this
 * reads the real clock (Date.now()), not the test clock.
 */
import crypto from 'node:crypto';
import { app } from '@/server/laravel/container';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { hashEquals } from '@/server/laravel/hmac';

/** Laravel\Fortify\Contracts\TwoFactorAuthenticationProvider. */
export const TWO_FACTOR_PROVIDER = 'Laravel\\Fortify\\Contracts\\TwoFactorAuthenticationProvider';

export interface TwoFactorAuthenticationProviderContract {
    generateSecretKey(secretLength?: number): string;
    qrCodeUrl(companyName: string, companyEmail: string, secret: string): string;
    verify(secret: string, code: string): boolean | Promise<boolean>;
}

class Google2FAException extends Error {
    constructor(message: string) {
        super(message);
        this.name = new.target.name;
    }
}
export class SecretKeyTooShortException extends Google2FAException {
    constructor() {
        super('Secret key is too short. Must be at least 16 base32 characters');
    }
}
export class IncompatibleWithGoogleAuthenticatorException extends Google2FAException {
    constructor() {
        super('This secret key is not compatible with Google Authenticator.');
    }
}
export class InvalidCharactersException extends Google2FAException {
    constructor() {
        super('Invalid characters in the base32 string.');
    }
}

const VALID_FOR_B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const VALID_FOR_B32_SCRAMBLED = '234567QWERTYUIOPASDFGHJKLZXCVBNM';

/** rawurlencode(). */
function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** PragmaRX\Google2FA\Google2FA. */
export class Google2FA {
    protected algorithm = 'sha1';
    protected oneTimePasswordLength = 6;
    protected keyRegeneration = 30;
    protected window = 1;
    protected enforceGoogleAuthenticatorCompatibility = true;

    generateSecretKey(length = 32, prefix = ''): string {
        let secret = prefix ? this.toBase32(prefix) : '';
        for (let i = 0; i < length; i++) secret += VALID_FOR_B32_SCRAMBLED[crypto.randomInt(0, 32)];
        this.validateSecret(secret);
        return secret;
    }

    getAlgorithm(): string {
        return this.algorithm;
    }

    getOneTimePasswordLength(): number {
        return this.oneTimePasswordLength;
    }

    getKeyRegeneration(): number {
        return this.keyRegeneration;
    }

    /** (int) (time() / keyRegeneration), on the real clock like PHP's time(). */
    getTimestamp(): number {
        return Math.floor(Math.floor(Date.now() / 1000) / this.keyRegeneration);
    }

    getWindow(window: number | null = null): number {
        return window ?? this.window;
    }

    setWindow(window: number): void {
        this.window = window;
    }

    getCurrentOtp(secret: string): string {
        return this.oathTotp(secret, this.getTimestamp());
    }

    getQRCodeUrl(company: string, holder: string, secret: string): string {
        return (
            'otpauth://totp/' +
            rawurlencode(company) +
            ':' +
            rawurlencode(holder) +
            '?secret=' +
            secret +
            '&issuer=' +
            rawurlencode(company) +
            '&algorithm=' +
            rawurlencode(this.getAlgorithm().toUpperCase()) +
            '&digits=' +
            rawurlencode(String(this.getOneTimePasswordLength())) +
            '&period=' +
            rawurlencode(String(this.keyRegeneration))
        );
    }

    oathTotp(secret: string, counter: number): string {
        if (Buffer.byteLength(secret) < 8) throw new SecretKeyTooShortException();
        const key = this.base32Decode(secret);
        return this.oathTruncate(this.generateHotp(key, counter)).padStart(this.oneTimePasswordLength, '0');
    }

    /** hash_hmac(algo, pack('N*', 0, counter), secret, true): four zero bytes, then the low 32 bits. */
    protected generateHotp(secret: Buffer, counter: number): Buffer {
        const message = Buffer.alloc(8);
        message.writeUInt32BE(counter >>> 0, 4);
        return crypto.createHmac(this.algorithm, secret).update(message).digest();
    }

    oathTruncate(hash: Buffer): string {
        const offset = hash[hash.length - 1] & 0xf;
        const temp = hash.readUInt32BE(offset) & 0x7fffffff;
        return String(temp).slice(-this.oneTimePasswordLength);
    }

    verifyKey(secret: string, key: string, window: number | null = null, timestamp: number | null = null, oldTimestamp: number | null = null): boolean | number {
        const ts = timestamp === null ? this.getTimestamp() : Math.trunc(timestamp);
        const w = this.getWindow(window);
        let start = oldTimestamp === null ? ts - w : Math.max(ts - w, oldTimestamp + 1);
        for (; start <= ts + w; start++) {
            if (hashEquals(this.oathTotp(secret, start), String(key))) return oldTimestamp === null ? true : start;
        }
        return false;
    }

    verifyKeyNewer(secret: string, key: string, oldTimestamp: number | null, window: number | null = null, timestamp: number | null = null): boolean | number {
        return this.verifyKey(secret, key, window, timestamp, oldTimestamp);
    }

    toBase32(value: string): string {
        const bytes = Buffer.from(value);
        let bits = 0;
        let acc = 0;
        let out = '';
        for (const byte of bytes) {
            acc = (acc << 8) | byte;
            bits += 8;
            while (bits >= 5) {
                out += VALID_FOR_B32[(acc >>> (bits - 5)) & 31];
                bits -= 5;
            }
        }
        if (bits > 0) out += VALID_FOR_B32[(acc << (5 - bits)) & 31];
        return out;
    }

    /** strtoupper, validate, then ParagonIE Base32::decodeUpper. */
    base32Decode(b32: string): Buffer {
        const upper = b32.toUpperCase();
        this.validateSecret(upper);
        const bytes: number[] = [];
        let bits = 0;
        let acc = 0;
        for (const ch of upper.replace(/=+$/, '')) {
            acc = ((acc << 5) | VALID_FOR_B32.indexOf(ch)) & 0xffff;
            bits += 5;
            if (bits >= 8) {
                bytes.push((acc >>> (bits - 8)) & 0xff);
                bits -= 8;
            }
        }
        return Buffer.from(bytes);
    }

    protected validateSecret(b32: string): void {
        if (b32.replace(new RegExp(`[^${VALID_FOR_B32}]`, 'g'), '') !== b32) throw new InvalidCharactersException();
        const length = Buffer.byteLength(b32);
        if (this.enforceGoogleAuthenticatorCompatibility && (length & (length - 1)) !== 0) throw new IncompatibleWithGoogleAuthenticatorException();
        if (length * 8 < 128) throw new SecretKeyTooShortException();
    }
}

/** Laravel\Fortify\TwoFactorAuthenticationProvider. */
export class TwoFactorAuthenticationProvider implements TwoFactorAuthenticationProviderContract {
    static phpClass = 'Laravel\\Fortify\\TwoFactorAuthenticationProvider';

    constructor(
        protected engine: Google2FA,
        protected cache: typeof Cache | null = null,
    ) {}

    generateSecretKey(secretLength = 16): string {
        return this.engine.generateSecretKey(secretLength);
    }

    qrCodeUrl(companyName: string, companyEmail: string, secret: string): string {
        return this.engine.getQRCodeUrl(companyName, companyEmail, secret);
    }

    async verify(secret: string, code: string): Promise<boolean> {
        const customWindow = config('fortify-options.two-factor-authentication.window');
        if (typeof customWindow === 'number' && Number.isInteger(customWindow)) this.engine.setWindow(customWindow);

        const key = 'fortify.2fa_codes.' + crypto.createHash('md5').update(String(code)).digest('hex');
        const cached = this.cache ? await this.cache.get(key) : null;
        let timestamp = this.engine.verifyKeyNewer(secret, code, cached == null ? null : Number(cached));

        if (timestamp !== false) {
            if (timestamp === true) timestamp = this.engine.getTimestamp();
            await this.cache?.put(key, timestamp, (this.engine.getWindow() || 1) * 60);
            return true;
        }
        return false;
    }
}

/** app(TwoFactorAuthenticationProvider::class): the singleton FortifyServiceProvider registers. */
export function twoFactorProvider(): TwoFactorAuthenticationProviderContract {
    return app.make<TwoFactorAuthenticationProviderContract>(TWO_FACTOR_PROVIDER, () => new TwoFactorAuthenticationProvider(new Google2FA(), Cache));
}
