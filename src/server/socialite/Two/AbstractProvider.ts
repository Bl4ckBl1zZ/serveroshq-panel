/**
 * Laravel\Socialite\Two\AbstractProvider (vendor/laravel/socialite/src/Two/AbstractProvider.php):
 * the OAuth 2 authorization-code flow. Guzzle calls go through the Http facade
 * (`@/server/httpClient`), with `.throw()` where Guzzle's http_errors would throw.
 *
 *   return Socialite.driver('github').redirect();          // state in the session
 *   const user = await Socialite.driver('github').user();  // checks state, exchanges the code
 */
import crypto from 'node:crypto';
import { hashEquals } from '@/server/laravel/hmac';
import { Str } from '@/server/laravel/str';
import { Http, type HttpOptions, type PendingRequest } from '@/server/httpClient';
import { httpBuildQuery } from '@/server/httpClient/php';
import type { Request } from '@/server/http/Request';
import { RedirectResponse } from '@/server/http/responses';
import { InvalidStateException } from './InvalidStateException';
import { Token } from './Token';
import { User } from './User';

/** Laravel\Socialite\Contracts\Provider. */
export interface Provider {
    redirect(): RedirectResponse | Promise<RedirectResponse>;
    user(): Promise<User> | User;
}

type Bag = Record<string, unknown>;

function arrGet(data: unknown, key: string, fallback: unknown = null): unknown {
    if (data === null || typeof data !== 'object') return fallback;
    const value = (data as Bag)[key];
    return value === undefined ? fallback : value;
}

export abstract class AbstractProvider implements Provider {
    static phpClass = 'Laravel\\Socialite\\Two\\AbstractProvider';

    protected parameters: Bag = {};
    protected scopesList: string[] = [];
    protected scopeSeparator = ',';
    protected encodingType: 'RFC1738' | 'RFC3986' = 'RFC1738';
    protected statelessFlag = false;
    protected usesPKCEFlag = false;
    protected cachedUser: User | null = null;

    constructor(
        protected request: Request,
        protected clientId: string,
        protected clientSecret: string,
        protected redirectUrlValue: string,
        protected guzzle: HttpOptions = {},
    ) {}

    protected abstract getAuthUrl(state: string | null): string;
    protected abstract getTokenUrl(): string;
    protected abstract getUserByToken(token: string): Promise<Bag>;
    protected abstract mapUserToObject(user: Bag): User;

    /** Redirect to the provider's sign-in screen (the state goes in the session). */
    redirect(): RedirectResponse {
        let state: string | null = null;
        if (this.usesState()) this.request.session().put('state', (state = this.getState()));
        if (this.usesPKCE()) this.request.session().put('code_verifier', this.getCodeVerifier());
        return new RedirectResponse(this.getAuthUrl(state));
    }

    protected buildAuthUrlFromBase(url: string, state: string | null): string {
        return `${url}?${httpBuildQuery(this.getCodeFields(state), this.encodingType)}`;
    }

    protected getCodeFields(state: string | null = null): Bag {
        const fields: Bag = {
            client_id: this.clientId,
            redirect_uri: this.redirectUrlValue,
            scope: this.formatScopes(this.getScopes(), this.scopeSeparator),
            response_type: 'code',
        };
        if (this.usesState()) fields.state = state;
        if (this.usesPKCE()) {
            fields.code_challenge = this.getCodeChallenge();
            fields.code_challenge_method = this.getCodeChallengeMethod();
        }
        return { ...fields, ...this.parameters };
    }

    protected formatScopes(scopes: string[], separator: string): string {
        return scopes.join(separator);
    }

    async user(): Promise<User> {
        if (this.cachedUser) return this.cachedUser;
        if (this.hasInvalidState()) throw new InvalidStateException();

        const response = await this.getAccessTokenResponse(this.getCode());
        const user = await this.getUserByToken(String(arrGet(response, 'access_token') ?? ''));
        return this.userInstance(response, user);
    }

    protected userInstance(response: Bag, user: Bag): User {
        this.cachedUser = this.mapUserToObject(user);
        return this.cachedUser
            .setToken(arrGet(response, 'access_token') as string | null)
            .setRefreshToken(arrGet(response, 'refresh_token') as string | null)
            .setExpiresIn(arrGet(response, 'expires_in') as number | null)
            .setApprovedScopes(String(arrGet(response, 'scope', '') ?? '').split(this.scopeSeparator));
    }

