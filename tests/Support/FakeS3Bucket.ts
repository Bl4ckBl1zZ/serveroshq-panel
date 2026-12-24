/**
 * Mirrors tests/Support/FakeS3Bucket.php: an S3-compatible bucket in memory, so tests never
 * call a real one: put, multipart uploads, ListObjectsV2 and delete. It records every request
 * as "METHOD /path?query", and `fail` can answer some requests itself.
 *
 *   const fake = FakeS3Bucket.fake();
 *   fake.fail = (request, query) => (request.method() === 'PUT' ? Http.response('<Error><Code>AccessDenied</Code></Error>', 403) : null);
 *   expect(fake.objects).toEqual({ 'team/a/one.bin': 'one' });
 */
import { type FakeValue, Http, type Request } from '@/server/httpClient';
import { parseStr } from '@/server/httpClient/php';

/** htmlspecialchars($value, ENT_XML1). */
const xmlEscape = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class FakeS3Bucket {
    /** By key. */
    objects: Record<string, string> = {};

    /** Parts by upload id. */
    uploads: Record<string, Record<number, string>> = {};

    requests: string[] = [];

    private uploadIds = 0;

    fail: ((request: Request, query: Record<string, string>) => FakeValue | null) | null = null;

    static fake(): FakeS3Bucket {
        const bucket = new FakeS3Bucket();
        Http.fake((request: Request) => bucket.answer(request));

        return bucket;
    }

    private answer(request: Request): FakeValue {
        const url = new URL(request.url());
        const rawQuery = url.search.startsWith('?') ? url.search.slice(1) : '';
        const query = parseStr(rawQuery) as Record<string, string>;
        const key = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        this.requests.push(request.method() + ' ' + url.pathname + (url.search !== '' ? '?' + rawQuery : ''));
        if (this.fail !== null) {
            const response = this.fail(request, query);
            if (response !== null && response !== undefined) return response;
        }

        if (request.method() === 'POST' && Object.prototype.hasOwnProperty.call(query, 'uploads')) {
            const id = 'upload-' + this.uploadIds++;
            this.uploads[id] = {};

            return Http.response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
        }
        if (query.uploadId !== undefined && this.uploads[query.uploadId] === undefined) {
            // Finished or called off: S3 no longer knows the upload.
            return Http.response('<Error><Code>NoSuchUpload</Code></Error>', 404);
        }
        if (request.method() === 'PUT' && query.partNumber !== undefined) {
            this.uploads[query.uploadId][Number(query.partNumber)] = request.bytes().toString('latin1');

            return Http.response('', 200, { ETag: '"etag-' + query.partNumber + '"' });
        }
        if (request.method() === 'POST' && query.uploadId !== undefined) {
            const parts = this.uploads[query.uploadId];
            this.objects[key] = Object.keys(parts)
                .map(Number)
                .sort((a, b) => a - b)
                .map((n) => parts[n])
                .join('');
            delete this.uploads[query.uploadId];

            return Http.response('<CompleteMultipartUploadResult></CompleteMultipartUploadResult>');
        }
        if (request.method() === 'PUT') {
            this.objects[key] = request.bytes().toString('latin1');

            return Http.response('');
        }
        if (request.method() === 'GET') {
            const keys = Object.keys(this.objects).filter((k) => k.startsWith(query.prefix ?? ''));

            return Http.response(
                '<ListBucketResult><IsTruncated>false</IsTruncated>' + keys.map((k) => '<Contents><Key>' + xmlEscape(k) + '</Key><Size>' + this.objects[k].length + '</Size></Contents>').join('') + '</ListBucketResult>',
            );
        }
        if (request.method() === 'DELETE' && query.uploadId !== undefined) {
            delete this.uploads[query.uploadId];

            return Http.response('', 204);
        }
        delete this.objects[key];

        return Http.response('', 204);
    }
}
