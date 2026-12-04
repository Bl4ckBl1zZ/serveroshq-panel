/**
 * Signed URLs against Laravel (tests/fixtures/laravel/signed_urls.json, made by
 * port/scripts/fixtures/signed_urls.php with Carbon::setTestNow): generated URLs are
 * byte-identical, and validation gives the same verdicts on the same URLs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { travelBack, travelTo } from '@/server/laravel/clock';
import { flushRouteCache } from '@/server/http/router';
import { InvalidSignatureException, URL, hasCorrectSignature, signatureHasNotExpired, signedRoute, temporarySignedRoute, validateSignature } from '@/server/laravel/url';
import fixture from '../../fixtures/laravel/signed_urls.json';

type Check = { url: string; absolute: boolean; ignore: string[]; correct: boolean; not_expired: boolean; valid: boolean };

beforeEach(() => {
    resetConfig();
    setConfig({
        'app.key': fixture.env.APP_KEY,
        'app.url': fixture.env.APP_URL,
        'app.domain': 'serveros.test',
        'app.previous_keys': fixture.env.APP_PREVIOUS_KEYS!.split(','),
        'serveros.edition': 'self-hosted',
        'serveros.dashboard_domain': null,
    });
    flushRouteCache();
    travelTo(fixture.now);
});
afterEach(() => {
    travelBack();
    resetConfig();
    flushRouteCache();
});

const toArgs = (args: unknown[]) => args as [string, never, never, never];

describe('generating signed URLs like Laravel', () => {
    for (const g of fixture.generated) {
        it(g.label, () => {
            const url = g.method === 'temporarySignedRoute' ? temporarySignedRoute(...toArgs(g.args)) : signedRoute(...toArgs(g.args));
            expect(url).toBe(g.url);
        });
    }

    it('accepts a Date expiration (now()->addMinutes(60))', () => {
        const at = new Date(Date.parse(fixture.now) + 3600_000);
        expect(URL.temporarySignedRoute('verification.verify', at, fixture.generated[0].args[2])).toBe(fixture.generated[0].url);
    });

    it('refuses the reserved parameters', () => {
        expect(() => signedRoute('unsubscribe', { signature: 'x' })).toThrow('"Signature" is a reserved parameter when generating signed routes. Please rename your route parameter.');
        expect(() => signedRoute('unsubscribe', { expires: 1 })).toThrow('"Expires" is a reserved parameter when generating signed routes. Please rename your route parameter.');
    });
});

function verdicts(c: Check) {
    return {
        correct: hasCorrectSignature(c.url, c.absolute, c.ignore),
        not_expired: signatureHasNotExpired(c.url),
        valid: URL.hasValidSignature(c.url, c.absolute, c.ignore),
    };
}

describe('validating signatures like Laravel', () => {
    for (const c of fixture.validations as Check[]) {
        it(`${c.valid ? 'accepts' : 'rejects'} ${c.url}${c.absolute ? '' : ' (relative)'}${c.ignore.length ? ' ignoring ' + c.ignore.join(',') : ''}`, () => {
            expect(verdicts(c)).toEqual({ correct: c.correct, not_expired: c.not_expired, valid: c.valid });
        });
    }

    it('accepts a link signed with a previous key, until that key is dropped', () => {
        expect(URL.hasValidSignature(fixture.old_key_link)).toBe(true);
        setConfig({ 'app.previous_keys': [] });
        expect(URL.hasValidSignature(fixture.old_key_link)).toBe(false);
    });

    it('takes a request with a url', () => {
        expect(URL.hasValidSignature({ url: new globalThis.URL(fixture.generated[2].url) })).toBe(true);
    });
});

describe('expiry', () => {
    it('one second past expires, the link is expired', () => {
        travelTo(Date.parse(fixture.now) + 3601_000);
        for (const c of fixture.after_3601s as Check[]) expect(verdicts(c)).toEqual({ correct: c.correct, not_expired: c.not_expired, valid: c.valid });
    });

    it('at the expires second itself, the link still works', () => {
        travelTo(Date.parse(fixture.now) + 3600_000);
        for (const c of fixture.at_3600s as Check[]) expect(verdicts(c)).toEqual({ correct: c.correct, not_expired: c.not_expired, valid: c.valid });
    });
});

describe('the signed middleware', () => {
    it('passes a valid link and throws a 403 for an invalid one', () => {
        expect(() => validateSignature(fixture.generated[2].url)).not.toThrow();
        expect(() => validateSignature(fixture.generated[2].url + '&utm_source=x')).toThrow(InvalidSignatureException);
        expect(() => validateSignature(fixture.generated[2].url + '&utm_source=x', 'utm_source')).not.toThrow();
        const relative = fixture.generated.find((g) => g.label === 'unsubscribe, relative')!.url;
        expect(() => validateSignature('https://elsewhere.test' + relative, 'relative')).not.toThrow();
        try {
            validateSignature('https://serveros.test/unsubscribe?signature=x');
        } catch (e) {
            expect((e as InvalidSignatureException).status).toBe(403);
            expect((e as Error).message).toBe('Invalid signature.');
        }
    });
});

describe('forceRootUrl', () => {
    it('signs on the forced root, whatever the request root', () => {
        const g = fixture.generated[0];
        setConfig({ 'app.url': 'https://elsewhere.test' });
        const url = temporarySignedRoute('verification.verify', 3600, g.args[2], true, fixture.env.APP_URL);
        expect(url).toBe(g.url);
    });
});
