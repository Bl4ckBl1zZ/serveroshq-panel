/**
 * Illuminate\Http\Client exceptions, with Laravel's messages.
 *
 *   try { await Http.get(url) } catch (e) { if (e instanceof ConnectionException) ... }
 *   Http.get(url).then((r) => r.throw())   // RequestException: "HTTP request returned status code 500:\n{...}\n"
 */
import type { Response } from './Response';

export class HttpClientException extends Error {
    code = 0;

    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = new.target.name;
    }
}

/** Illuminate\Http\Client\ConnectionException: no response came back (DNS, refused, timeout, TLS). */
export class ConnectionException extends HttpClientException {}

/** Illuminate\Http\Client\StrayRequestException (extends RuntimeException in PHP). */
export class StrayRequestException extends Error {
    constructor(uri: string) {
        super(`Attempted request to [${uri}] without a matching fake.`);
        this.name = 'StrayRequestException';
    }
}

/** PHP's OutOfBoundsException, thrown by an empty ResponseSequence. */
export class OutOfBoundsException extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'OutOfBoundsException';
    }
}

/** PHP's InvalidArgumentException as the client throws it. */
export class InvalidArgumentException extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InvalidArgumentException';
    }
}

/** Illuminate\Http\Client\RequestException: a 4xx/5xx response turned into an exception. */
export class RequestException extends HttpClientException {
    /** Laravel's static `$truncateAt` (120 by default, false = full message). */
    static truncateAtLength: number | false = 120;

    readonly response: Response;

    constructor(response: Response, truncateExceptionsAt: number | false | null = null) {
        super(RequestException.prepareMessage(response, truncateExceptionsAt ?? RequestException.truncateAtLength));
        this.response = response;
        this.code = response.status();
    }

    static truncate(): void {
        RequestException.truncateAtLength = 120;
    }

    static truncateAt(length: number): void {
        RequestException.truncateAtLength = length;
    }

    static dontTruncate(): void {
        RequestException.truncateAtLength = false;
    }

    private static prepareMessage(response: Response, truncateAt: number | false): string {
        const message = `HTTP request returned status code ${response.status()}`;
        const summary = typeof truncateAt === 'number' ? bodySummary(response.body(), truncateAt) : fullMessage(response);
        return summary === null ? message : `${message}:\n${summary}\n`;
    }
}

/** Guzzle `Message::bodySummary`: the first $truncateAt bytes, or null for empty or binary bodies. */
function bodySummary(body: string, truncateAt: number): string | null {
    const bytes = Buffer.from(body, 'utf8');
    if (bytes.length === 0) return null;
    let summary = bytes.subarray(0, truncateAt).toString('utf8');
    if (bytes.length > truncateAt) {
        summary = summary.replace(/�$/u, '') + ' (truncated...)';
    }
    if (/[^\p{L}\p{M}\p{N}\p{P}\p{S}\p{Z}\n\r\t]/u.test(summary)) return null;
    return summary;
}

/** Guzzle `Message::toString` for a response. */
function fullMessage(response: Response): string {
    let out = `HTTP/1.1 ${response.status()} ${response.reason()}`;
    for (const [name, values] of Object.entries(response.headers())) out += `\r\n${name}: ${values.join(', ')}`;
    return `${out}\r\n\r\n${response.body()}`;
}
