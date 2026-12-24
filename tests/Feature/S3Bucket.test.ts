/** tests/Feature/S3BucketTest.php */
import { beforeEach, expect, test } from 'vitest';
import { CURLOPT_RESOLVE, Http, type HttpOptions, type Request as ClientRequest } from '@/server/httpClient';
import { parseStr } from '@/server/httpClient/php';
import { app } from '@/server/laravel/container';
import { hash } from '@/server/laravel/hmac';
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import { S3Bucket } from '@/server/support/Backups/S3Bucket';
import { S3Probe, type S3Settings } from '@/server/support/Backups/S3Probe';
import { HostResolver, hostResolver } from '@/server/support/Monitors/HostResolver';
import { config, pestTest } from '@tests/harness';
import { FakeS3Bucket } from '@tests/Support/FakeS3Bucket';

beforeEach(() => {
    config({ 'serveros.edition': 'self-hosted' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return host.includes('nowhere') ? [] : ['52.95.150.10'];
            }
        })(),
    );
});

function bucketSettings(pathStyle = false, endpoint = 'storage.example.com'): S3Settings {
    return { endpoint, region: 'auto', bucket: 'panel-test', access_key: 'test-access', secret_key: 'test-secret', path_style: pathStyle, prefix: 'team' };
}

/** The signature for the request as it was really sent: its Host header, path and query. */
function signedAsSent(request: ClientRequest): string {
    const uri = new URL(request.getUri());
    const query = parseStr(uri.search.replace(/^\?/, '')) as Record<string, string>;

    return S3Bucket.sign(
        { region: 'auto', access_key: 'test-access', secret_key: 'test-secret' },
        request.getMethod(),
        request.getHeaderLine('Host'),
        uri.pathname,
        query,
        request.getHeaderLine('x-amz-content-sha256'),
        request.getHeaderLine('x-amz-date'),
    ).Authorization;
}

async function thrown(work: () => Promise<unknown>): Promise<Error> {
    try {
        await work();
    } catch (e) {
        return e as Error;
    }
    throw new Error('Nothing was thrown.');
}

test('listing and other S3 requests are signed the AWS way', () => {
    // The "GET Bucket (List Objects)" example in AWS's Signature Version 4 docs.
    const headers = S3Bucket.sign(
        { region: 'us-east-1', access_key: 'AKIAIOSFODNN7EXAMPLE', secret_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
        'GET',
        'examplebucket.s3.amazonaws.com',
        '/',
        { prefix: 'J', 'max-keys': '2' },
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        '20130524T000000Z',
    );

    expect(headers.Authorization.endsWith('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')).toBe(true);
    // The destination check signs its PUT the same way as before.
    expect(S3Probe.make().sign({ region: 'us-east-1', access_key: 'a', secret_key: 's' }, 'h', '/k', 'body', '20130524T000000Z')).toEqual(
        S3Bucket.sign({ region: 'us-east-1', access_key: 'a', secret_key: 's' }, 'PUT', 'h', '/k', {}, hash('sha256', 'body'), '20130524T000000Z'),
    );
});

test('objects go in, in parts, are listed and removed, under the destination’s prefix', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(), hostResolver());

    await bucket.put(bucket.key('a/one.bin'), 'one');
    const id = await bucket.startUpload(bucket.key('a/two.bin'));
    const etags = { 1: await bucket.uploadPart(bucket.key('a/two.bin'), id, 1, 'tw'), 2: await bucket.uploadPart(bucket.key('a/two.bin'), id, 2, 'o') };
    await bucket.finishUpload(bucket.key('a/two.bin'), id, etags);

    expect(fake.objects).toEqual({ 'team/a/one.bin': 'one', 'team/a/two.bin': 'two' });
    expect(await bucket.keys('team/a/')).toEqual(['team/a/one.bin', 'team/a/two.bin']);
    for (const request of ['PUT /team/a/one.bin', 'POST /team/a/two.bin?uploads=', 'PUT /team/a/two.bin?partNumber=1&uploadId=upload-0', 'GET /?list-type=2&prefix=team%2Fa%2F']) {
        expect(fake.requests).toContain(request);
    }
    Http.assertSent((r: ClientRequest) => r.url().startsWith('https://panel-test.storage.example.com/') && (r.header('Authorization')[0] ?? '').includes('Credential=test-access/'));

    await bucket.delete('team/a/one.bin');
    expect(Object.keys(fake.objects)).toEqual(['team/a/two.bin']);
});

test('a path-style bucket has its name in the path', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(true), hostResolver());

    await bucket.put('team/x', 'x');
    await bucket.keys('team/');

    expect(fake.requests).toEqual(['PUT /panel-test/team/x', 'GET /panel-test?list-type=2&prefix=team%2F']);
});

