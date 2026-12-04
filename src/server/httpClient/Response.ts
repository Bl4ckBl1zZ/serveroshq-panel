/**
 * Illuminate\Http\Client\Response: what every request resolves to, faked or real.
 *
 *   const response = await Http.get(url);
 *   response.successful(); response.status(); response.json('data.0.id', null);
 *   response.header('Content-Type'); response.throw();
 *
 * PHP's `$response['key']` (ArrayAccess over json()) is `response.json('key')` here.
 * A response asked for with `withOptions({ stream: true })` exposes `stream()`; read
 * it once, then `body()` is not available.
 */
import { Readable } from 'node:stream';
import { RequestException } from './exceptions';
import { Headers, type HeaderList } from './message';
import { dataGet } from './php';

const REASONS: Record<number, string> = {
    100: 'Continue', 101: 'Switching Protocols', 200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information',
    204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found',
    303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized',
    402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable', 408: 'Request Timeout',
    409: 'Conflict', 410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
    422: 'Unprocessable Entity', 423: 'Locked', 425: 'Too Early', 426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests',
    451: 'Unavailable For Legal Reasons', 500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable',
    504: 'Gateway Timeout', 505: 'HTTP Version Not Supported',
};

export interface RawResponse {
    status: number;
    reason?: string;
    headers: HeaderList;
    body: Buffer | string;
    /** Set for streamed responses (`stream` option). */
    stream?: Readable | null;
}

export class Response {
    private readonly raw: RawResponse;
    private readonly headerBag: Headers;
    private bodyBuffer: Buffer | null;
    private decoded: unknown = undefined;
    private decodedJson = false;
    private truncateAt: number | false | null = null;
    /** The URL the response came from after redirects (Guzzle TransferStats). */
    effectiveUrl: string | null = null;
    cookies: Record<string, string> | null = null;
    /** Seconds the transfer took (curl's total_time), set by the client. */
    totalTime: number | null = null;

    constructor(raw: RawResponse) {
        this.raw = raw;
        this.headerBag = new Headers(raw.headers);
        this.bodyBuffer = raw.stream ? null : Buffer.isBuffer(raw.body) ? raw.body : Buffer.from(raw.body ?? '', 'utf8');
    }

    /** The response body as a string. */
    body(): string {
        if (this.bodyBuffer === null) {
            throw new Error('This response is streamed: read it with stream() or await buffer() first.');
        }
        return this.bodyBuffer.toString('utf8');
    }

    /** The raw body bytes. */
    bytes(): Buffer {
        if (this.bodyBuffer === null) throw new Error('This response is streamed: read it with stream() or await buffer() first.');
        return this.bodyBuffer;
    }

    /** The body as a Node stream (streamed responses), or a one-chunk stream of the buffered body. */
    stream(): Readable {
        if (this.raw.stream) return this.raw.stream;
        return Readable.from([this.bodyBuffer ?? Buffer.alloc(0)]);
    }

    /** Read a streamed body to the end so body()/json() work. */
    async buffer(): Promise<this> {
        if (this.bodyBuffer !== null) return this;
        const chunks: Buffer[] = [];
        for await (const chunk of this.raw.stream as Readable) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.bodyBuffer = Buffer.concat(chunks);
        return this;
    }

    /** json_decode($body, true), or a value at a dot path (data_get). Null when the body isn't JSON. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json(key: string | null = null, fallback: unknown = null): any {
        if (!this.decodedJson) {
            try {
                this.decoded = JSON.parse(this.body());
            } catch {
                this.decoded = null;
            }
            this.decodedJson = true;
        }
        if (key === null) return this.decoded;
        return dataGet(this.decoded, key, fallback);
    }

    /** json_decode($body) as objects. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    object(): any {
        try {
            return JSON.parse(this.body());
        } catch {
            return null;
        }
    }

    /** `collect($response->json($key))`: here the array (objects become their values list when asked for). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    collect(key: string | null = null): any[] {
        const value = this.json(key);
        if (value === null || value === undefined) return [];
        if (Array.isArray(value)) return value;
        if (typeof value === 'object') return Object.values(value);
        return [value];
    }

    /** One header, comma-joined (PSR getHeaderLine). */
    header(name: string): string {
        return this.headerBag.line(name);
    }

