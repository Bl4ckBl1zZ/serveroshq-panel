/**
 * Illuminate\Http\Client\PendingRequest: the fluent builder every Http call starts.
 *
 *   await Http.timeout(5).acceptJson().withHeaders({ 'X-Gateway-Secret': secret }).post(url, { control });
 *   await Http.baseUrl('https://api.hetzner.cloud/v1/').withToken(token).retry(3, 100).get('servers', { page: 2 });
 *
 * Laravel's encoding rules hold: GET data becomes the query string (and replaces the
 * URL's own query), POST/PUT/PATCH send JSON by default (`post(url)` sends `[]`), an
 * empty DELETE sends no body, `asForm()` sends RFC 1738 form data, `attach()` multipart.
 * Guzzle's defaults come along: `User-Agent: GuzzleHttp/8`, connect timeout 10 s,
 * timeout 30 s, up to 5 redirects. `withOptions()` takes Guzzle option names
 * (`allow_redirects`, `verify`, `curl: { [CURLOPT_RESOLVE]: [...] }`, `progress`, `stream`,
 * `sink`, `stream_context`...); stubs receive the merged options as their second argument.
 *
 * The handler stack mirrors Guzzle's: redirects outermost, then request/response
 * middleware, beforeSending callbacks, the recorder, and the fake stubs (or the network).
 */
import { Sleep } from '@/server/laravel/sleep';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { nowMs } from '@/server/laravel/clock';
import { ConnectionException, InvalidArgumentException, RequestException, StrayRequestException } from './exceptions';
import { FailedConnection, FakeResponse, fakeResponse } from './fakes';
import type { Factory } from './Factory';
import { Headers, hostHeader, normalizeUrl, parseUri, resolveUri, withQuery } from './message';
import { httpBuildQuery, parseStr, phpJsonEncode, strIs } from './php';
import { type MultipartPart, Request } from './Request';
import { type RawResponse, Response } from './Response';
import { sendOverNetwork } from './transport';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Options = Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StubCallback = (request: Request, options: Options) => any;
export type BodyFormat = 'json' | 'form_params' | 'multipart' | 'body';
export type RequestMiddleware = (request: Request) => Request | Promise<Request>;
export type ResponseMiddleware = (response: Response) => Response | Promise<Response>;
export type RetryWhen = (exception: Error, request: PendingRequest, method?: string) => boolean | Promise<boolean>;

/**
 * Called after every transfer (each redirect hop, answered or failed) with the request and
 * when it started (ms, the app clock): Pulse's SlowOutgoingRequests recorder listens, as its
 * global Guzzle middleware does in PHP.
 */
export const transferListeners: ((request: Request, startedAtMs: number) => void)[] = [];
export type RetryDelay = number | ((attempt: number, exception: Error) => number);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BeforeSending = (request: Request, options: Options, pending: PendingRequest) => any;

export const USER_AGENT = 'GuzzleHttp/8';

const MERGEABLE = ['cookies', 'form_params', 'headers', 'json', 'multipart', 'query'];