test('the storage’s errors come back in words, a 200 with an error included', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(), hostResolver());

    fake.fail = (r, q) =>
        q.uploadId !== undefined && r.method() === 'POST'
            ? Http.response('<Error><Code>InternalError</Code></Error>', 200)
            : r.method() === 'PUT'
              ? Http.response('<Error><Code>AccessDenied</Code></Error>', 403)
              : null;

    let e = await thrown(() => bucket.put('team/x', 'x'));
    expect(e.name).toBe('RuntimeException');
    expect(e.message).toContain("The keys can't write to panel-test.");
    e = await thrown(() => bucket.finishUpload('team/x', 'upload-9', { 1: '"e"' }));
    expect(e.name).toBe('RuntimeException');
    expect(e.message).toContain('The storage answered HTTP 200 (InternalError).');

    // An abort that fails doesn't hide what went wrong first.
    fake.fail = () => Http.response('', 500);
    await bucket.abortUpload('team/x', 'upload-9');
    expect(fake.requests.at(-1)).toBe('DELETE /team/x?uploadId=upload-9');
});

test('an endpoint that can’t be looked up is refused before anything is sent', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(false, 'nowhere.example.com'), hostResolver());

    const e = await thrown(() => bucket.put('team/x', 'x'));
    expect(e.name).toBe('RuntimeException');
    expect(e.message).toContain("Couldn't reach nowhere.example.com, or it points into a private network.");
    expect(fake.requests).toEqual([]);
});

pestTest(
    'an endpoint with its own port signs the Host that is sent, and is reached on that port',
    { 'virtual-hosted': [false, 'panel-test.storage.example.com'], 'path-style': [true, 'storage.example.com'] },
    async (pathStyle: boolean, host: string) => {
        const sent: [ClientRequest, HttpOptions][] = [];
        Http.fake((request: ClientRequest, options: HttpOptions) => {
            sent.push([request, options]);

            return Http.response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
        });
        const bucket = new S3Bucket(bucketSettings(pathStyle, 'storage.example.com:9000'), hostResolver());

        await bucket.put('team/x', 'x');
        await bucket.keys('team/');

        expect(sent).toHaveLength(2);
        for (const [request, options] of sent) {
            expect(request.getHeaderLine('Host')).toBe(`${host}:9000`);
            expect(request.header('Authorization')[0]).toBe(signedAsSent(request));
            expect(options.curl?.[CURLOPT_RESOLVE]).toEqual([`${host}:9000:52.95.150.10`]);
        }
    },
);

test('an endpoint typed with :443 is saved without it, so its requests sign the Host that is sent', async () => {
    Http.fake({ '*': Http.response('') });
    const data = await BackupDestinations.make().s3({
        name: 'Panel',
        endpoint: 'https://storage.example.com:443/',
        region: 'auto',
        bucket: 'panel-test',
        access_key: 'test-access',
        secret_key: 'test-secret',
    });
    const sent = Http.recorded().map(([request]) => request);

    expect(data.settings.endpoint).toBe('storage.example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0].getHeaderLine('Host')).toBe('panel-test.storage.example.com');
    expect(sent[0].header('Authorization')[0]).toBe(signedAsSent(sent[0]));
});

test('an object’s size is read from the list, for its exact key only', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(), hostResolver());
    fake.objects = { 'team/a.tar.enc.old': 'a longer one', 'team/a&b.tar.enc': 'four', 'team/c.tar.enc': '' };

    expect(await bucket.size('team/a.tar.enc')).toBeNull();
    expect(await bucket.size('team/a&b.tar.enc')).toBe(4);
    expect(await bucket.size('team/c.tar.enc')).toBe(0);
    expect(fake.requests[0]).toBe('GET /?list-type=2&prefix=team%2Fa.tar.enc');
});

test('listing follows continuation tokens, and stops if the storage sends one it sent before', async () => {
    const fake = FakeS3Bucket.fake();
    const bucket = new S3Bucket(bucketSettings(), hostResolver());
    const page = (keys: string, next: string | null) =>
        Http.response(
            '<ListBucketResult><IsTruncated>' +
                (next === null ? 'false' : 'true') +
                '</IsTruncated>' +
                keys +
                (next === null ? '' : '<NextContinuationToken>' + next + '</NextContinuationToken>') +
                '</ListBucketResult>',
        );
    fake.fail = (r, q) => {
        if (r.method() !== 'GET') return null;
        switch (q['continuation-token'] ?? null) {
            case null:
                return page('<Contents><Key>team/a&amp;1</Key></Contents>', 't+/=&amp;2');
            case 't+/=&2':
                return page('<Contents><Key>team/b</Key></Contents>', null);
            default:
                throw new Error('UnhandledMatchError');
        }
    };

    expect(await bucket.keys('team/')).toEqual(['team/a&1', 'team/b']);
    expect(fake.requests).toEqual(['GET /?list-type=2&prefix=team%2F', 'GET /?continuation-token=t%2B%2F%3D%262&list-type=2&prefix=team%2F']);

    // A, B, A: pages that go round in a circle, not only the same token twice in a row.
    fake.requests = [];
    fake.fail = (r, q) => {
        if (r.method() !== 'GET') return null;
        switch (q['continuation-token'] ?? null) {
            case null:
            case 'B':
                return page('<Contents><Key>team/x</Key></Contents>', 'A');
            case 'A':
                return page('<Contents><Key>team/y</Key></Contents>', 'B');
            default:
                throw new Error('UnhandledMatchError');
        }
    };
    const e = await thrown(() => bucket.keys('team/'));
    expect(e.name).toBe('RuntimeException');
    expect(e.message).toContain('storage.example.com sent a page of the list it had already sent.');
    expect(fake.requests).toHaveLength(3);
});
