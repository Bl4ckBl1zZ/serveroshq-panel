/**
 * Signed URLs: Illuminate\Routing\UrlGenerator::signedRoute / temporarySignedRoute /
 * hasValidSignature, and the ValidateSignature middleware's argument rules.
 *
 * Algorithm (vendor/laravel/framework/src/Illuminate/Routing/UrlGenerator.php):
 *   params (+ expires) are ksorted, the URL is built with route(), and
 *   signature = hash_hmac('sha256', thatUrl, config('app.key'))  (the literal 'base64:...').
 *   Validation re-signs scheme://host/path?<raw query without signature> with the
 *   current key and every APP_PREVIOUS_KEYS entry.
 *
 * URLs are encoded the way Laravel's RouteUrlGenerator does (rawurlencode, then
 * / @ : ; , = + ! * | ? & # % left as is; the query string RFC 3986), so links
 * are byte-identical to the PHP app's (tests/fixtures/laravel/signed_urls.json).
 *
 *   URL.temporarySignedRoute('verification.verify', now().addMinutes(60), { id, hash })
 *   URL.signedRoute('unsubscribe', { email, list })
 *   URL.hasValidSignature(request)
 *
 * Note: a module that also needs the global URL class can import this as
 * `import { Url } from '@/server/laravel/url'`.
 */
import { rawurlencode, route } from '@/server/http/router';
import { config } from './config';
import { time } from './clock';
import { hashEquals, hashHmac } from './hmac';

/** What the signature checks need from a request: its full URL as received. */
export type SignedRequest = { url: globalThis.URL } | globalThis.URL | string;

export type Expiration = Date | number | null | undefined;

/** Illuminate\Routing\Exceptions\InvalidSignatureException (HTTP 403). */
export class InvalidSignatureException extends Error {
    readonly status = 403;
    constructor(message = 'Invalid signature.') {
        super(message);
    }
}

// ----------------------------------------------------------------------------
// encoding like RouteUrlGenerator
// ----------------------------------------------------------------------------

const DONT_ENCODE: Record<string, string> = {
    '%2F': '/', '%40': '@', '%3A': ':', '%3B': ';', '%2C': ',', '%3D': '=', '%2B': '+',
    '%21': '!', '%2A': '*', '%7C': '|', '%3F': '?', '%26': '&', '%23': '#', '%25': '%',
};

export { rawurlencode };

/** RouteUrlGenerator::to(): strtr(rawurlencode($uri), $dontEncode). */
function laravelEncode(uri: string): string {
    return rawurlencode(uri).replace(/%[0-9A-F]{2}/g, (m) => DONT_ENCODE[m] ?? m);
}

function safeDecode(v: string): string {
    try {
        return decodeURIComponent(v);
    } catch {
        return v;
    }
}

/**
 * route()'s output (encodeURIComponent based) re-encoded the way Laravel encodes:
 * path parameters raw then laravelEncode()d, the query as http_build_query(RFC 3986).
 */
function asLaravelUrl(generated: string): string {
    const q = generated.indexOf('?');
    const base = q === -1 ? generated : generated.slice(0, q);
    const query = q === -1 ? '' : generated.slice(q + 1);
    const rawQuery = query
        .split('&')
        .filter((p) => p !== '')
        .map((pair) => {
            const eq = pair.indexOf('=');
            const k = eq === -1 ? pair : pair.slice(0, eq);
            const v = eq === -1 ? '' : pair.slice(eq + 1);
            return rawurlencode(safeDecode(k)) + '=' + rawurlencode(safeDecode(v));
        })
        .join('&');
    const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(base);
    const root = scheme ? scheme[0] : '';
    const path = base.slice(root.length).split('/').map(safeDecode).join('/');
    return laravelEncode(root + path + (rawQuery ? '?' + rawQuery : ''));
}

/** ksort(SORT_REGULAR): numeric strings compare as numbers, others byte-wise. */
function ksort(params: Record<string, unknown>): Record<string, unknown> {
    const numeric = (k: string) => /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(k);
    const keys = Object.keys(params).sort((a, b) => {
        if (numeric(a) && numeric(b)) return Number(a) - Number(b);
        return a < b ? -1 : a > b ? 1 : 0;
    });
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = params[k];
    return out;
}

function keys(): string[] {
    const current = config<string | null>('app.key', null);
    return [current ?? '', ...(config<string[]>('app.previous_keys', []) ?? [])];
}

/** InteractsWithTime::availableAt(): a Date's timestamp, or now + seconds. */
function availableAt(expiration: Date | number): number {
    return expiration instanceof Date ? Math.floor(expiration.getTime() / 1000) : time() + expiration;
}

function wrapParams(params: unknown): Record<string, unknown> {
    if (params === null || params === undefined) return {};
    if (Array.isArray(params)) return Object.fromEntries(params.map((v, i) => [String(i), v]));
    if (typeof params === 'object' && Object.getPrototypeOf(params) === Object.prototype) return { ...(params as Record<string, unknown>) };
    return { '0': params };
}

// ----------------------------------------------------------------------------
// generation
// ----------------------------------------------------------------------------

/**
 * URL::signedRoute($name, $parameters, $expiration = null, $absolute = true).
 * `expiration` is a Date/Carbon (absolute) or seconds from now. `rootUrl` stands in for
 * a cloned generator with forceRootUrl() (AppServiceProvider's verification links use
 * config('app.url') whatever host the request came in on).
 */