    headers(): Record<string, string[]> {
        return this.headerBag.toObject();
    }

    status(): number {
        return this.raw.status;
    }

    reason(): string {
        return this.raw.reason ?? REASONS[this.raw.status] ?? '';
    }

    effectiveUri(): string | null {
        return this.effectiveUrl;
    }

    /** curl's handler stats; only `total_time` (seconds) is kept. */
    handlerStats(): Record<string, number> {
        return this.totalTime === null ? {} : { total_time: this.totalTime };
    }

    successful(): boolean {
        return this.status() >= 200 && this.status() < 300;
    }

    redirect(): boolean {
        return this.status() >= 300 && this.status() < 400;
    }

    failed(): boolean {
        return this.serverError() || this.clientError();
    }

    clientError(): boolean {
        return this.status() >= 400 && this.status() < 500;
    }

    serverError(): boolean {
        return this.status() >= 500;
    }

    ok(): boolean { return this.status() === 200; }
    created(): boolean { return this.status() === 201; }
    accepted(): boolean { return this.status() === 202; }
    noContent(status = 204): boolean { return this.status() === status && this.body() === ''; }
    movedPermanently(): boolean { return this.status() === 301; }
    found(): boolean { return this.status() === 302; }
    notModified(): boolean { return this.status() === 304; }
    badRequest(): boolean { return this.status() === 400; }
    unauthorized(): boolean { return this.status() === 401; }
    paymentRequired(): boolean { return this.status() === 402; }
    forbidden(): boolean { return this.status() === 403; }
    notFound(): boolean { return this.status() === 404; }
    requestTimeout(): boolean { return this.status() === 408; }
    conflict(): boolean { return this.status() === 409; }
    unprocessableContent(): boolean { return this.status() === 422; }
    unprocessableEntity(): boolean { return this.unprocessableContent(); }
    tooManyRequests(): boolean { return this.status() === 429; }

    onError(callback: (response: Response) => void): this {
        if (this.failed()) callback(this);
        return this;
    }

    /** A RequestException for a failed response, otherwise undefined. */
    toException(): RequestException | undefined {
        return this.failed() ? new RequestException(this, this.truncateAt) : undefined;
    }

    /** Throw a RequestException when the response is a 4xx or 5xx. */
    throw(callback?: ((response: Response, e: RequestException) => void) | null): this {
        if (this.failed()) {
            const exception = this.toException() as RequestException;
            if (typeof callback === 'function') callback(this, exception);
            throw exception;
        }
        return this;
    }

    throwIf(condition: boolean | ((response: Response) => boolean), callback?: (response: Response, e: RequestException) => void): this {
        const value = typeof condition === 'function' ? condition(this) : condition;
        return value ? this.throw(callback) : this;
    }

    throwUnless(condition: boolean | ((response: Response) => boolean)): this {
        const value = typeof condition === 'function' ? condition(this) : condition;
        return this.throwIf(!value);
    }

    throwIfStatus(status: number | ((status: number, response: Response) => boolean)): this {
        if (typeof status === 'function' ? status(this.status(), this) : this.status() === status) {
            throw new RequestException(this, this.truncateAt);
        }
        return this;
    }

    throwUnlessStatus(status: number | ((status: number, response: Response) => boolean)): this {
        if (typeof status === 'function' ? status(this.status(), this) : this.status() === status) return this;
        throw new RequestException(this, this.truncateAt);
    }

    throwIfClientError(): this {
        return this.clientError() ? this.throw() : this;
    }

    throwIfServerError(): this {
        return this.serverError() ? this.throw() : this;
    }

    truncateExceptionsAt(length: number): this {
        this.truncateAt = length;
        return this;
    }

    dontTruncateExceptions(): this {
        this.truncateAt = false;
        return this;
    }

    /** The PSR-ish raw response (status, headers list, body). */
    toPsrResponse(): RawResponse {
        return { ...this.raw, headers: this.headerBag.entries(), body: this.bodyBuffer ?? this.raw.body };
    }

    toString(): string {
        return this.body();
    }
}
