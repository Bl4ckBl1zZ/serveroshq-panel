/**
 * App\Sso\OidcClient (app/Sso/OidcClient.php): OpenID Connect with the authorization code flow,
 * PKCE (S256), state and nonce. Discovery and the signing keys are cached on the connection for a
 * day (the keys are fetched again, at most once a minute, when a token names a key we don't
 * have). ID tokens are checked like firebase/php-jwt does (signature with a key the provider
 * lists for that algorithm, exp, nbf and iat with config('sso.leeway') seconds of leeway), then
 * iss, aud, azp and the nonce. Every request goes through SsoHttp.
 */
import crypto from 'node:crypto';
import { importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { HttpClientException, type PendingRequest, type Response } from '@/server/httpClient';
import { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SsoException } from './SsoException';
import { SsoHttp } from './SsoHttp';
import { SsoProfile } from './SsoProfile';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumeric = (value: unknown): boolean => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));

/** rawurlencode: http_build_query(..., PHP_QUERY_RFC3986). */
export function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function buildQuery(params: Record<string, string>): string {
    return Object.entries(params)
        .map(([k, v]) => `${rawurlencode(k)}=${rawurlencode(v)}`)
        .join('&');
}

function base64UrlDecode(value: string): string {
    return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

export class OidcClient {
    static phpClass = 'App\\Sso\\OidcClient';

    static readonly ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'ES256', 'ES384'];
    private static readonly CACHE_SECONDS = 86400;
    /** OAuth's token endpoint error codes (RFC 6749, 5.2): the only part of a refusal that's shown. */
    private static readonly TOKEN_ERRORS = ['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope'];
    private static readonly KEY_REFRESH_SECONDS = 60;
    private static readonly LOGOUT_TOKEN_MAX_AGE = 600;
    static readonly BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

    static instance(): OidcClient {
        return app.make<OidcClient>(OidcClient.phpClass, () => new OidcClient());
    }

    async discovery(connection: WorkspaceSsoConnection, refresh = false): Promise<Json> {
        const cached = connection.discovery;
        if (!refresh && isObject(cached) && connection.discovery_fetched_at?.gt(now().subSeconds(OidcClient.CACHE_SECONDS))) {
            return cached;
        }
        const document = await this.fetchDiscovery(String(connection.issuer ?? ''));
        connection.forceFill({ discovery: document, discovery_fetched_at: now() });
        if (connection.exists) await connection.save();
        return document;
    }

    async fetchDiscovery(issuer: string): Promise<Json> {
        const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
        const document = await this.getJson(url, 'We couldn’t read the provider’s OpenID configuration at :url.');
        const said = document.issuer;
        if (typeof said !== 'string' || said.replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) {
            throw new SsoException(
                'The provider says its issuer is something else. Check the issuer URL.',
                `Expected issuer ${issuer}, the document says ${typeof said === 'string' ? said : 'nothing'}.`,
            );
        }
        for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
            const value = document[endpoint];
            if (typeof value !== 'string' || (await SsoHttp.problemWith(value)) !== null) {
                throw new SsoException(`The provider’s OpenID configuration is missing its ${endpoint}.`);
            }
        }
        return document;
    }

    async authorizationUrl(connection: WorkspaceSsoConnection, state: string, nonce: string, verifier: string, loginHint: string | null = null, redirectUri: string | null = null): Promise<string> {
        const discovery = await this.discovery(connection);
        const endpoint = String(discovery.authorization_endpoint);
        const params: Record<string, string | null | undefined> = {
            response_type: 'code',
            client_id: connection.client_id,
            redirect_uri: redirectUri ?? connection.currentRedirectUri(),
            scope: OidcClient.scopes(connection),
            state,
            nonce,
            code_challenge: OidcClient.challenge(verifier),
            code_challenge_method: 'S256',
            login_hint: loginHint,
        };
        const query = buildQuery(Object.fromEntries(Object.entries(params).filter((e): e is [string, string] => e[1] !== null && e[1] !== undefined && e[1] !== '')));
        return endpoint + (endpoint.includes('?') ? '&' : '?') + query;
    }

    async endSessionUrl(connection: WorkspaceSsoConnection, idToken: string | null, state: string): Promise<string | null> {
        const endpoint = connection.endSessionEndpoint();
        if (endpoint === null || (await SsoHttp.problemWith(endpoint)) !== null) return null;
        const params: Record<string, string | null> = {
            id_token_hint: idToken,
            client_id: connection.client_id,
            post_logout_redirect_uri: WorkspaceSsoConnection.postLogoutRedirectUri(),
            state,
        };
        const query = buildQuery(Object.fromEntries(Object.entries(params).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '')));
        return endpoint + (endpoint.includes('?') ? '&' : '?') + query;
    }

    async verifyLogoutToken(connection: WorkspaceSsoConnection, token: string): Promise<{ sid: string | null; sub: string | null }> {
        const header = this.header(token);
        const alg = header.alg;
        if (typeof alg !== 'string' || !OidcClient.ALGORITHMS.includes(alg)) {
            throw new SsoException('The logout token isn’t signed in a way ServerOS accepts.', `alg ${typeof alg === 'string' ? alg : 'missing'}.`);
        }
        if (header.typ !== undefined && header.typ !== null && !['logout+jwt', 'jwt'].includes(String(header.typ).toLowerCase())) {
            throw new SsoException('That isn’t a logout token.', `typ is ${JSON.stringify(header.typ)}.`);
        }
        const kid = typeof header.kid === 'string' ? header.kid : null;
        let jwks = await this.jwks(connection);
        if (kid !== null && !this.hasKey(jwks, kid)) jwks = await this.jwks(connection, true);
        const claims = await this.decode(token, jwks, alg, kid);

        if (claims.iss !== connection.issuer) throw new SsoException('The logout token came from a different issuer.');
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud ?? null];
        if (!audiences.includes(connection.client_id)) throw new SsoException('The logout token was meant for a different app.');
        const leeway = Number(config('sso.leeway', 60));
        const iat = claims.iat as unknown;
        const nowTs = now().getTimestamp();
        if (!isNumeric(iat) || Math.trunc(Number(iat)) > nowTs + leeway || Math.trunc(Number(iat)) < nowTs - OidcClient.LOGOUT_TOKEN_MAX_AGE) {
            throw new SsoException('The logout token is too old, or from the future.');
        }
        const events = claims.events;
        if (!isObject(events) || !(OidcClient.BACKCHANNEL_EVENT in events) || !isObject(events[OidcClient.BACKCHANNEL_EVENT]) && !Array.isArray(events[OidcClient.BACKCHANNEL_EVENT])) {
            throw new SsoException('The logout token doesn’t carry the logout event.');
        }
        if ('nonce' in claims) throw new SsoException('A logout token mustn’t have a nonce.');
        const sid = typeof claims.sid === 'string' && claims.sid !== '' ? claims.sid : null;
        const sub = typeof claims.sub === 'string' && claims.sub !== '' ? claims.sub : null;
        if (sid === null && sub === null) throw new SsoException('The logout token says neither sid nor sub.');
        const jti = claims.jti;
        if (typeof jti !== 'string' || jti === '') throw new SsoException('The logout token has no jti.');
        const key = `sso:oidc:logout-jti:${connection.id}:${crypto.createHash('sha256').update(jti).digest('hex')}`;
        if (!(await Cache.add(key, true, OidcClient.LOGOUT_TOKEN_MAX_AGE + leeway))) {
            throw new SsoException('That logout token was used already.');
        }
        return { sid, sub };
    }

    /** RFC 9207: a provider that names itself in the response must name the one this sign-in was sent to. */
    async checkResponseIssuer(connection: WorkspaceSsoConnection, issuer: unknown): Promise<void> {
        if (typeof issuer === 'string' && issuer !== '') {
            if (issuer !== connection.issuer) {
                throw new SsoException('That sign-in came back from a different identity provider. Start again.', `iss is ${JSON.stringify(issuer)}, expected ${connection.issuer}.`);
            }

            return;
        }
        if ((issuer !== null && issuer !== undefined) || (await this.discovery(connection)).authorization_response_iss_parameter_supported === true) {
            throw new SsoException('That sign-in came back without saying which identity provider sent it. Start again.', 'The provider says it sends iss, and the response has none.');
        }
    }

    async profile(connection: WorkspaceSsoConnection, code: string, verifier: string, nonce: string, redirectUri: string | null = null): Promise<SsoProfile> {
        const claims = await this.claims(connection, code, verifier, nonce, redirectUri);
        return this.toProfile(connection, claims.id, claims.userinfo);
    }

    async claims(connection: WorkspaceSsoConnection, code: string, verifier: string, nonce: string, redirectUri: string | null = null): Promise<{ id: Json; userinfo: Json; idToken: string }> {
        const discovery = await this.discovery(connection);
        const tokens = await this.exchange(connection, discovery, code, verifier, redirectUri ?? connection.currentRedirectUri());

        const idToken = tokens.id_token;
        if (typeof idToken !== 'string' || idToken === '') {
            throw new SsoException('The provider didn’t send an ID token. Is the openid scope on?');
        }
        const claims = await this.verify(connection, idToken, nonce);

        let userinfo: Json = {};
        const email = claims.email;
        const accessToken = tokens.access_token;
        if ((typeof email !== 'string' || email === '') && typeof accessToken === 'string' && typeof discovery.userinfo_endpoint === 'string') {
            userinfo = await this.userinfo(discovery.userinfo_endpoint, accessToken);
            if ((userinfo.sub ?? null) !== (claims.sub ?? null)) userinfo = {};
        }
        return { id: claims, userinfo, idToken };
    }

    toProfile(connection: WorkspaceSsoConnection, claims: Json, userinfo: Json = {}): SsoProfile {
        const all: Json = { ...userinfo, ...claims };
        const subject = claims.sub;
        if (typeof subject !== 'string' || subject === '') {
            throw new SsoException('The provider didn’t say who signed in.', 'The ID token has no sub claim.');
        }
        const email = SsoProfile.normalizeEmail(all.email ?? null) ?? SsoProfile.normalizeEmail(all.preferred_username ?? null) ?? SsoProfile.normalizeEmail(all.upn ?? null);
        if (email === null) throw new SsoException('The provider didn’t send an email address. Add the email scope or claim.');
        if (all.email_verified === false) throw new SsoException('The provider says that email address isn’t verified.');

        const name =
            all.name !== undefined && all.name !== null
                ? all.name
                : `${typeof all.given_name === 'string' ? all.given_name : ''} ${typeof all.family_name === 'string' ? all.family_name : ''}`.trim();
        return new SsoProfile(
            subject,
            email,
            typeof name === 'string' && name.trim() !== '' ? name.trim() : null,
            SsoProfile.groupsFrom(all[connection.group_attribute] ?? null),
        );
    }

    async verify(connection: WorkspaceSsoConnection, idToken: string, nonce: string): Promise<Json> {
        const header = this.header(idToken);
        const alg = header.alg;
        if (typeof alg !== 'string' || !OidcClient.ALGORITHMS.includes(alg)) {
            throw new SsoException(
                'The provider signed the sign-in in a way ServerOS doesn’t accept.',
                `ID token algorithm ${typeof alg === 'string' ? alg : 'missing'} isn’t allowed. Use RS256 or ES256.`,
            );
        }
        const kid = typeof header.kid === 'string' ? header.kid : null;
        let jwks = await this.jwks(connection);
        if (kid !== null && !this.hasKey(jwks, kid)) jwks = await this.jwks(connection, true);

        const claims = await this.decode(idToken, jwks, alg, kid);

        if (claims.iss !== connection.issuer) {
            throw new SsoException('The sign-in came from a different issuer.', `iss is ${JSON.stringify(claims.iss ?? null)}, expected ${connection.issuer}.`);
        }
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud ?? null];
        if (!audiences.includes(connection.client_id)) {
            throw new SsoException('The sign-in was meant for a different app.', 'aud doesn’t include the client ID.');
        }
        if (audiences.length > 1 && (claims.azp ?? null) !== connection.client_id) {
            throw new SsoException('The sign-in was meant for a different app.', 'Several audiences and azp isn’t the client ID.');
        }
        if (claims.azp !== undefined && claims.azp !== null && claims.azp !== connection.client_id) {
            throw new SsoException('The sign-in was meant for a different app.', 'azp isn’t the client ID.');
        }
        if (!isNumeric(claims.exp) || !isNumeric(claims.iat)) {
            throw new SsoException('The sign-in is missing its times.', 'The ID token needs exp and iat.');
        }
        const said = claims.nonce;
        if (typeof said !== 'string' || !timingSafeEqual(nonce, said)) {
            throw new SsoException('That sign-in doesn’t belong to this browser. Start again.', 'The nonce doesn’t match.');
        }
        return claims;
    }

    async jwks(connection: WorkspaceSsoConnection, refresh = false): Promise<Json> {
        const cached = connection.jwks;
        const fetched = connection.jwks_fetched_at;
        const fresh = isObject(cached) && fetched !== null && fetched !== undefined && fetched.gt(now().subSeconds(OidcClient.CACHE_SECONDS));
        if (fresh && (!refresh || fetched.gt(now().subSeconds(OidcClient.KEY_REFRESH_SECONDS)))) return cached;

        const discovery = await this.discovery(connection);
        const jwks = await this.getJson(String(discovery.jwks_uri), 'We couldn’t read the provider’s signing keys at :url.');
        if (!Array.isArray(jwks.keys) && !isObject(jwks.keys)) throw new SsoException('The provider’s signing keys couldn’t be read.');
        connection.forceFill({ jwks, jwks_fetched_at: now() });
        if (connection.exists) await connection.save();
        return jwks;
    }

    static challenge(verifier: string): string {
        return crypto.createHash('sha256').update(verifier).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    static scopes(connection: WorkspaceSsoConnection): string {
        const scopes = connection.scopes.trim().split(/[\s,]+/);
        return [...new Set(['openid', ...scopes].filter((s) => s !== '' && s !== '0'))].join(' ');
    }

    private async exchange(connection: WorkspaceSsoConnection, discovery: Json, code: string, verifier: string, redirectUri: string): Promise<Json> {
        const endpoint = String(discovery.token_endpoint);
        const form: Record<string, string> = {
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            code_verifier: verifier,
        };
        let request: PendingRequest;
        try {
            request = (await SsoHttp.client(endpoint)).asForm().acceptJson();
        } catch (e) {
            if (e instanceof SsoException) throw new SsoException('We couldn’t reach the provider to finish signing in. Try again?', e.detail ?? e.message);
            throw e;
        }

        const methods = discovery.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
        const secret = String(connection.client_secret ?? '');
        if (secret === '') {
            form.client_id = String(connection.client_id ?? '');
        } else if (Array.isArray(methods) && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) {
            form.client_id = String(connection.client_id ?? '');
            form.client_secret = secret;
        } else {
            request = request.withBasicAuth(rawurlencode(String(connection.client_id ?? '')), rawurlencode(secret));
        }

        let response: Response;
        try {
            response = await request.post(endpoint, form);
        } catch (e) {
            if (e instanceof HttpClientException || e instanceof SsoException) {
                throw new SsoException('We couldn’t reach the provider to finish signing in. Try again?', e.message);
            }
            throw e;
        }

        const body: unknown = jsonOrNull(response);
        if (!response.successful() || !isObject(body)) {
            // Only a standard error code: the provider's own description can repeat the client secret it was sent.
            const error = isObject(body) && typeof body.error === 'string' && OidcClient.TOKEN_ERRORS.includes(body.error) ? body.error : '';
            throw new SsoException('The provider turned down the sign-in. Check the client ID and secret.', `Token endpoint answered ${response.status()}${error !== '' ? `: ${error}` : ''}.`);
        }
        return body;
    }

    private async userinfo(endpoint: string, accessToken: string): Promise<Json> {
        let response: Response;
        try {
            response = await (await SsoHttp.client(endpoint)).acceptJson().withToken(accessToken).get(endpoint);
        } catch (e) {
            if (e instanceof HttpClientException || e instanceof SsoException) return {};
            throw e;
        }
        const body: unknown = response.successful() ? jsonOrNull(response) : null;
        return isObject(body) ? body : {};
    }

    private header(jwt: string): Json {
        const parts = jwt.split('.');
        if (parts.length !== 3) throw new SsoException('The sign-in couldn’t be read.', 'The ID token isn’t a JWT.');
        try {
            const header: unknown = JSON.parse(base64UrlDecode(parts[0]));
            return isObject(header) ? header : {};
        } catch {
            return {};
        }
    }

    private hasKey(jwks: Json, kid: string): boolean {
        return keyList(jwks).some((key) => key.kid === kid);
    }

    private async decode(token: string, jwks: Json, alg: string, kid: string | null): Promise<Json> {
        const usable = keyList(jwks).filter((key) => (key.use ?? 'sig') === 'sig' && (key.alg === undefined || key.alg === alg));
        const leeway = Number(config('sso.leeway', 60));
        const timestamp = now().getTimestamp();

        let jwk: Json;
        if (kid === null) {
            if (usable.length !== 1) throw new SsoException('The sign-in couldn’t be checked.', 'The ID token has no kid and the provider has more than one key.');
            jwk = usable[0];
        } else {
            const found = usable.find((key, i) => (typeof key.kid === 'string' ? key.kid : String(i)) === kid);
            if (found === undefined) throw new SsoException('The sign-in was signed with a key the provider doesn’t list.', `No key ${kid} in the JWKS.`);
            jwk = found;
        }

        let payload: JWTPayload;
        try {
            let key: Awaited<ReturnType<typeof importJWK>>;
            try {
                key = await importJWK(jwk as JWK, alg);
            } catch (e) {
                if (kid === null) throw new SsoException('The sign-in couldn’t be checked.', 'The provider’s key couldn’t be read.');
                throw e;
            }
            ({ payload } = await jwtVerify(token, key, { algorithms: [alg], clockTolerance: leeway, currentDate: new Date(timestamp * 1000) }));
            // firebase/php-jwt also turns down a token issued after now (plus the leeway).
            if (typeof payload.iat === 'number' && Math.floor(payload.iat) > timestamp + leeway) {
                throw new Error(`Cannot handle token with iat prior to ${new Date(Math.floor(payload.iat) * 1000).toISOString()}`);
            }
        } catch (e) {
            if (e instanceof SsoException) throw e;
            throw new SsoException('The sign-in didn’t check out. Try again, or ask your admin to check the connection.', e instanceof Error ? e.message : String(e));
        }
        return payload as Json;
    }

    private async getJson(url: string, failure: string): Promise<Json> {
        failure = failure.replace(':url', url);
        let response: Response;
        try {
            response = await SsoHttp.get(url, (request) => request.acceptJson());
        } catch (e) {
            if (e instanceof SsoException) throw new SsoException(failure, e.detail ?? e.message);
            if (e instanceof HttpClientException) throw new SsoException(failure, e.message);
            throw e;
        }
        const body: unknown = response.successful() ? jsonOrNull(response) : null;
        if (!isObject(body)) throw new SsoException(failure, `It answered ${response.status()}.`);
        return body;
    }
}

function keyList(jwks: Json): Json[] {
    const keys = jwks.keys;
    const list: unknown[] = Array.isArray(keys) ? keys : isObject(keys) ? Object.values(keys) : [];
    return list.filter(isObject);
}

function jsonOrNull(response: Response): unknown {
    try {
        return response.json();
    } catch {
        return null;
    }
}

/** hash_equals. */
function timingSafeEqual(known: string, given: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(given);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