    /** A Socialite user from an access token the app already has. */
    async userFromToken(token: string): Promise<User> {
        return this.mapUserToObject(await this.getUserByToken(token)).setToken(token);
    }

    protected hasInvalidState(): boolean {
        if (this.isStateless()) return false;
        const state = this.request.session().pull<unknown>('state', null);
        return state === null || state === undefined || state === '' || !hashEquals(String(state), String(this.request.input('state') ?? ''));
    }

    async getAccessTokenResponse(code: string | null): Promise<Bag> {
        const response = await this.getHttpClient().withHeaders(this.getTokenHeaders(code)).asForm().post(this.getTokenUrl(), this.getTokenFields(code));
        response.throw();
        return (JSON.parse(response.body() || 'null') as Bag | null) ?? {};
    }

    protected getTokenHeaders(_code: string | null): Record<string, string> {
        return { Accept: 'application/json' };
    }

    protected getTokenFields(code: string | null): Bag {
        const fields: Bag = {
            grant_type: 'authorization_code',
            client_id: this.clientId,
            client_secret: this.clientSecret,
            code,
            redirect_uri: this.redirectUrlValue,
        };
        if (this.usesPKCE()) fields.code_verifier = this.request.session().pull('code_verifier', null);
        return { ...fields, ...this.parameters };
    }

    async refreshToken(refreshToken: string): Promise<Token> {
        const response = await this.getRefreshTokenResponse(refreshToken);
        return new Token(
            arrGet(response, 'access_token') as string | null,
            arrGet(response, 'refresh_token') as string | null,
            arrGet(response, 'expires_in') as number | null,
            String(arrGet(response, 'scope', '') ?? '').split(this.scopeSeparator),
        );
    }

    protected async getRefreshTokenResponse(refreshToken: string): Promise<Bag> {
        const response = await this.getHttpClient()
            .withHeaders({ Accept: 'application/json' })
            .asForm()
            .post(this.getTokenUrl(), { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: this.clientId, client_secret: this.clientSecret });
        response.throw();
        return (JSON.parse(response.body() || 'null') as Bag | null) ?? {};
    }

    protected getCode(): string | null {
        const code = this.request.input('code');
        return code === undefined || code === null ? null : String(code);
    }

    /** Merge scopes into the requested ones. */
    scopes(scopes: string | string[]): this {
        this.scopesList = [...new Set([...this.scopesList, ...(Array.isArray(scopes) ? scopes : [scopes])])];
        return this;
    }

    setScopes(scopes: string | string[]): this {
        this.scopesList = [...new Set(Array.isArray(scopes) ? scopes : [scopes])];
        return this;
    }

    getScopes(): string[] {
        return this.scopesList;
    }

    redirectUrl(url: string): this {
        this.redirectUrlValue = url;
        return this;
    }

    /** A Guzzle client with the driver's `guzzle` options (Http facade, so Http::fake applies). */
    protected getHttpClient(): PendingRequest {
        return Object.keys(this.guzzle).length > 0 ? Http.withOptions(this.guzzle) : Http.withOptions({});
    }

    setRequest(request: Request): this {
        this.request = request;
        return this;
    }

    protected usesState(): boolean {
        return !this.statelessFlag;
    }

    protected isStateless(): boolean {
        return this.statelessFlag;
    }

    stateless(): this {
        this.statelessFlag = true;
        return this;
    }

    protected getState(): string {
        return Str.random(40);
    }

    protected usesPKCE(): boolean {
        return this.usesPKCEFlag;
    }

    enablePKCE(): this {
        this.usesPKCEFlag = true;
        return this;
    }

    protected getCodeVerifier(): string {
        return Str.random(96);
    }

    protected getCodeChallenge(): string {
        const hashed = crypto.createHash('sha256').update(String(this.request.session().get('code_verifier', '') ?? ''), 'utf8').digest();
        return hashed.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    protected getCodeChallengeMethod(): string {
        return 'S256';
    }

    /** Custom parameters for the auth URL (and the token request). Replaces earlier ones. */
    with(parameters: Bag): this {
        this.parameters = parameters;
        return this;
    }
}
