/**
 * Illuminate\Http\Client\Factory: the root behind the Http facade. It starts a
 * PendingRequest for each call and holds the test state: stubs, recorded pairs,
 * response sequences and the stray-request guard.
 *
 *   Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
 *   Http.fake((request) => request.url().includes('x') ? Http.response('ok') : undefined);
 *   Http.preventStrayRequests();
 *   Http.assertSent((r) => r.url().endsWith('/commands'));
 *   Http.swap(new Factory());   // forget every fake, like Laravel's Http::swap(new Factory)
 */
/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type --
   Factory and Pool get PendingRequest's fluent methods on their prototypes below (Laravel's __call forwarding);
   the merged interfaces type them. */
import { AssertionError } from 'node:assert';
import { InvalidArgumentException } from './exceptions';
import { FailedConnection, type FakeResponse, ResponseSequence, failedConnection, fakeResponse } from './fakes';
import { type Options, PendingRequest, type RequestMiddleware, type ResponseMiddleware, type StubCallback } from './PendingRequest';
import { strIs } from './php';
import type { Request } from './Request';
import { RequestException } from './exceptions';
import { Response } from './Response';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FakeValue = any;
export type RecordedPair = [Request, Response | null];
export type FakeCallback = (request: Request, options: Options) => FakeValue;
export type FakeMap = Record<string, FakeValue>;

const FORWARDED = [
    'baseUrl', 'withBody', 'asJson', 'asForm', 'attach', 'asMultipart', 'bodyFormat', 'withQueryParameters', 'contentType', 'acceptJson',
    'accept', 'withHeaders', 'withHeader', 'replaceHeaders', 'withBasicAuth', 'withDigestAuth', 'withToken', 'withUserAgent',
    'withUrlParameters', 'withCookies', 'maxRedirects', 'withoutRedirecting', 'withoutVerifying', 'sink', 'timeout', 'connectTimeout',
    'retry', 'withOptions', 'withRequestMiddleware', 'withResponseMiddleware', 'withAttributes', 'beforeSending', 'afterResponse',
    'throw', 'throwIf', 'throwUnless', 'truncateExceptionsAt', 'dontTruncateExceptions', 'get', 'head', 'post', 'patch', 'put', 'delete', 'send',
] as const;

type Forwarded = Pick<PendingRequest, (typeof FORWARDED)[number]>;

/** Rewrites the `this` of PendingRequest's fluent methods to PendingRequest when called on the Factory. */
type Fluent<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => R extends Forwarded ? PendingRequest : R : T[K] };

function isPlainMap(value: unknown): value is FakeMap {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof ResponseSequence) && Object.getPrototypeOf(value) === Object.prototype;
}

/** Http::pool's collector: `pool.as('key').get(url)` or `pool.get(url)`. */
export class Pool {
    private readonly entries: [string | number, () => Promise<Response>, (v: Response | Error) => void][] = [];
    private next = 0;

    constructor(private readonly factory: Factory) {}

    private slot(key: string | number): PendingRequest {
        return this.factory.createPendingRequest().inPool((run) => {
            let settle!: (v: Response | Error) => void;
            const promise = new Promise<Response | Error>((resolve) => (settle = resolve));
            this.entries.push([key, run, settle]);
            return promise as Promise<Response>;
        });
    }

    /** A named request in the pool. */
    as(key: string): PendingRequest {
        return this.slot(key);
    }

    /** An unnamed request in the pool (numbered in order). */
    newRequest(): PendingRequest {
        return this.slot(this.next++);
    }

    /** @internal */
    async run(concurrency: number): Promise<Record<string | number, Response | Error>> {
        const results: Record<string | number, Response | Error> = {};
        const queue = [...this.entries];
        const limit = concurrency > 0 ? concurrency : queue.length || 1;
        const worker = async () => {
            for (let item = queue.shift(); item; item = queue.shift()) {
                const [key, run, settle] = item;
                try {
                    results[key] = await run();
                } catch (e) {
                    results[key] = e as Error;
                }
                settle(results[key]);
            }
        };
        await Promise.all(Array.from({ length: Math.min(limit, Math.max(queue.length, 1)) }, worker));
        // Keep the pool's own insertion order (Laravel returns results keyed in request order).
        const ordered: Record<string | number, Response | Error> = {};
        for (const [key] of this.entries) ordered[key] = results[key];
        return ordered;
    }
}

