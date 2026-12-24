/**
 * App\Support\Backups\S3Bucket (app/Support/Backups/S3Bucket.php): signed requests (SigV4) to
 * an S3-compatible bucket, from the panel itself: putting, uploading in parts, listing and
 * deleting objects. Like S3Probe, it looks the endpoint up once per instance and sends every
 * request to that address, never one in a private network unless the install allows that.
 *
 *   const bucket = new S3Bucket(destination.settings, hostResolver());
 *   await bucket.put(bucket.key('panel/backup.tar'), body);
 */
import { ConnectionException, CURLOPT_RESOLVE, Http, RequestException, type Response } from '@/server/httpClient';
import { hash, hashHmac } from '@/server/laravel/hmac';
import { report } from '@/server/log';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { parseUrl } from '@/server/support/Integrations/php';
import type { HostResolver } from '@/server/support/Monitors/HostResolver';
import type { S3Settings } from './S3Probe';

const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** html_entity_decode($value, ENT_XML1 | ENT_QUOTES): the five XML entities and numeric references. */
function xmlDecode(value: string): string {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    return value.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
        if (name !== undefined) return named[name];
        const code = hex !== undefined ? parseInt(hex, 16) : Number(dec);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    });
}

/** htmlspecialchars($value, ENT_XML1): &, < and > (no quote flag, so quotes stay). */
function xmlEscape(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** gmdate('Ymd\THis\Z'). */
function gmdate(): string {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export class S3Bucket {
    static readonly phpClass = 'App\\Support\\Backups\\S3Bucket';

    private address: string | null = null;

    constructor(
        private readonly s: S3Settings,
        private readonly resolver: HostResolver,
    ) {}

    /** The object's full key: the destination's prefix, then `path`. */
    key(path: string): string {
        return (this.s.prefix + '/' + path).replace(/^\/+|\/+$/g, '');
    }

    async put(key: string, body: string | Buffer): Promise<void> {
        await this.send('PUT', key, {}, body);
    }

    async startUpload(key: string): Promise<string> {
        const response = await this.send('POST', key, { uploads: '' });
        const m = /<UploadId>([^<]{1,1024})<\/UploadId>/.exec(response.body());
        if (m === null) throw new RuntimeException(`${this.s.endpoint} didn’t start the upload.`);

        return xmlDecode(m[1]);
    }

    /** The part's ETag, for finishUpload. */
    async uploadPart(key: string, uploadId: string, number: number, body: string | Buffer): Promise<string> {
        const etag = (await this.send('PUT', key, { partNumber: String(number), uploadId }, body)).header('ETag');
        if (etag === '') throw new RuntimeException(`${this.s.endpoint} didn’t confirm part ${number} of the upload.`);

        return etag;
    }

    /** `etags` by part number. */
    async finishUpload(key: string, uploadId: string, etags: Record<number, string> | Map<number, string>): Promise<void> {
        let parts = '';
        for (const [number, etag] of etags instanceof Map ? etags : Object.entries(etags)) {
            parts += '<Part><PartNumber>' + number + '</PartNumber><ETag>' + xmlEscape(etag) + '</ETag></Part>';
        }
        // S3 can answer 200 and still fail, with an error in the body.
        const response = await this.send('POST', key, { uploadId }, '<CompleteMultipartUpload>' + parts + '</CompleteMultipartUpload>');
        if (response.body().includes('<Error>')) throw new RuntimeException(S3Bucket.explain(response, this.s.bucket));
    }

    async abortUpload(key: string, uploadId: string): Promise<void> {
        try {
            await this.send('DELETE', key, { uploadId });
        } catch (e) {
            // An abort that fails leaves parts the bucket bills for until a lifecycle rule
            // (AbortIncompleteMultipartUpload) clears them.
            report(e);
        }
    }

    /** Every key under `prefix`. */
    async keys(prefix: string): Promise<string[]> {
        const keys: string[] = [];
        let token: string | null = null;
        const seen = new Set<string>();
        do {
            const query: Record<string, string> = { 'list-type': '2', prefix, ...(token === null ? {} : { 'continuation-token': token }) };
            const body = (await this.send('GET', '', query)).body();
            for (const m of body.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(xmlDecode(m[1]));
            const t = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(body);
            token = body.includes('<IsTruncated>true</IsTruncated>') && t !== null ? xmlDecode(t[1]) : null;
            if (token !== null) {
                // A token seen before means the pages go round in a circle.
                if (seen.has(token)) throw new RuntimeException(`${this.s.endpoint} sent a page of the list it had already sent.`);
                seen.add(token);
            }
        } while (token !== null);

        return keys;
    }

    /** The size of the object at `key` exactly, or null when there's none. */
    async size(key: string): Promise<number | null> {
        // Listed by `key` as the prefix: it sorts first, before any longer key that starts with it.
        const body = (await this.send('GET', '', { 'list-type': '2', prefix: key })).body();
        for (const [, object] of body.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
            const found = /<Key>([^<]*)<\/Key>/.exec(object);
            if (found === null || xmlDecode(found[1]) !== key) continue;
            const size = /<Size>(\d{1,19})<\/Size>/.exec(object);

            return size === null ? null : Number(size[1]);
        }

        return null;
    }

    async delete(key: string): Promise<void> {
        await this.send('DELETE', key, {});
    }

    /** The SigV4 headers for a request. Signs host, x-amz-content-sha256 and x-amz-date. */
    static sign(
        s: { region: string; access_key: string; secret_key: string },
        method: string,
        host: string,
        path: string,
        query: Record<string, string>,
        bodyHash: string,
        timestamp: string,
    ): Record<string, string> {
        const date = timestamp.slice(0, 8);
        const canonical = `${method}\n${path}\n${S3Bucket.query(query)}\nhost:${host}\nx-amz-content-sha256:${bodyHash}\nx-amz-date:${timestamp}\n\nhost;x-amz-content-sha256;x-amz-date\n${bodyHash}`;
        const scope = `${date}/${s.region}/s3/aws4_request`;
        const toSign = `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n` + hash('sha256', canonical);

        let key = hashHmac('sha256', date, 'AWS4' + s.secret_key, true);
        key = hashHmac('sha256', s.region, key, true);
        key = hashHmac('sha256', 's3', key, true);
        key = hashHmac('sha256', 'aws4_request', key, true);

        return {
            'x-amz-date': timestamp,
            'x-amz-content-sha256': bodyHash,
            Authorization: `AWS4-HMAC-SHA256 Credential=${s.access_key}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=` + hashHmac('sha256', toSign, key),
        };
    }

    /** What went wrong, in words, from a failed answer. */
    static explain(response: Response, bucket: string): string {
        const match = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(response.body());
        const code = match ? match[1] : null;

        switch (code) {
            case 'NoSuchBucket':
                return `There's no bucket called ${bucket} there.`;
            case 'InvalidAccessKeyId':
            case 'SignatureDoesNotMatch':
                return 'Those keys were turned down. Check the access key and secret.';
            case 'AccessDenied':
                return `The keys can't write to ${bucket}.`;
            case 'AuthorizationHeaderMalformed':
            case 'IllegalLocationConstraintException':
                return 'The region looks wrong for this bucket.';
            default:
                // Only codes it knows: the storage's own words can repeat the access key it was sent.
                return `The storage answered HTTP ${response.status()}.`;
        }
    }

    /** The canonical query string: names sorted (ksort SORT_STRING), both sides rawurlencoded. */
    private static query(query: Record<string, string>): string {
        return Object.keys(query)
            .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
            .map((name) => rawurlencode(name) + '=' + rawurlencode(query[name]))
            .join('&');
    }

    private async send(method: string, key: string, query: Record<string, string>, body: string | Buffer = ''): Promise<Response> {
        const s = this.s;
        const host = s.path_style ? s.endpoint : `${s.bucket}.${s.endpoint}`;
        let path = '/' + (s.path_style ? s.bucket + '/' : '') + key.split('/').map(rawurlencode).join('/');
        if (key === '' && s.path_style) path = '/' + s.bucket;
        const parts = parseUrl(`https://${host}`);
        const name = String(parts?.host ?? '');
        const port = parts?.port ?? 443;
        this.address ??= await this.resolve(name);

        const empty = typeof body === 'string' ? body === '' : body.length === 0;
        const headers = S3Bucket.sign(s, method, host, path, query, empty ? EMPTY_HASH : hash('sha256', body), gmdate());
        const url = `https://${host}${path}` + (Object.keys(query).length === 0 ? '' : '?' + S3Bucket.query(query));

        let response: Response;
        try {
            let request = Http.withHeaders(headers).timeout(300);
            if (method === 'PUT' || method === 'POST') request = request.withBody(body, 'application/octet-stream');
            response = await request.withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: [`${name}:${port}:${this.address}`] } }).send(method, url);
        } catch (e) {
            if (e instanceof ConnectionException) throw new RuntimeException(`Couldn't reach ${s.endpoint}.`);
            if (e instanceof RequestException) throw new RuntimeException(S3Bucket.explain(e.response, s.bucket));
            throw e;
        }

        if (!response.successful()) throw new RuntimeException(S3Bucket.explain(response, this.s.bucket));

        return response;
    }

    private async resolve(name: string): Promise<string> {
        const addresses = name === '' ? [] : await this.resolver.resolveOnLan(name);
        if (addresses.length === 0) throw new RuntimeException(`Couldn't reach ${this.s.endpoint}, or it points into a private network.`);

        return addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
    }
}
