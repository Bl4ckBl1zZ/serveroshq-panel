/**
 * The values fakes hand back: Factory::response() (a canned response), Factory::failedConnection()
 * (a connection that never answers) and ResponseSequence (responses in turn).
 *
 *   Http.fake({ 'api.github.com/*': Http.response({ id: 1 }, 201, { 'X-RateLimit-Remaining': '10' }) });
 *   Http.fake({ 'x.test/*': Http.sequence().push('a').pushStatus(404).pushFailedConnection() });
 *   Http.fake({ 'x.test/*': Http.failedConnection() });   // ConnectionException "cURL error 6: Could not resolve host: x.test ..."
 */
import { readFileSync } from 'node:fs';
import { InvalidArgumentException, OutOfBoundsException } from './exceptions';
import { type HeaderList, parseUri } from './message';
import { phpJsonEncode } from './php';
import type { Request } from './Request';

/** A canned response (PHP: a fulfilled promise of a PSR-7 response). */
export class FakeResponse {
    constructor(
        readonly status: number,
        readonly headers: HeaderList,
        readonly body: Buffer | string,
    ) {}
}

/** A failed connection (PHP: a rejected promise with Guzzle's ConnectException). */
export class FailedConnection {
    constructor(readonly message: string) {}
}

function headerValue(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return Number.isNaN(value) ? 'NAN' : value > 0 ? 'INF' : '-INF';
    if (value === true) return '1';
    if (value === false) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return String(value);
    throw new InvalidArgumentException('HTTP fake response header values must be scalar, null, Laravel Stringable, or arrays of scalar, null, or Laravel Stringable values.');
}

/** Factory::response($body, $status, $headers). Arrays and objects become JSON with `Content-Type: application/json`. */
export function fakeResponse(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): FakeResponse {
    const list: HeaderList = [];
    const set = (name: string, values: string[]) => {
        const i = list.findIndex(([n]) => n.toLowerCase() === name.toLowerCase());
        if (i === -1) list.push([name, values]);
        else list[i] = [name, values];
    };
    for (const [name, value] of Object.entries(headers)) {
        set(name, Array.isArray(value) ? (value.length === 0 ? [''] : value.map(headerValue)) : [headerValue(value)]);
    }
    let content: Buffer | string;
    if (body === null || body === undefined) {
        content = '';
    } else if (typeof body === 'string' || Buffer.isBuffer(body)) {
        content = body;
    } else if (typeof body === 'object') {
        content = phpJsonEncode(body);
        set('Content-Type', ['application/json']);
    } else {
        throw new InvalidArgumentException('HTTP fake response body must be a string, array, stream resource, Psr\\Http\\Message\\StreamInterface, or null.');
    }
    return new FakeResponse(status, list, content);
}

/** Factory::failedConnection($message): a stub that fails like a host that can't be resolved. */
export function failedConnection(message: string | null = null): (request: Request) => FailedConnection {
    return (request: Request) =>
        new FailedConnection(
            message ?? `cURL error 6: Could not resolve host: ${parseUri(request.url()).host} (see https://curl.haxx.se/libcurl/c/libcurl-errors.html) for ${request.url()}.`,
        );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SequenceItem = FakeResponse | ((request: Request) => any);

/** Illuminate\Http\Client\ResponseSequence. */
export class ResponseSequence {
    private responses: SequenceItem[];
    private failWhenEmpty = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private emptyResponse: any = null;

    constructor(responses: SequenceItem[] = []) {
        this.responses = [...responses];
    }

    push(body: unknown = null, status = 200, headers: Record<string, unknown> = {}): this {
        return this.pushResponse(fakeResponse(body, status, headers));
    }

    pushStatus(status: number, headers: Record<string, unknown> = {}): this {
        return this.pushResponse(fakeResponse('', status, headers));
    }

    pushFile(filePath: string, status = 200, headers: Record<string, unknown> = {}): this {
        return this.pushResponse(fakeResponse(readFileSync(filePath, 'utf8'), status, headers));
    }

    pushFailedConnection(message: string | null = null): this {
        return this.pushResponse(failedConnection(message));
    }

    pushResponse(response: SequenceItem): this {
        this.responses.push(response);
        return this;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    whenEmpty(response: any): this {
        this.failWhenEmpty = false;
        this.emptyResponse = response;
        return this;
    }

    dontFailWhenEmpty(): this {
        return this.whenEmpty(fakeResponse());
    }

    isEmpty(): boolean {
        return this.responses.length === 0;
    }

    /** PHP `__invoke`: the next response. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    invoke(request: Request): any {
        if (this.failWhenEmpty && this.isEmpty()) {
            throw new OutOfBoundsException('A request was made, but the response sequence is empty.');
        }
        if (!this.failWhenEmpty && this.isEmpty()) {
            const empty = this.emptyResponse ?? fakeResponse();
            return typeof empty === 'function' ? empty() : empty;
        }
        const response = this.responses.shift() as SequenceItem;
        return typeof response === 'function' ? response(request) : response;
    }
}
