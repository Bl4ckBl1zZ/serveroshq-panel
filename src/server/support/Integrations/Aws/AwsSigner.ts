/**
 * App\Support\Integrations\Aws\AwsSigner: AWS Signature Version 4
 * (docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html), checked against
 * AWS's published SigV4 test suite in tests/Feature/Integrations/AwsSignature.test.ts.
 *
 *   const signer = new AwsSigner(keyId, secret);
 *   await Http.withBody(body, 'application/x-www-form-urlencoded; charset=utf-8')
 *       .withRequestMiddleware((request) => signer.sign(request, 'eu-west-2', 'ec2', now()))
 *       .post('https://ec2.eu-west-2.amazonaws.com');
 *
 * Differences from PHP: `at` is a Date (Carbon is one); `signingKey()` returns a Buffer
 * (PHP's raw binary string); `sign()` takes and returns the HTTP client's Request.
 */
import { createHash, createHmac } from 'node:crypto';
import type { Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';

type HeaderValues = Record<string, string | string[]>;

function sha256Hex(value: string | Buffer): string {
    return createHash('sha256').update(value).digest('hex');
}

function hmac(key: string | Buffer, value: string): Buffer {
    return createHmac('sha256', key).update(value, 'utf8').digest();
}

/** PHP `rawurlencode` over bytes: everything but A-Z a-z 0-9 - _ . ~ becomes %XX. */
function rawurlencodeBytes(bytes: Buffer): string {
    let out = '';
    for (const b of bytes) {
        const c = String.fromCharCode(b);
        out += /[A-Za-z0-9\-_.~]/.test(c) ? c : '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
    return out;
}

/** PHP `rawurldecode` to bytes: a malformed `%` stays as it is. */
function rawurldecodeBytes(value: string): Buffer {
    const bytes: number[] = [];
    for (let i = 0; i < value.length; i++) {
        const c = value[i];
        if (c === '%' && /^[0-9a-fA-F]{2}$/.test(value.slice(i + 1, i + 3))) {
            bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            for (const b of Buffer.from(c, 'utf8')) bytes.push(b);
        }
    }
    return Buffer.from(bytes);
}

/** PHP `trim()` with its default characters. */
function phpTrim(value: string): string {
    return value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** strcmp-style byte order, never locale order. */
function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function pad(n: number, length = 2): string {
    return String(n).padStart(length, '0');
}

export class AwsSigner {
    static readonly ALGORITHM = 'AWS4-HMAC-SHA256';

    constructor(
        private readonly keyId: string,
        private readonly secret: string,
    ) {}

    /**
     * Adds X-Amz-Date and Authorization to a request, signing its host,
     * content type, x-amz-* headers and body.
     */
    sign(request: Request, region: string, service: string, at: Date): Request {
        request = request.withHeader('X-Amz-Date', AwsSigner.amzDate(at));
        const headers: Record<string, string[]> = {};
        for (const name of Object.keys(request.getHeaders())) {
            const lower = name.toLowerCase();
            if (lower === 'host' || lower === 'content-type' || lower.startsWith('x-amz-')) {
                headers[lower] = [...request.getHeader(name)];
            }
        }
        if (!Object.hasOwn(headers, 'host')) {
            headers.host = [request.getHost()];
        }
        const uri = parseUri(request.getUri());

        return request.withHeader(
            'Authorization',
            this.authorization(request.getMethod(), uri.path, uri.query, headers, request.bytes(), region, service, at),
        );
    }

    /** The Authorization header for a request, signing exactly the headers given. */
    authorization(method: string, path: string, query: string, headers: HeaderValues, payload: string | Buffer, region: string, service: string, at: Date): string {
        const [canonical, signed] = AwsSigner.canonicalRequest(method, path, query, headers, sha256Hex(payload));
        const scope = AwsSigner.scope(at, region, service);
        const signature = createHmac('sha256', AwsSigner.signingKey(this.secret, at, region, service))
            .update(AwsSigner.stringToSign(at, scope, canonical), 'utf8')
            .digest('hex');

        return AwsSigner.ALGORITHM + ' Credential=' + this.keyId + '/' + scope + ', SignedHeaders=' + signed + ', Signature=' + signature;
    }

    /** The canonical request and its signed headers. */
    static canonicalRequest(method: string, path: string, query: string, headers: HeaderValues, payloadHash: string): [string, string] {
        const lines: Record<string, string> = {};
        for (const [rawName, rawValues] of Object.entries(headers)) {
            const name = phpTrim(rawName).toLowerCase();
            const values = (Array.isArray(rawValues) ? rawValues : [rawValues]).map((value) => phpTrim(value).replace(/[ \t\n\v\f\r]+/g, ' '));
            lines[name] = Object.hasOwn(lines, name) ? lines[name] + ',' + values.join(',') : values.join(',');
        }
        const names = Object.keys(lines).sort(compare);
        const signed = names.join(';');
        const canonicalHeaders = names.map((name) => name + ':' + lines[name] + '\n').join('');

        return [
            [method.toUpperCase(), AwsSigner.canonicalPath(path), AwsSigner.canonicalQuery(query), canonicalHeaders, signed, payloadHash].join('\n'),
            signed,
        ];
    }

    static stringToSign(at: Date, scope: string, canonicalRequest: string): string {
        return [AwsSigner.ALGORITHM, AwsSigner.amzDate(at), scope, sha256Hex(canonicalRequest)].join('\n');
    }

    /** The derived signing key (PHP returns it as a raw binary string). */
    static signingKey(secret: string, at: Date, region: string, service: string): Buffer {
        const date = hmac('AWS4' + secret, AwsSigner.ymd(at));
        const regionKey = hmac(date, region);
        const serviceKey = hmac(regionKey, service);

        return hmac(serviceKey, 'aws4_request');
    }

    static scope(at: Date, region: string, service: string): string {
        return AwsSigner.ymd(at) + '/' + region + '/' + service + '/aws4_request';
    }

    static amzDate(at: Date): string {
        return AwsSigner.ymd(at) + 'T' + pad(at.getUTCHours()) + pad(at.getUTCMinutes()) + pad(at.getUTCSeconds()) + 'Z';
    }

    /** Every byte URI-encoded except A-Z, a-z, 0-9, hyphen, period, underscore and tilde. */
    static encode(value: string): string {
        return rawurlencodeBytes(Buffer.from(value, 'utf8'));
    }

    private static canonicalPath(path: string): string {
        if (path === '' || path === '/') {
            return '/';
        }

        return path
            .split('/')
            .map((segment) => rawurlencodeBytes(rawurldecodeBytes(segment)))
            .join('/');
    }

    private static canonicalQuery(query: string): string {
        if (query === '') {
            return '';
        }
        const pairs: [string, string][] = [];
        for (const pair of query.split('&')) {
            if (pair === '') {
                continue;
            }
            const eq = pair.indexOf('=');
            const [key, value] = eq === -1 ? [pair, ''] : [pair.slice(0, eq), pair.slice(eq + 1)];
            pairs.push([rawurlencodeBytes(rawurldecodeBytes(key)), rawurlencodeBytes(rawurldecodeBytes(value))]);
        }
        pairs.sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));

        return pairs.map((pair) => pair[0] + '=' + pair[1]).join('&');
    }

    private static ymd(at: Date): string {
        return pad(at.getUTCFullYear(), 4) + pad(at.getUTCMonth() + 1) + pad(at.getUTCDate());
    }
}