export interface Pool extends Fluent<Forwarded> {}
for (const name of FORWARDED) {
    (Pool.prototype as unknown as Record<string, unknown>)[name] = function (this: Pool, ...args: unknown[]) {
        const request = this.newRequest() as unknown as Record<string, (...a: unknown[]) => unknown>;
        return request[name](...args);
    };
}

export class Factory {
    protected stubCallbacks: StubCallback[] = [];
    protected recording = false;
    protected recordedPairs: RecordedPair[] = [];
    protected responseSequences: ResponseSequence[] = [];
    protected preventStray = false;
    protected allowedStrayUrls: string[] = [];
    protected globalMiddlewareList: { request?: RequestMiddleware; response?: ResponseMiddleware }[] = [];
    protected globalOptionsValue: Options | (() => Options) = {};

    /** Factory::response($body, $status, $headers). */
    static response(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): FakeResponse {
        return fakeResponse(body, status, headers);
    }

    /** Factory::failedConnection($message). */
    static failedConnection(message: string | null = null): (request: Request) => FailedConnection {
        return failedConnection(message);
    }

    /** Factory::failedRequest(): a RequestException for a canned response. */
    static failedRequest(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): RequestException {
        const fake = fakeResponse(body, status, headers);
        return new RequestException(new Response({ status: fake.status, headers: fake.headers, body: fake.body }));
    }

    response(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): FakeResponse {
        return Factory.response(body, status, headers);
    }

    failedConnection(message: string | null = null): (request: Request) => FailedConnection {
        return Factory.failedConnection(message);
    }

    failedRequest(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): RequestException {
        return Factory.failedRequest(body, status, headers);
    }

    globalRequestMiddleware(middleware: RequestMiddleware): this {
        this.globalMiddlewareList.push({ request: middleware });
        return this;
    }

    globalResponseMiddleware(middleware: ResponseMiddleware): this {
        this.globalMiddlewareList.push({ response: middleware });
        return this;
    }

    globalOptions(options: Options | (() => Options)): this {
        this.globalOptionsValue = options;
        return this;
    }

    sequence(responses: FakeResponse[] = []): ResponseSequence {
        const sequence = new ResponseSequence(responses);
        this.responseSequences.push(sequence);
        return sequence;
    }

    /**
     * Fake responses. No argument: every request gets an empty 200. A map: URL
     * patterns (Str::is, scheme optional) to responses, sequences, status codes,
     * strings, arrays or callbacks. A callback: called for every request; return
     * nothing to fall through to the next stub.
     */
    fake(callback: FakeCallback | FakeMap | null = null): this {
        this.record();
        this.recordedPairs = [];
        if (callback === null) callback = () => fakeResponse();
        if (isPlainMap(callback)) {
            for (const [url, value] of Object.entries(callback)) this.stubUrl(url, value);
            return this;
        }
        const stub = callback;
        this.stubCallbacks.push(async (request, options) => {
            let response: FakeValue = stub;
            while (typeof response === 'function' || response instanceof ResponseSequence) {
                response = response instanceof ResponseSequence ? response.invoke(request) : await response(request, options);
            }
            return response;
        });
        return this;
    }

    /** Http::fakeSequence($url): a sequence registered for a URL pattern. */
    fakeSequence(url = '*'): ResponseSequence {
        const sequence = this.sequence();
        this.fake({ [url]: sequence });
        return sequence;
    }