export function signedRoute(name: string, parameters: unknown = {}, expiration: Expiration = null, absolute = true, rootUrl: string | null = null): string {
    let params = wrapParams(parameters);
    if ('signature' in params) throw new Error('"Signature" is a reserved parameter when generating signed routes. Please rename your route parameter.');
    if ('expires' in params) throw new Error('"Expires" is a reserved parameter when generating signed routes. Please rename your route parameter.');
    if (expiration) params = { ...params, expires: availableAt(expiration) };
    params = ksort(params);
    const build = (p: Record<string, unknown>) => withRoot(asLaravelUrl(route(name, p, absolute)), absolute ? rootUrl : null);
    const signature = hashHmac('sha256', build(params), keys()[0]);
    return build({ ...params, signature });
}

/** $url->forceRootUrl($root) for one URL: swap the scheme://host[:port] of a domain-less route. */
function withRoot(url: string, rootUrl: string | null): string {
    if (!rootUrl) return url;
    const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(url);
    return m ? rootUrl.replace(/\/+$/, '') + url.slice(m[0].length) : url;
}

/** URL::temporarySignedRoute($name, $expiration, $parameters, $absolute = true). */
export function temporarySignedRoute(name: string, expiration: Date | number, parameters: unknown = {}, absolute = true, rootUrl: string | null = null): string {
    return signedRoute(name, parameters, expiration, absolute, rootUrl);
}

// ----------------------------------------------------------------------------
// validation
// ----------------------------------------------------------------------------

function urlOf(request: SignedRequest): globalThis.URL {
    if (typeof request === 'string') return new globalThis.URL(request, 'http://localhost');
    if (request instanceof globalThis.URL) return request;
    return request.url;
}

/** $request->query($name) for a flat name: the last value, or 'array' when sent as name[...]. */
function queryValue(url: globalThis.URL, name: string): string | null | 'array' {
    let value: string | null = null;
    for (const [k, v] of url.searchParams) {
        if (k === name) value = v;
        else if (k.startsWith(name + '[')) return 'array';
    }
    return value;
}

type IgnoreQuery = string[] | ((parameter: string) => boolean);

/** UrlGenerator::hasCorrectSignature(). */
export function hasCorrectSignature(request: SignedRequest, absolute = true, ignoreQuery: IgnoreQuery = []): boolean {
    const u = urlOf(request);
    const signature = queryValue(u, 'signature');
    if (signature === null || signature === 'array') return false;
    const pathInfo = u.pathname;
    let base: string;
    if (absolute) {
        base = (u.origin + pathInfo).replace(/\/+$/, '');
    } else {
        const trimmed = pathInfo.replace(/^\/+|\/+$/g, '');
        base = '/' + (trimmed === '' ? '/' : trimmed);
    }
    const queryString = u.search.startsWith('?') ? u.search.slice(1) : u.search;
    const kept = queryString.split('&').filter((parameter) => {
        const name = parameter.includes('=') ? parameter.slice(0, parameter.indexOf('=')) : parameter;
        if (name === 'signature') return false;
        if (typeof ignoreQuery === 'function') return !ignoreQuery(name);
        return !ignoreQuery.includes(name);
    });
    const original = (base + '?' + kept.join('&')).replace(/\?+$/, '');
    return keys().some((key) => hashEquals(hashHmac('sha256', original, key), signature));
}

/** UrlGenerator::signatureHasNotExpired(): no `expires`, or not yet past it. */
export function signatureHasNotExpired(request: SignedRequest): boolean {
    const expires = queryValue(urlOf(request), 'expires');
    if (expires === 'array') return false;
    if (expires === null || expires === '' || expires === '0') return true;
    const now = time();
    // PHP 8: int > numeric-string compares numerically, else as strings.
    const expired = /^\s*[+-]?\d+(\.\d+)?\s*$/.test(expires) ? now > Number(expires) : String(now) > expires;
    return !expired;
}

/** UrlGenerator::hasValidSignature(). */
export function hasValidSignature(request: SignedRequest, absolute = true, ignoreQuery: IgnoreQuery = []): boolean {
    return hasCorrectSignature(request, absolute, ignoreQuery) && signatureHasNotExpired(request);
}

/** UrlGenerator::hasValidRelativeSignature(). */
export function hasValidRelativeSignature(request: SignedRequest, ignoreQuery: IgnoreQuery = []): boolean {
    return hasValidSignature(request, false, ignoreQuery);
}

/** Request::hasValidSignatureWhileIgnoring($ignore, $absolute). */
export function hasValidSignatureWhileIgnoring(request: SignedRequest, ignoreQuery: IgnoreQuery = [], absolute = true): boolean {
    return hasValidSignature(request, absolute, ignoreQuery);
}

/** ValidateSignature::$neverValidate (ValidateSignature::except([...]) at boot). */
const neverValidate: string[] = [];

export function signatureNeverValidates(parameters: string | string[]): void {
    for (const p of Array.isArray(parameters) ? parameters : [parameters]) if (!neverValidate.includes(p)) neverValidate.push(p);
}

/**
 * The `signed` middleware (ValidateSignature::handle): args as written in the route,
 * e.g. `signed:relative,utm_source`. Throws InvalidSignatureException (403) when invalid.
 */
export function validateSignature(request: SignedRequest, ...args: string[]): void {
    const relative = args.length > 0 && args[0] === 'relative';
    const ignore = [...(relative ? args.slice(1) : args), ...neverValidate];
    if (!hasValidSignatureWhileIgnoring(request, ignore, !relative)) throw new InvalidSignatureException();
}

/** The URL facade's signing methods. */
export const Url = {
    signedRoute,
    temporarySignedRoute,
    hasValidSignature,
    hasValidRelativeSignature,
    hasCorrectSignature,
    signatureHasNotExpired,
    hasValidSignatureWhileIgnoring,
};

export { Url as URL };
