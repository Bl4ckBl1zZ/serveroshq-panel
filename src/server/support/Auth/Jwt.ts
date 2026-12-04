/**
 * The part of firebase/php-jwt (vendor/firebase/php-jwt/src/{JWT,JWK}.php) the app uses:
 * `JWT::decode($token, JWK::parseKeySet($jwks, $defaultAlg))` for RS256 tokens, with
 * node:crypto. Same checks and order: segments, JSON header and object payload, numeric
 * iat/nbf/exp, alg, kid lookup, key alg, signature, nbf, iat, exp (leeway 0, PHP's
 * time(), so Carbon test time doesn't apply, as in PHP).
 *
 *   const claims = Jwt.decode(token, Jwt.parseKeySet({ keys }, 'RS256')); // throws on any failure
 */
import crypto from 'node:crypto';

export class JwtException extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UnexpectedValueException';
    }
}

/** Firebase\JWT\Key. */
export interface JwtKey {
    material: crypto.KeyObject;
    algorithm: string;
}

/** Algorithms php-jwt supports (JWT::$supported_algs); only RS256 is verified here. */
const SUPPORTED = new Set(['ES384', 'ES256', 'ES256K', 'HS256', 'HS384', 'HS512', 'RS256', 'RS384', 'RS512', 'EdDSA']);

/** JWT::urlsafeB64Decode. */
export function urlsafeB64Decode(input: string): Buffer {
    return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** JWT::urlsafeB64Encode. */
export function urlsafeB64Encode(input: Buffer | string): string {
    return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function jsonDecode(raw: Buffer): unknown {
    try {
        return JSON.parse(raw.toString('utf8'));
    } catch {
        throw new JwtException('Syntax error, malformed JSON');
    }
}

function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    return typeof value === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);
}

function isSet(value: unknown): boolean {
    return value !== undefined && value !== null;
}

export const Jwt = {
    /**
     * JWK::parseKey: an RSA public key. Other key types (EC, OKP) aren't ported and give
     * null, so a key set skips them (PHP would parse them; Google only publishes RSA keys).
     */
    parseKey(jwk: Record<string, unknown>, defaultAlg: string | null = null): JwtKey | null {
        if (Object.keys(jwk).length === 0) throw new JwtException('JWK must not be empty');
        if (!isSet(jwk.kty)) throw new JwtException('JWK must contain a "kty" parameter');
        let alg = jwk.alg;
        if (!isSet(alg)) {
            if (defaultAlg === null) throw new JwtException('JWK must contain an "alg" parameter');
            alg = defaultAlg;
        }
        if (jwk.kty !== 'RSA') return null;
        if (jwk.d) throw new JwtException('RSA private keys are not supported');
        if (!isSet(jwk.n) || !isSet(jwk.e)) throw new JwtException('RSA keys must contain values for both "n" and "e"');
        try {
            const material = crypto.createPublicKey({ key: { kty: 'RSA', n: String(jwk.n), e: String(jwk.e) }, format: 'jwk' });
            return { material, algorithm: String(alg) };
        } catch (e) {
            throw new JwtException(`OpenSSL error: ${(e as Error).message}`);
        }
    },

    /** JWK::parseKeySet: kid => key (a key without kid is listed under its index). */
    parseKeySet(jwks: Record<string, unknown>, defaultAlg: string | null = null): Map<string, JwtKey> {
        const keys = new Map<string, JwtKey>();
        if (!isSet(jwks.keys)) throw new JwtException('"keys" member must exist in the JWK Set');
        const list = jwks.keys;
        if (typeof list !== 'object' || list === null || Object.keys(list).length === 0) throw new JwtException('JWK Set did not contain any keys');
        for (const [index, value] of Object.entries(list as Record<string, Record<string, unknown>>)) {
            const kid = isSet(value?.kid) ? String(value.kid) : index;
            const key = Jwt.parseKey(value ?? {}, defaultAlg);
            if (key !== null) keys.set(kid, key);
        }
        if (keys.size === 0) throw new JwtException('No supported algorithms found in JWK Set');
        return keys;
    },

    /** JWT::decode with a key set: the claims, or a thrown error. */
    decode(jwt: string, keySet: Map<string, JwtKey>, timestamp: number = Math.floor(Date.now() / 1000)): Record<string, unknown> {
        if (keySet.size === 0) throw new JwtException('Key may not be empty');
        const tks = jwt.split('.');
        if (tks.length !== 3) throw new JwtException('Wrong number of segments');
        const [headb64, bodyb64, cryptob64] = tks;
        const header = jsonDecode(urlsafeB64Decode(headb64));
        if (header === null) throw new JwtException('Invalid header encoding');
        const payload = jsonDecode(urlsafeB64Decode(bodyb64));
        if (payload === null) throw new JwtException('Invalid claims encoding');
        if (typeof payload !== 'object' || (Array.isArray(payload) && payload.length > 0)) throw new JwtException('Payload must be a JSON object');
        const claims = (Array.isArray(payload) ? {} : payload) as Record<string, unknown>;
        for (const claim of ['iat', 'nbf', 'exp']) {
            if (isSet(claims[claim]) && !isNumeric(claims[claim])) throw new JwtException(`Payload ${claim} must be a number`);
        }

        const sig = urlsafeB64Decode(cryptob64);
        const head = (typeof header === 'object' && header !== null ? header : {}) as Record<string, unknown>;
        if (!head.alg) throw new JwtException('Empty algorithm');
        if (!SUPPORTED.has(String(head.alg))) throw new JwtException('Algorithm not supported');

        const kid = Object.prototype.hasOwnProperty.call(head, 'kid') ? head.kid : null;
        if (kid === null || kid === undefined || kid === '') throw new JwtException('"kid" empty, unable to lookup correct key');
        const key = keySet.get(String(kid));
        if (!key) throw new JwtException('"kid" invalid, unable to lookup correct key');
        if (key.algorithm !== head.alg) throw new JwtException('Incorrect key for this algorithm');
        if (head.alg !== 'RS256') throw new JwtException(`Not ported: JWT alg ${String(head.alg)}`);

        const ok = crypto.verify('sha256', Buffer.from(`${headb64}.${bodyb64}`), key.material, sig);
        if (!ok) throw new JwtException('Signature verification failed');

        if (isSet(claims.nbf) && Math.floor(Number(claims.nbf)) > timestamp) throw new JwtException('Cannot handle token with nbf prior to now');
        if (!isSet(claims.nbf) && isSet(claims.iat) && Math.floor(Number(claims.iat)) > timestamp) throw new JwtException('Cannot handle token with iat prior to now');
        if (isSet(claims.exp) && timestamp >= Number(claims.exp)) throw new JwtException('Expired token');

        return claims;
    },
};
