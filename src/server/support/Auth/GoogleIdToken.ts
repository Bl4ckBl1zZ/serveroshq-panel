/**
 * App\Support\Auth\GoogleIdToken (app/Support/Auth/GoogleIdToken.php): the claims of a
 * Google Identity (One Tap / button) ID token, or null. RS256 against Google's JWKS
 * (cached for an hour, fetched again once when the token's key isn't in it), with
 * `aud` = services.google.client_id and a Google `iss`.
 *
 *   const claims = await googleIdToken().claims(credential);
 */
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Http } from '@/server/httpClient';
import { report } from '@/server/log';
import { Jwt, urlsafeB64Decode } from './Jwt';

type Bag = Record<string, unknown>;

export class GoogleIdToken {
    static phpClass = 'App\\Support\\Auth\\GoogleIdToken';

    private static readonly KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
    private static readonly CACHE_KEY = 'google.id_token.keys';
    private static readonly REFRESH_KEY = 'google.id_token.refreshed';
    private static readonly ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

    async claims(token: string): Promise<Bag | null> {
        const audience = String(config('services.google.client_id') ?? '');
        const keyId = this.keyId(token);
        if (audience === '' || keyId === null) return null;

        let keys = await this.keys();
        // An unknown key fetches the keys again at most once a minute, so made-up tokens can't make every request fetch them.
        if (!this.has(keys, keyId) && (await Cache.add(GoogleIdToken.REFRESH_KEY, true, now().addMinute()))) keys = await this.keys(true);
        if (!this.has(keys, keyId)) return null;

        let claims: Bag;
        try {
            claims = Jwt.decode(token, Jwt.parseKeySet({ keys }, 'RS256'));
        } catch {
            return null;
        }

        if (
            (claims.aud ?? null) !== audience ||
            !GoogleIdToken.ISSUERS.includes(claims.iss as string) ||
            typeof claims.sub !== 'string' ||
            claims.sub === '' ||
            typeof claims.email !== 'string' ||
            claims.email === ''
        ) {
            return null;
        }

        return claims;
    }

    private keyId(token: string): string | null {
        const parts = token.split('.');
        if (parts.length !== 3) return null;

        let header: unknown;
        try {
            header = JSON.parse(urlsafeB64Decode(parts[0]).toString('utf8'));
        } catch {
            return null;
        }
        const head = header !== null && typeof header === 'object' && !Array.isArray(header) ? (header as Bag) : null;
        const keyId = head ? (head.kid ?? null) : null;

        return typeof keyId === 'string' && keyId !== '' && head?.alg === 'RS256' ? keyId : null;
    }

    private has(keys: Bag[], keyId: string): boolean {
        return keys.some((key) => (key.kid ?? null) === keyId);
    }

    private async keys(fresh = false): Promise<Bag[]> {
        if (fresh) await Cache.forget(GoogleIdToken.CACHE_KEY);

        const cached = await Cache.get(GoogleIdToken.CACHE_KEY);
        if (cached !== null && typeof cached === 'object' && Object.keys(cached).length > 0) return Object.values(cached as Bag) as Bag[];

        let keys: unknown;
        try {
            keys = (await Http.timeout(5).acceptJson().get(GoogleIdToken.KEYS_URL)).throw().json('keys');
        } catch (e) {
            report(e);
            return [];
        }

        if (keys === null || typeof keys !== 'object' || Object.keys(keys).length === 0) return [];

        const list = Object.values(keys as Bag).filter((key): key is Bag => key !== null && typeof key === 'object');
        await Cache.put(GoogleIdToken.CACHE_KEY, list, now().addHour());

        return list;
    }
}

/** app(GoogleIdToken::class). */
export function googleIdToken(): GoogleIdToken {
    return app.make<GoogleIdToken>(GoogleIdToken.phpClass, () => new GoogleIdToken());
}
