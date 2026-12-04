/**
 * Illuminate\Http\Client\Request: the outgoing request as fakes, `Http.assertSent`
 * and `Http.recorded` see it (after request middleware, with Guzzle's default headers:
 * User-Agent, Host, Content-Type and Content-Length).
 *
 *   Http.assertSent((r) => r.url().endsWith('/commands') && r.data().command.job.type === 'deploy');
 *   r.header('Authorization')   // ['Bearer ...'] (a list, like Laravel)
 *
 * PHP's `$request['key']` (ArrayAccess over data()) is `request.data().key` here, or
 * `request.get('a.b')` for a dot path.
 *
 * It also carries the PSR-7 style immutable `with*` methods request middleware use.
 */
import { Headers, type HeaderList, parseUri } from './message';
import { dataGet, parseStr } from './php';

export interface MultipartPart {
    name: string;
    contents: string | Buffer;
    filename?: string;
    headers?: Record<string, string>;
}

export class Request {
    private readonly methodName: string;
    private readonly target: string;
    private readonly headerBag: Headers;
    private readonly content: Buffer;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private laravelData: any;
    private attributeValues: Record<string, unknown> = {};

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(method: string, url: string, headers: HeaderList | Headers = [], body: Buffer | string = '', data: any = null) {
        this.methodName = method.toUpperCase();
        this.target = url;
        this.headerBag = headers instanceof Headers ? headers.clone() : new Headers(headers);
        this.content = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
        this.laravelData = data;
    }

    method(): string {
        return this.methodName;
    }

    url(): string {
        return this.target;
    }

    /** Whether the header is there; with a value (or values), whether all of them are among its values. */
    hasHeader(key: string, value: string | string[] | null = null): boolean {
        if (!this.headerBag.has(key)) return false;
        if (value === null) return true;
        const have = this.headerBag.get(key);
        return (Array.isArray(value) ? value : [value]).every((v) => have.includes(v));
    }

    hasHeaders(headers: string | Record<string, string | string[] | null>): boolean {
        const map = typeof headers === 'string' ? { [headers]: null } : headers;
        return Object.entries(map).every(([k, v]) => this.hasHeader(k, v));
    }

    /** All values of a header (empty list when absent), like `$request->header()`. */
    header(key: string): string[] {
        return this.headerBag.get(key);
    }

    headers(): Record<string, string[]> {
        return this.headerBag.toObject();
    }

    body(): string {
        return this.content.toString('utf8');
    }

    bytes(): Buffer {
        return this.content;
    }

    /** The request data: the decoded JSON or form body, else the data the call was made with. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data(): any {
        if (this.isForm()) {
            if (!this.laravelData || (typeof this.laravelData === 'object' && Object.keys(this.laravelData).length === 0)) {
                this.laravelData = parseStr(this.body());
            }
            return this.laravelData;
        }
        if (this.isJson()) {
            if (!this.laravelData || (typeof this.laravelData === 'object' && Object.keys(this.laravelData).length === 0)) {
                try {
                    this.laravelData = JSON.parse(this.body()) ?? [];
                } catch {
                    this.laravelData = [];
                }
            }
            return this.laravelData;
        }
        return this.laravelData ?? [];
    }

    /** `$request['a']['b']` as a dot path over data(). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get(key: string, fallback: unknown = undefined): any {
        return dataGet(this.data(), key, fallback);
    }

    hasFile(name: string, value: string | null = null, filename: string | null = null): boolean {
        if (!this.isMultipart()) return false;
        const parts = (this.laravelData ?? []) as MultipartPart[];
        return parts.some((f) => f.name === name && (!value || String(f.contents) === value) && (!filename || f.filename === filename));
    }

    isForm(): boolean {
        return this.hasHeader('Content-Type', 'application/x-www-form-urlencoded');
    }

    isJson(): boolean {
        return this.hasHeader('Content-Type') && this.header('Content-Type')[0].includes('json');
    }

    isMultipart(): boolean {
        return this.hasHeader('Content-Type') && this.header('Content-Type')[0].includes('multipart');
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    withData(data: any): this {
        this.laravelData = data;
        return this;
    }

    attributes(): Record<string, unknown> {
        return this.attributeValues;
    }

    setRequestAttributes(attributes: Record<string, unknown>): this {
        this.attributeValues = attributes;
        return this;
    }

    // PSR-7 style accessors and immutable modifiers, for request middleware.

    getMethod(): string {
        return this.methodName;
    }

    getUri(): string {
        return this.target;
    }

    getHost(): string {
        return parseUri(this.target).host;
    }

    getHeaders(): Record<string, string[]> {
        return this.headerBag.toObject();
    }

    getHeader(name: string): string[] {
        return this.headerBag.get(name);
    }

    getHeaderLine(name: string): string {
        return this.headerBag.line(name);
    }

    getBody(): string {
        return this.body();
    }

    headerList(): HeaderList {
        return this.headerBag.entries();
    }

    private copy(changes: { method?: string; url?: string; headers?: Headers; body?: Buffer | string }): Request {
        const next = new Request(changes.method ?? this.methodName, changes.url ?? this.target, changes.headers ?? this.headerBag, changes.body ?? this.content, this.laravelData);
        next.attributeValues = this.attributeValues;
        return next;
    }

    withHeader(name: string, value: string | string[]): Request {
        return this.copy({ headers: this.headerBag.clone().set(name, value) });
    }

    withAddedHeader(name: string, value: string | string[]): Request {
        return this.copy({ headers: this.headerBag.clone().add(name, value) });
    }

    withoutHeader(name: string): Request {
        return this.copy({ headers: this.headerBag.clone().remove(name) });
    }

    withUri(url: string): Request {
        return this.copy({ url });
    }

    withMethod(method: string): Request {
        return this.copy({ method });
    }

    withBody(body: Buffer | string): Request {
        return this.copy({ body });
    }
}

/** Alias for code that also imports the incoming HTTP Request. */
export { Request as ClientRequest };