    stubUrl(url: string, callback: FakeValue): this {
        const pattern = url.startsWith('*') ? url : '*' + url;
        return this.fake((request: Request, options: Options) => {
            if (!strIs(pattern, request.url())) return undefined;
            if (typeof callback === 'number') {
                if (callback >= 100 && callback < 600) return fakeResponse(null, callback);
                throw new InvalidArgumentException('HTTP status code must be between 100 and 599.');
            }
            if (typeof callback === 'string') return fakeResponse(callback);
            if (callback instanceof ResponseSequence) return callback.invoke(request);
            if (typeof callback === 'function') return callback(request, options);
            return callback;
        });
    }

    preventStrayRequests(prevent = true): this {
        this.preventStray = prevent;
        return this;
    }

    preventingStrayRequests(): boolean {
        return this.preventStray;
    }

    allowStrayRequests(only: string[] | null = null): this {
        if (only === null) {
            this.preventStrayRequests(false);
            this.allowedStrayUrls = [];
        } else {
            this.allowedStrayUrls = [...only];
        }
        return this;
    }

    record(): this {
        this.recording = true;
        return this;
    }

    recordRequestResponsePair(request: Request, response: Response | null): void {
        if (this.recording) this.recordedPairs.push([request, response]);
    }

    assertSent(callback: (request: Request, response: Response | null) => boolean): void {
        if (this.recorded(callback).length === 0) throw new AssertionError({ message: 'An expected request was not recorded.' });
    }

    assertSentInOrder(callbacks: (string | ((request: Request, response: Response | null) => boolean))[]): void {
        this.assertSentCount(callbacks.length);
        callbacks.forEach((url, index) => {
            const check = typeof url === 'function' ? url : (request: Request) => request.url() === url;
            if (!check(this.recordedPairs[index][0], this.recordedPairs[index][1])) {
                throw new AssertionError({ message: `An expected request (#${index + 1}) was not recorded.` });
            }
        });
    }

    assertNotSent(callback: (request: Request, response: Response | null) => boolean): void {
        if (this.recorded(callback).length !== 0) throw new AssertionError({ message: 'Unexpected request was recorded.' });
    }

    assertNothingSent(): void {
        if (this.recordedPairs.length !== 0) throw new AssertionError({ message: 'Requests were recorded.' });
    }

    assertSentCount(count: number): void {
        if (this.recordedPairs.length !== count) {
            throw new AssertionError({ message: `Failed asserting that actual size ${this.recordedPairs.length} matches expected size ${count}.`, actual: this.recordedPairs.length, expected: count });
        }
    }

    assertSequencesAreEmpty(): void {
        for (const sequence of this.responseSequences) {
            if (!sequence.isEmpty()) throw new AssertionError({ message: 'Not all response sequences are empty.' });
        }
    }

    /** The recorded [request, response] pairs (response null for a failed connection), optionally filtered. */
    recorded(callback?: (request: Request, response: Response | null) => boolean): RecordedPair[] {
        return callback ? this.recordedPairs.filter(([request, response]) => callback(request, response)) : [...this.recordedPairs];
    }

    /** Run requests concurrently: `await Http.pool((pool) => [pool.as('a').get(url), pool.get(url2)])`. */
    async pool(callback: (pool: Pool) => unknown, concurrency = 0): Promise<Record<string | number, Response | Error>> {
        const pool = new Pool(this);
        callback(pool);
        return pool.run(concurrency);
    }

    createPendingRequest(): PendingRequest {
        const options = typeof this.globalOptionsValue === 'function' ? this.globalOptionsValue() : this.globalOptionsValue;
        return new PendingRequest(this, this.globalMiddlewareList)
            .withOptions(options)
            .stub(this.stubCallbacks)
            .preventStrayRequests(this.preventStray)
            .allowStrayRequests(this.allowedStrayUrls);
    }
}

// The fluent calls (Http.timeout(5), Http.withToken(...), Http.get(url)...) each start a new PendingRequest.
export interface Factory extends Fluent<Forwarded> {}
for (const name of FORWARDED) {
    (Factory.prototype as unknown as Record<string, unknown>)[name] = function (this: Factory, ...args: unknown[]) {
        const request = this.createPendingRequest() as unknown as Record<string, (...a: unknown[]) => unknown>;
        return request[name](...args);
    };
}
