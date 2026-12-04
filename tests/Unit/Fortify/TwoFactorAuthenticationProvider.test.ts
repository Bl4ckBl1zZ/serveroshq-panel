/**
 * Google2FA / Fortify's TwoFactorAuthenticationProvider against the PHP oracle
 * (tests/fixtures/fortify/google2fa.json, made with pragmarx/google2fa in the oracle).
 */
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { Google2FA, TWO_FACTOR_PROVIDER, TwoFactorAuthenticationProvider, twoFactorProvider } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { RecoveryCode } from '@/server/fortify/RecoveryCode';
import fixture from '../../fixtures/fortify/google2fa.json';

describe('Google2FA', () => {
    const engine = new Google2FA();

    it('computes the same codes as PHP', () => {
        for (const { secret, counter, code } of fixture.totp) expect(engine.oathTotp(secret, counter)).toBe(code);
    });

    it('verifies newer keys like verifyKeyNewer', () => {
        for (const c of fixture.verifyKeyNewer) expect(engine.verifyKeyNewer(c.secret, c.code, c.old, null, c.timestamp)).toBe(c.result);
    });

    it('rejects the secrets PHP rejects, with the same exception', () => {
        for (const c of fixture.errors) {
            let error: Error | null = null;
            try {
                engine.oathTotp(c.secret, 1);
            } catch (e) {
                error = e as Error;
            }
            expect(error?.name ?? null).toBe(c.error);
            if (c.error) expect(error?.message).toBe(c.message);
        }
    });

    it('builds the same otpauth URL', () => {
        for (const c of fixture.qrCodeUrl) expect(engine.getQRCodeUrl(c.company, c.holder, c.secret)).toBe(c.url);
    });

    it('generates base32 secrets of the asked length that PHP accepts', () => {
        const secret = engine.generateSecretKey(32);
        expect(secret).toMatch(/^[A-Z2-7]{32}$/);
        expect(fixture.generatedExample).toMatch(/^[A-Z2-7]{32}$/);
        expect(engine.oathTotp(secret, 1)).toMatch(/^\d{6}$/);
    });
});

describe('TwoFactorAuthenticationProvider', () => {
    it('accepts a code once, then remembers its timestamp under fortify.2fa_codes.<md5>', async () => {
        const engine = new Google2FA();
        const provider = new TwoFactorAuthenticationProvider(engine, Cache);
        const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
        const code = engine.getCurrentOtp(secret);
        const before = engine.getTimestamp();

        expect(await provider.verify(secret, code)).toBe(true);
        const cached = await Cache.get('fortify.2fa_codes.' + crypto.createHash('md5').update(code).digest('hex'));
        expect([before, before + 1]).toContain(cached);
        expect(await provider.verify(secret, code)).toBe(false);
        expect(await provider.verify(secret, '000000' === code ? '111111' : '000000')).toBe(false);
    });

    it('resolves from the container under the contract name, so tests can swap it', async () => {
        expect(twoFactorProvider()).toBeInstanceOf(TwoFactorAuthenticationProvider);
        app.instance(TWO_FACTOR_PROVIDER, { verify: () => true, generateSecretKey: () => 'secret', qrCodeUrl: () => 'otpauth://totp/test' });
        expect(twoFactorProvider().generateSecretKey()).toBe('secret');
    });

    it('makes recovery codes like Str::random(10)-Str::random(10)', () => {
        expect(RecoveryCode.generate()).toMatch(/^[A-Za-z0-9]{10}-[A-Za-z0-9]{10}$/);
    });
});