function isPhpArray(value: unknown): value is Options {
    return value !== null && typeof value === 'object' && !Buffer.isBuffer(value) && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** Guzzle's UriComparator::isCrossOrigin: another host, scheme or (effective) port. */
function isCrossOrigin(from: string, to: string): boolean {
    const a = parseUri(from);
    const b = parseUri(to);
    const port = (p: typeof a) => p.port ?? (p.scheme === 'https' ? 443 : p.scheme === 'http' ? 80 : null);
    return a.host !== b.host || a.scheme !== b.scheme || port(a) !== port(b);
}

/** PHP array_merge_recursive for two arrays. */
function arrayMergeRecursive(a: Options, b: Options): Options {
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
    const out: Options = Array.isArray(a) ? Object.fromEntries(a.map((v, i) => [String(i), v])) : { ...a };
    let next = Object.keys(out).filter((k) => /^\d+$/.test(k)).length;
    for (const [k, v] of Object.entries(b)) {
        if (/^\d+$/.test(k)) {
            out[String(next++)] = v;
        } else if (k in out) {
            const cur = out[k];
            if (isPhpArray(cur) && isPhpArray(v)) out[k] = arrayMergeRecursive(cur, v);
            else out[k] = [...(isPhpArray(cur) ? Object.values(cur) : [cur]), ...(isPhpArray(v) ? Object.values(v) : [v])];
        } else {
            out[k] = v;
        }
    }
    return out;
}

/** PHP array_replace_recursive. */
function arrayReplaceRecursive(base: Options, ...replacements: Options[]): Options {
    let out: Options = Array.isArray(base) ? [...base] : { ...base };
    for (const r of replacements) {
        if (Array.isArray(out) && !Array.isArray(r)) out = Object.fromEntries(out.map((v, i) => [String(i), v]));
        for (const [k, v] of Object.entries(r)) {
            const cur = (out as Options)[k];
            (out as Options)[k] = isPhpArray(cur) && isPhpArray(v) ? arrayReplaceRecursive(cur, v) : v;
        }
    }
    return out;
}

function phpEmpty(value: unknown): boolean {
    if (value === null || value === undefined || value === false || value === '' || value === 0 || value === '0') return true;
    if (Array.isArray(value)) return value.length === 0;
    if (isPhpArray(value)) return Object.keys(value).length === 0;
    return false;
}

/** The value `filter()` drops from stub results. */
function falsy(value: unknown): boolean {
    return phpEmpty(value);
}

function headerString(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return Number.isNaN(value) ? 'NAN' : value > 0 ? 'INF' : '-INF';
    if (value === true) return '1';
    if (value === false) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return String(value);
    throw new InvalidArgumentException('HTTP header values must be scalar, null, Laravel Stringable, or arrays of scalar, null, or Laravel Stringable values.');
}

const MIME: Record<string, string> = {
    txt: 'text/plain', html: 'text/html', htm: 'text/html', css: 'text/css', csv: 'text/csv', js: 'application/javascript', json: 'application/json',
    xml: 'application/xml', yaml: 'application/x-yaml', yml: 'application/x-yaml', md: 'text/markdown', pdf: 'application/pdf', zip: 'application/zip',
    gz: 'application/gzip', tgz: 'application/gzip', tar: 'application/x-tar', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', sh: 'application/x-sh', sql: 'application/sql', mp4: 'video/mp4',
};

/** An error from the network handler or a failedConnection() fake (Guzzle's TransferException). */
class TransferError extends Error {
    constructor(
        message: string,
        readonly request: Request,
        readonly response: Response | null = null,
    ) {
        super(message);
    }
}

/** Retry backoff sleeps through the Sleep facade (the `sleep` binding), as Laravel's retry() helper does. */
async function sleepMilliseconds(ms: number): Promise<void> {
    if (ms <= 0) return;
    await Sleep.usleep(ms * 1000);
}

export class PendingRequest {
    protected factory: Factory | null;
    protected baseUrlValue = '';
    protected urlParameters: Record<string, unknown> = {};
    protected bodyFormatValue: BodyFormat = 'json';
    protected pendingBody: string | Buffer | null = null;
    protected pendingFiles: MultipartPart[] = [];
    protected options: Options = { connect_timeout: 10, http_errors: false, timeout: 30 };
    protected tries: number | number[] | null = null;
    protected retryDelay: RetryDelay | null = null;
    protected retryWhenCallback: RetryWhen | null = null;
    protected retryThrow = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected throwCallback: ((response: Response, e: RequestException) => any) | null = null;
    protected throwIfCallback: ((response: Response) => boolean) | null = null;
    protected middleware: { request?: RequestMiddleware; response?: ResponseMiddleware }[] = [];
    protected beforeSendingCallbacks: BeforeSending[] = [];
    protected afterResponseCallbacks: ((response: Response, request: Request | null) => Response | void)[] = [];
    protected stubCallbacks: StubCallback[] = [];
    protected preventStray = false;
    protected allowedStrayUrls: string[] = [];
    protected attributesValue: Record<string, unknown> = {};
    protected truncateAt: number | false | null = null;
    protected poolSlot: ((run: () => Promise<Response>) => Promise<Response>) | null = null;
    /** The last request sent (after beforeSending callbacks), like `$pendingRequest->request`. */
    request: Request | null = null;

    constructor(factory: Factory | null = null, middleware: { request?: RequestMiddleware; response?: ResponseMiddleware }[] = []) {
        this.factory = factory;
        this.middleware = [...middleware];
    }

    baseUrl(url: string): this {
        this.baseUrlValue = url;
        return this;
    }

    withBody(content: string | Buffer, contentType = 'application/json'): this {
        this.bodyFormat('body');
        this.pendingBody = content;
        this.contentType(contentType);
        return this;
    }

    asJson(): this {
        return this.bodyFormat('json').contentType('application/json');
    }

    asForm(): this {
        return this.bodyFormat('form_params').contentType('application/x-www-form-urlencoded');
    }

    attach(name: string | [string, string | Buffer, string?, Record<string, string>?][], contents: string | Buffer = '', filename: string | null = null, headers: Record<string, string> = {}): this {
        if (Array.isArray(name)) {
            for (const file of name) this.attach(file[0], file[1], file[2] ?? null, file[3] ?? {});
            return this;
        }
        this.asMultipart();
        const file: MultipartPart = { name, contents, headers };
        if (filename !== null) file.filename = filename;
        this.pendingFiles.push(file);
        return this;
    }

    asMultipart(): this {
        return this.bodyFormat('multipart');
    }

    bodyFormat(format: BodyFormat): this {
        this.bodyFormatValue = format;
        return this;
    }

    withQueryParameters(parameters: Record<string, unknown>): this {
        this.options = arrayMergeRecursive(this.options, { query: parameters });
        return this;
    }

    contentType(contentType: string): this {
        this.options.headers = { ...(this.options.headers ?? {}), 'Content-Type': contentType };
        return this;
    }

    acceptJson(): this {
        return this.accept('application/json');
    }

    accept(contentType: string): this {
        return this.withHeaders({ Accept: contentType });
    }

    withHeaders(headers: Record<string, unknown>): this {
        this.options = arrayMergeRecursive(this.options, { headers });
        return this;
    }

    withHeader(name: string, value: unknown): this {
        return this.withHeaders({ [name]: value });
    }

    replaceHeaders(headers: Record<string, unknown>): this {
        this.options.headers = { ...(this.options.headers ?? {}), ...headers };
        return this;
    }

    withBasicAuth(username: string, password: string): this {
        this.options.auth = [username, password];
        return this;
    }

    withDigestAuth(username: string, password: string): this {
        this.options.auth = [username, password, 'digest'];
        return this;
    }

    withToken(token: string, type = 'Bearer'): this {
        this.options.headers = { ...(this.options.headers ?? {}), Authorization: `${type} ${token}`.trim() };
        return this;
    }

    withUserAgent(userAgent: string | false): this {
        this.options.headers = { ...(this.options.headers ?? {}), 'User-Agent': userAgent === false ? '' : String(userAgent).trim() };
        return this;
    }

    withUrlParameters(parameters: Record<string, unknown> = {}): this {
        this.urlParameters = { ...this.urlParameters, ...parameters };
        return this;
    }

    withCookies(cookies: Record<string, string>, domain: string): this {
        this.options.cookies = { values: { ...(this.options.cookies?.values ?? {}), ...cookies }, domain };
        return this;
    }

    maxRedirects(max: number): this {
        this.options.allow_redirects = { ...(isPhpArray(this.options.allow_redirects) ? this.options.allow_redirects : {}), max };
        return this;
    }

    withoutRedirecting(): this {
        this.options.allow_redirects = false;
        return this;
    }

    withoutVerifying(): this {
        this.options.verify = false;
        return this;
    }

    sink(to: string): this {
        this.options.sink = to;
        return this;
    }

    timeout(seconds: number): this {
        this.options.timeout = seconds;
        return this;
    }

    connectTimeout(seconds: number): this {
        this.options.connect_timeout = seconds;
        return this;
    }

    retry(times: number | number[], sleepMilliseconds: RetryDelay = 0, when: RetryWhen | null = null, throwOnFailure = true): this {
        this.tries = times;
        this.retryDelay = sleepMilliseconds;
        this.retryWhenCallback = when;
        this.retryThrow = throwOnFailure;
        return this;
    }

    withOptions(options: Options): this {
        const mergeable = Object.fromEntries(Object.entries(options).filter(([k]) => MERGEABLE.includes(k)));
        this.options = arrayReplaceRecursive(arrayMergeRecursive(this.options, mergeable), options);
        return this;
    }

    withRequestMiddleware(middleware: RequestMiddleware): this {
        this.middleware.push({ request: middleware });
        return this;
    }

    withResponseMiddleware(middleware: ResponseMiddleware): this {
        this.middleware.push({ response: middleware });
        return this;
    }

    withAttributes(attributes: Record<string, unknown>): this {
        this.attributesValue = arrayMergeRecursive(this.attributesValue, attributes);
        return this;
    }

    beforeSending(callback: BeforeSending): this {
        this.beforeSendingCallbacks.push(callback);
        return this;
    }

    afterResponse(callback: (response: Response, request: Request | null) => Response | void): this {
        this.afterResponseCallbacks.push(callback);
        return this;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    throw(callback: ((response: Response, e: RequestException) => any) | null = null): this {
        this.throwCallback = callback ?? (() => null);
        return this;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    throwIf(condition: boolean | ((response: Response) => boolean), callback: ((response: Response, e: RequestException) => any) | null = null): this {
        if (typeof condition === 'function') this.throwIfCallback = condition;
        return condition ? this.throw(callback) : this;
    }

    throwUnless(condition: boolean | ((response: Response) => boolean)): this {
        return this.throwIf(typeof condition === 'function' ? (r: Response) => !condition(r) : !condition);
    }

    truncateExceptionsAt(length: number): this {
        this.truncateAt = length;
        return this;
    }

    dontTruncateExceptions(): this {
        this.truncateAt = false;
        return this;
    }

    getOptions(): Options {
        return this.options;
    }

    stub(callbacks: StubCallback[]): this {
        this.stubCallbacks = [...callbacks];
        return this;
    }

    preventStrayRequests(prevent = true): this {
        this.preventStray = prevent;
        return this;
    }

    allowStrayRequests(only: string[]): this {
        this.allowedStrayUrls = [...only];
        return this;
    }

    isAllowedRequestUrl(url: string): boolean {
        if (!this.preventStray) return true;
        return this.allowedStrayUrls.some((pattern) => strIs(pattern, url));
    }

    /** @internal used by Pool. */
    inPool(slot: (run: () => Promise<Response>) => Promise<Response>): this {
        this.poolSlot = slot;
        return this;
    }

    get(url: string, query?: unknown): Promise<Response> {
        return this.send('GET', url, query === undefined ? {} : { query });
    }

    head(url: string, query?: unknown): Promise<Response> {
        return this.send('HEAD', url, query === undefined ? {} : { query });
    }

    post(url: string, data: unknown = []): Promise<Response> {
        return this.send('POST', url, { [this.bodyFormatValue]: data });
    }

    patch(url: string, data: unknown = []): Promise<Response> {
        return this.send('PATCH', url, { [this.bodyFormatValue]: data });
    }

    put(url: string, data: unknown = []): Promise<Response> {
        return this.send('PUT', url, { [this.bodyFormatValue]: data });
    }

    delete(url: string, data: unknown = []): Promise<Response> {
        return this.send('DELETE', url, phpEmpty(data) ? {} : { [this.bodyFormatValue]: data });
    }

    send(method: string, url: string, options: Options = {}): Promise<Response> {
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            url = (this.baseUrlValue.replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '')).replace(/^\/+/, '');
        }
        url = this.expandUrlParameters(url);
        const parsed = this.parseHttpOptions(options);
        this.pendingBody = null;
        this.pendingFiles = [];
        const run = () => this.sendWithRetries(method.toUpperCase(), url, parsed);
        return this.poolSlot ? this.poolSlot(run) : run();
    }

    private async sendWithRetries(method: string, url: string, options: Options): Promise<Response> {
        const delay = options.delay ?? this.options.delay;
        if (delay > 0) await sleepMilliseconds(delay);
        let shouldRetry: boolean | null = null;
        const backoff = Array.isArray(this.tries) ? this.tries : [];
        let times = Array.isArray(this.tries) ? this.tries.length + 1 : (this.tries ?? 1);
        let attempt = 0;
        for (;;) {
            attempt++;
            times--;
            try {
                return await this.attempt(method, url, options, attempt, (v) => (shouldRetry = v));
            } catch (e) {
                const error = e as Error;
                let retry = times >= 1;
                if (retry) {
                    const result: boolean = shouldRetry !== null ? (shouldRetry as boolean) : this.retryWhenCallback ? await this.retryWhenCallback(error, this, this.request?.method() ?? method) : true;
                    shouldRetry = null;
                    retry = result;
                }
                if (!retry) throw error;
                const delay = (backoff[attempt - 1] ?? this.retryDelay ?? 100) as RetryDelay;
                const ms = delay instanceof Function ? delay(attempt, error) : delay;
                if (ms) await sleepMilliseconds(ms);
            }
        }
    }

    private async attempt(method: string, url: string, options: Options, attempt: number, setShouldRetry: (v: boolean) => void): Promise<Response> {
        let response: Response;
        try {
            response = await this.sendRequest(method, url, options);
        } catch (e) {
            if (e instanceof TransferError) {
                if (e.response) {
                    this.factory?.recordRequestResponsePair(e.request.setRequestAttributes(this.attributesValue), e.response);
                    throw e.response.toException() ?? new ConnectionException(e.message);
                }
                this.factory?.recordRequestResponsePair(e.request.setRequestAttributes(this.attributesValue), null);
                throw new ConnectionException(e.message);
            }
            throw e;
        }
        response = this.runAfterResponseCallbacks(response);
        if (response.successful()) return response;

        let shouldRetry: boolean;
        try {
            shouldRetry = this.retryWhenCallback ? await this.retryWhenCallback(response.toException() as Error, this, this.request?.method() ?? method) : true;
        } catch (e) {
            setShouldRetry(false);
            throw e;
        }
        setShouldRetry(shouldRetry);
        if (this.throwCallback && (this.throwIfCallback === null || this.throwIfCallback(response))) {
            response.throw(this.throwCallback);
        }
        const potentialTries = Array.isArray(this.tries) ? this.tries.length + 1 : this.tries;
        if (potentialTries !== null && attempt < potentialTries && shouldRetry) response.throw();
        if (potentialTries !== null && potentialTries > 1 && this.retryThrow) response.throw();
        return response;
    }

    private expandUrlParameters(url: string): string {
        if (Object.keys(this.urlParameters).length === 0 || !url.includes('{')) return url;
        return url.replace(/\{([+#]?)([A-Za-z0-9_.]+)\}/g, (_m, op: string, name: string) => {
            const value = this.urlParameters[name];
            if (value === undefined || value === null) return '';
            return op === '+' || op === '#' ? encodeURI(String(value)) : encodeURIComponent(String(value));
        });
    }

    private parseHttpOptions(options: Options): Options {
        const format = this.bodyFormatValue;
        const out: Options = { ...options };
        if (format in out) {
            if (format === 'multipart') {
                const data = out[format];
                out[format] = isPhpArray(data)
                    ? Object.entries(data).map(([key, value]) => (isPhpArray(value) && 'name' in value && 'contents' in value ? value : { name: key, contents: value }))
                    : data;
            } else if (format === 'body') {
                out[format] = this.pendingBody;
            }
            if (Array.isArray(out[format])) {
                out[format] = [...out[format], ...this.pendingFiles];
            } else if (isPhpArray(out[format]) && this.pendingFiles.length > 0) {
                out[format] = { ...out[format], ...Object.fromEntries(this.pendingFiles.map((f, i) => [String(Object.keys(out[format]).length + i), f])) };
            }
        } else {
            out[format] = this.pendingBody;
        }
        return out;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private parseRequestData(method: string, url: string, options: Options): any {
        if (this.bodyFormatValue === 'body') return [];
        let data = options[this.bodyFormatValue] ?? options.query ?? [];
        if (phpEmpty(data) && method === 'GET' && url.includes('?')) data = url.slice(url.indexOf('?') + 1);
        if (typeof data === 'string') data = parseStr(data);
        return isPhpArray(data) ? data : [];
    }

    /** Guzzle's Client::applyOptions: builds the PSR request the stack sees. */
    private buildRequest(method: string, url: string, options: Options): Request {
        let target = normalizeUrl(url);
        let body: Buffer | string | null = null;
        let conditionalType: string | null = null;

        if (options.form_params !== undefined && options.form_params !== null) {
            body = httpBuildQuery(options.form_params, 'RFC1738');
            conditionalType = 'application/x-www-form-urlencoded';
        }
        if (options.multipart !== undefined && options.multipart !== null) {
            const boundary = createHash('sha1').update(randomBytes(16)).digest('hex');
            body = this.multipartBody(Array.isArray(options.multipart) ? options.multipart : Object.values(options.multipart), boundary);
            conditionalType = `multipart/form-data; boundary=${boundary}`;
        }
        if (options.json !== undefined && options.json !== null) {
            body = phpJsonEncode(options.json);
            conditionalType = 'application/json';
        }
        if (options.body !== undefined && options.body !== null) {
            if (typeof options.body !== 'string' && !Buffer.isBuffer(options.body)) {
                throw new InvalidArgumentException('HTTP request body must be a string, resource, Psr\\Http\\Message\\StreamInterface, or null.');
            }
            body = options.body;
        }
        if (options.query !== undefined && options.query !== null) {
            target = withQuery(target, typeof options.query === 'string' ? options.query : httpBuildQuery(options.query, 'RFC3986'));
        }

        const user = new Headers();
        for (const [name, value] of Object.entries((options.headers ?? {}) as Record<string, unknown>)) {
            user.set(name, Array.isArray(value) ? (value.length === 0 ? [''] : value.map(headerString)) : [headerString(value)]);
        }
        const headers = new Headers();
        const bytes = body === null ? 0 : Buffer.byteLength(body);
        if (bytes > 0 && !user.has('Content-Length')) headers.set('Content-Length', String(bytes));
        if (!user.has('User-Agent')) headers.set('User-Agent', USER_AGENT);
        if (conditionalType !== null && !user.has('Content-Type')) headers.set('Content-Type', conditionalType);
        for (const [name, values] of user.entries()) headers.set(name, values);
        if (options.cookies?.values && options.cookies.domain) {
            const host = parseUri(target).host;
            const domain = String(options.cookies.domain).replace(/^\./, '').toLowerCase();
            if (host === domain || host.endsWith('.' + domain)) {
                headers.set('Cookie', Object.entries(options.cookies.values as Record<string, string>).map(([k, v]) => `${k}=${v}`).join('; '));
            }
        }
        if (!headers.has('Host')) headers.set('Host', hostHeader(target));
        if (Array.isArray(options.auth) && (options.auth[2] === undefined || options.auth[2] === 'basic')) {
            headers.set('Authorization', 'Basic ' + Buffer.from(`${options.auth[0]}:${options.auth[1]}`).toString('base64'));
        }
        return new Request(method, target, headers, body ?? '');
    }

    private multipartBody(parts: MultipartPart[], boundary: string): Buffer {
        const chunks: Buffer[] = [];
        for (const part of parts) {
            const headers: Record<string, string> = { ...(part.headers ?? {}) };
            const lower = Object.keys(headers).map((h) => h.toLowerCase());
            if (!lower.includes('content-disposition')) {
                headers['Content-Disposition'] = `form-data; name="${part.name}"` + (part.filename !== undefined ? `; filename="${basename(part.filename)}"` : '');
            }
            if (!lower.includes('content-type') && part.filename !== undefined) {
                const type = MIME[extname(part.filename).slice(1).toLowerCase()];
                if (type) headers['Content-Type'] = type;
            }
            let head = `--${boundary}\r\n`;
            for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
            chunks.push(Buffer.from(head + '\r\n'));
            const contents = part.contents as unknown;
            chunks.push(Buffer.isBuffer(contents) ? contents : Buffer.from(typeof contents === 'string' ? contents : contents === null || contents === undefined ? '' : String(contents)));
            chunks.push(Buffer.from('\r\n'));
        }
        chunks.push(Buffer.from(`--${boundary}--\r\n`));
        return Buffer.concat(chunks);
    }

    private async sendRequest(method: string, url: string, options: Options): Promise<Response> {
        const laravelData = this.parseRequestData(method, url, options);
        const merged = arrayReplaceRecursive(this.options, { laravel_data: laravelData }, options);
        const request = this.buildRequest(method, url, merged);
        return this.followRedirects(request, merged);
    }

    /** Guzzle's RedirectMiddleware: the outermost layer, so every hop is stubbed and recorded. */
    private async followRedirects(request: Request, options: Options): Promise<Response> {
        const setting = options.allow_redirects;
        const allow = setting === false ? null : { max: 5, strict: false, protocols: ['http', 'https'], ...(isPhpArray(setting) ? setting : {}) };
        let current = request;
        let hops = 0;
        for (;;) {
            const response = await this.inner(current, options);
            response.effectiveUrl = current.url();
            const location = response.header('Location');
            if (allow === null || !response.redirect() || location === '') return response;
            if (hops >= Number(allow.max)) {
                throw new TransferError(`Will not follow more than ${allow.max} redirects`, current, response);
            }
            hops++;
            const next = resolveUri(current.url(), location);
            if (!(allow.protocols as string[]).includes(parseUri(next).scheme)) {
                throw new TransferError(`Redirect URI, ${next}, does not use one of the allowed redirect protocols: ${(allow.protocols as string[]).join(', ')}`, current, response);
            }
            let method = current.method();
            let body: Buffer | string = current.bytes();
            let headers = new Headers(current.headerList());
            const status = response.status();
            if (status === 303 || (status <= 302 && !allow.strict)) {
                method = ['GET', 'HEAD', 'OPTIONS'].includes(method) ? method : 'GET';
                body = '';
                headers = headers.remove('Content-Length').remove('Content-Type');
            }
            if (isCrossOrigin(current.url(), next)) headers.remove('Authorization').remove('Cookie');
            headers.set('Host', hostHeader(next));
            current = new Request(method, next, headers, body, options.laravel_data ?? []);
        }
    }

    private async inner(request: Request, options: Options): Promise<Response> {
        let current = request;
        for (const m of this.middleware) if (m.request) current = await m.request(current);
        current = await this.runBeforeSendingCallbacks(current, options);
        current.withData(options.laravel_data ?? []).setRequestAttributes(this.attributesValue);

        const started = performance.now();
        const transferStartedAt = nowMs();
        let raw: RawResponse;
        try {
            raw = await this.stubOrSend(current, options);
        } finally {
            for (const listener of transferListeners) {
                try {
                    listener(current, transferStartedAt);
                } catch {
                    // A listener never breaks a request.
                }
            }
        }
        let response = this.newResponse(raw);
        response.totalTime = (performance.now() - started) / 1000;
        const recorded = new Request(current.method(), current.url(), current.headerList(), current.bytes(), options.laravel_data ?? []);
        recorded.setRequestAttributes(this.attributesValue);
        this.factory?.recordRequestResponsePair(recorded, this.newResponse(raw));
        for (const m of [...this.middleware].reverse()) if (m.response) response = await m.response(response);
        return response;
    }

    private async runBeforeSendingCallbacks(request: Request, options: Options): Promise<Request> {
        let current = request;
        this.request = current;
        for (const callback of this.beforeSendingCallbacks) {
            const result = await callback(new Request(current.method(), current.url(), current.headerList(), current.bytes(), options.laravel_data ?? []), options, this);
            if (result instanceof Request) current = result;
        }
        this.request = current;
        return current;
    }

    private async stubOrSend(request: Request, options: Options): Promise<RawResponse> {
        const results: unknown[] = [];
        for (const stub of this.stubCallbacks) {
            const fresh = new Request(request.method(), request.url(), request.headerList(), request.bytes(), options.laravel_data ?? []);
            fresh.setRequestAttributes(this.attributesValue);
            results.push(await stub(fresh, options));
        }
        const found = results.find((r) => !falsy(r));
        if (found === undefined) {
            if (!this.isAllowedRequestUrl(request.url())) throw new StrayRequestException(request.url());
            try {
                return await sendOverNetwork(request, options);
            } catch (e) {
                if (e instanceof ConnectionException) throw new TransferError(e.message, request);
                throw e;
            }
        }
        const value = isPhpArray(found) ? fakeResponse(found) : found;
        if (value instanceof FailedConnection) throw new TransferError(value.message, request);
        let raw: RawResponse;
        if (value instanceof FakeResponse) raw = { status: value.status, headers: value.headers, body: value.body };
        else if (value instanceof Response) raw = value.toPsrResponse();
        else throw new InvalidArgumentException('A fake must return Http.response(...), Http.failedConnection(), an array or nothing.');
        if (typeof options.sink === 'string') writeFileSync(options.sink, raw.body);
        return raw;
    }

    private newResponse(raw: RawResponse): Response {
        const response = new Response(raw);
        if (this.truncateAt === false) response.dontTruncateExceptions();
        else if (this.truncateAt !== null) response.truncateExceptionsAt(this.truncateAt);
        return response;
    }

    private runAfterResponseCallbacks(response: Response): Response {
        let current = response;
        for (const callback of this.afterResponseCallbacks) {
            const returned = callback(current, this.request);
            if (returned instanceof Response) current = returned;
        }
        return current;
    }
}
