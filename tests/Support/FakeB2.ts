/**
 * Mirrors tests/Support/FakeB2.php: a small stand-in for the Backblaze B2 Native API v4
 * and its S3 endpoint, so tests never call the real ones. It keeps application keys with
 * their capabilities, buckets, file versions and the keys ServerOS makes, checks each
 * call's capability, records every call and can fail the next calls to an operation.
 *
 *   const b2 = FakeB2.install();
 *   const bucketId = b2.bucket('serveros-acme-backups');
 *   b2.failNext('b2_update_bucket', 401, FakeB2.error(401, 'unauthorized', 'nope'));
 *   await Http.withBasicAuth(FakeB2.KEY_ID, FakeB2.KEY).get('https://api.backblazeb2.com/b2api/v4/b2_authorize_account');
 *   expect(b2.bodyOf('b2_list_buckets')).toEqual({ accountId: FakeB2.ACCOUNT });
 *   expect(b2.keys).toHaveProperty(FakeB2.KEY_ID);
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { parseStr } from '@/server/httpClient/php';
import { now } from '@/server/laravel/clock';
import { intval, ltrim, strval, trim } from '@/server/laravel/php';
import { type PhpArray, arrayCast, arraySlice, arrayValues, isEmptyArray, mapStrval, phpDecoded } from './support/cloudFakeArrays';

export interface FakeB2Key {
    key: string;
    capabilities: string[];
    bucketIds: string[];
    keyName: string;
    namePrefix: string | null;
}

export interface FakeB2Call {
    method: string;
    path: string;
    body: PhpArray;
    query: Record<string, string>;
    host: string;
}

export class FakeB2 {
    static readonly KEY_ID = 'fakeb2accountkey';

    static readonly KEY = 'fake-b2-application-key-for-tests';

    static readonly ACCOUNT = 'fakeb2account';

    static readonly REGION = 'us-west-004';

    /** By key id. */
    keys: Record<string, FakeB2Key> = {};

    /** By bucket id. */
    buckets: Record<string, PhpArray> = {};

    /** Names other Backblaze accounts already use. */
    takenElsewhere: string[] = [];

    /** File versions by bucket id. */
    files: Record<string, PhpArray[]> = {};

    /** Test uploads through the S3 API. */
    uploads: { key: string; bucket: string; path: string }[] = [];

    calls: FakeB2Call[] = [];

    private failures: Record<string, { status: number; body: PhpArray }[]> = {};

    private next = 1;

    static install(strict = true): FakeB2 {
        const fake = new FakeB2();
        fake.keys[FakeB2.KEY_ID] = {
            key: FakeB2.KEY,
            capabilities: [
                'listKeys',
                'writeKeys',
                'deleteKeys',
                'listAllBucketNames',
                'listBuckets',
                'readBuckets',
                'writeBuckets',
                'deleteBuckets',
                'listFiles',
                'readFiles',
                'shareFiles',
                'writeFiles',
                'deleteFiles',
            ],
            bucketIds: [],
            keyName: 'Master Application Key',
            namePrefix: null,
        };
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ '*backblazeb2.com*': (request: Request) => fake.handle(request) });

        return fake;
    }

    accountKey(id: string, capabilities: string[], bucketIds: string[] = []): string {
        this.keys[id] = { key: 'fake-b2-key-' + id, capabilities, bucketIds, keyName: id, namePrefix: null };

        return 'fake-b2-key-' + id;
    }

    bucket(name: string, ours = true): string {
        if (!ours) {
            this.takenElsewhere.push(name);

            return '';
        }
        const id = 'b2bucket' + String(this.next++).padStart(4, '0');
        this.buckets[id] = { bucketId: id, bucketName: name, bucketType: 'allPrivate', lifecycleRules: [], bucketInfo: [], accountId: FakeB2.ACCOUNT };
        this.files[id] = [];

        return id;
    }

    file(bucketId: string, name: string, bytes: number, action = 'upload'): void {
        (this.files[bucketId] ??= []).push({ fileName: name, fileId: 'f' + this.next++, action, contentLength: bytes, uploadTimestamp: now().getTimestampMs() });
    }

    failNext(operation: string, status: number, body: PhpArray = []): this {
        (this.failures[operation] ??= []).push({ status, body });

        return this;
    }

    called(): string[] {
        return this.calls.map((call) => call.method + ' ' + call.path);
    }

    bodyOf(operation: string): PhpArray | null {
        for (const call of [...this.calls].reverse()) {
            if (call.path === operation) {
                return call.method === 'GET' ? call.query : call.body;
            }
        }

        return null;
    }

    bucketNamed(name: string): PhpArray | null {
        for (const bucket of Object.values(this.buckets)) {
            if (bucket.bucketName === name) {
                return bucket;
            }
        }

        return null;
    }

    /** The key ServerOS made last. */
    madeKey(): FakeB2Key | null {
        const made = Object.values(this.keys).filter((key) => key.keyName.startsWith('serveros-'));

        return made.length === 0 ? null : made[made.length - 1];
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const host = url.host;
        const method = request.method().toUpperCase();

        if (host.startsWith('s3.') || host.includes('.s3.')) {
            return this.s3(request, host, url.path);
        }

        const path = trim(url.path.split('/b2api/v4').join(''), '/');
        const query = phpDecoded(parseStr(url.query));
        const body: PhpArray = method === 'GET' ? [] : arrayCast(phpDecoded(request.data()));
        this.calls.push({ method, path, body, query: mapStrval(query), host });

        const failure = (this.failures[path] ?? []).shift();
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? FakeB2.error(503, 'service_unavailable', 'Service unavailable') : failure.body, failure.status);
        }

        if (path === 'b2_authorize_account') {
            return this.authorize(request, host);
        }
        if (host !== 'api004.backblazeb2.com') {
            return Http.response(FakeB2.error(400, 'bad_request', 'Use the apiUrl from b2_authorize_account'), 400);
        }
        const auth = strval(request.header('Authorization')[0] ?? '');
        const keyId = auth.startsWith('fake-b2-auth-') ? auth.substring('fake-b2-auth-'.length) : null;
        if (keyId === null || !Object.hasOwn(this.keys, keyId)) {
            return Http.response(FakeB2.error(401, 'bad_auth_token', 'Invalid authorization token'), 401);
        }
        const data: PhpArray = { ...query, ...body };

        return this.route(path, data, this.keys[keyId]);
    }

    private authorize(request: Request, host: string): FakeResponse {
        if (host !== 'api.backblazeb2.com') {
            return Http.response(FakeB2.error(400, 'bad_request', 'Wrong host'), 400);
        }
        const auth = strval(request.header('Authorization')[0] ?? '');
        const decoded = Buffer.from(auth.substring(6), 'base64').toString('utf8');
        const colon = decoded.indexOf(':');
        const [id, key] = colon === -1 ? [decoded, ''] : [decoded.substring(0, colon), decoded.substring(colon + 1)];
        if (!auth.startsWith('Basic ') || !Object.hasOwn(this.keys, id) || this.keys[id].key !== key) {
            return Http.response(FakeB2.error(401, 'unauthorized', 'Invalid application key'), 401);
        }
        const k = this.keys[id];

        return Http.response({
            accountId: FakeB2.ACCOUNT,
            apiInfo: {
                storageApi: {
                    apiUrl: 'https://api004.backblazeb2.com',
                    downloadUrl: 'https://f004.backblazeb2.com',
                    s3ApiUrl: 'https://s3.' + FakeB2.REGION + '.backblazeb2.com',
                    absoluteMinimumPartSize: 5000000,
                    recommendedPartSize: 100000000,
                    allowed: {
                        buckets: k.bucketIds.map((b) => ({ id: b, name: this.buckets[b]?.bucketName ?? null })),
                        capabilities: k.capabilities,
                        namePrefix: k.namePrefix,
                    },
                },
            },
            applicationKeyExpirationTimestamp: null,
            authorizationToken: 'fake-b2-auth-' + id,
        });
    }

    private route(operation: string, data: PhpArray, key: FakeB2Key): FakeResponse {
        const needs: Record<string, string> = {
            b2_list_buckets: 'listBuckets',
            b2_create_bucket: 'writeBuckets',
            b2_update_bucket: 'writeBuckets',
            b2_create_key: 'writeKeys',
            b2_delete_key: 'deleteKeys',
            b2_list_file_versions: 'listFiles',
        };
        const need = Object.hasOwn(needs, operation) ? needs[operation] : null;
        if (need === null) {
            return Http.response(FakeB2.error(404, 'not_found', 'No such operation'), 404);
        }
        if (!key.capabilities.includes(need)) {
            return Http.response(FakeB2.error(401, 'unauthorized', `Key is missing the ${need} capability`), 401);
        }

        switch (operation) {
            case 'b2_list_buckets':
                return Http.response({
                    buckets: Object.values(this.buckets).filter((b) => data.bucketName === undefined || data.bucketName === null || b.bucketName === data.bucketName),
                });
            case 'b2_create_bucket':
                return this.createBucket(data);
            case 'b2_update_bucket':
                return this.updateBucket(data);
            case 'b2_create_key':
                return this.createKey(data);
            case 'b2_delete_key':
                return this.deleteKey(data);
            default:
                return this.listVersions(data);
        }
    }

    private createBucket(data: PhpArray): FakeResponse {
        const name = strval(data.bucketName ?? '');
        const bytes = Buffer.byteLength(name);
        if (bytes < 6 || bytes > 63 || !/^[A-Za-z0-9-]+$/.test(name) || name.startsWith('b2-')) {
            return Http.response(FakeB2.error(400, 'bad_request', 'Invalid bucket name'), 400);
        }
        if (this.takenElsewhere.includes(name) || this.bucketNamed(name) !== null) {
            return Http.response(FakeB2.error(400, 'duplicate_bucket_name', 'Bucket name is already in use.'), 400);
        }
        const id = this.bucket(name);
        this.buckets[id] = {
            ...this.buckets[id],
            bucketType: data.bucketType ?? 'allPrivate',
            lifecycleRules: data.lifecycleRules ?? [],
            bucketInfo: data.bucketInfo ?? [],
            revision: 1,
            options: ['s3'],
        };

        return Http.response(this.buckets[id]);
    }

    private updateBucket(data: PhpArray): FakeResponse {
        const id = strval(data.bucketId ?? '');
        if (!Object.hasOwn(this.buckets, id)) {
            return Http.response(FakeB2.error(400, 'bad_bucket_id', 'Bucket does not exist'), 400);
        }
        if (Object.hasOwn(data, 'lifecycleRules')) {
            this.buckets[id].lifecycleRules = data.lifecycleRules;
        }

        return Http.response(this.buckets[id]);
    }

    private createKey(data: PhpArray): FakeResponse {
        for (const bucket of arrayValues(arrayCast(data.bucketIds ?? []))) {
            if (!Object.hasOwn(this.buckets, String(bucket))) {
                return Http.response(FakeB2.error(400, 'bad_bucket_id', 'The requested bucket ID does not match an existing bucket.'), 400);
            }
        }
        const id = '004fakeb2key' + this.next++;
        this.keys[id] = {
            key: 'fake-b2-secret-' + id,
            capabilities: arrayValues(arrayCast(data.capabilities ?? [])),
            bucketIds: arrayValues(arrayCast(data.bucketIds ?? [])),
            keyName: strval(data.keyName ?? ''),
            namePrefix: data.namePrefix ?? null,
        };

        return Http.response({
            accountId: FakeB2.ACCOUNT,
            applicationKeyId: id,
            applicationKey: this.keys[id].key,
            capabilities: this.keys[id].capabilities,
            keyName: this.keys[id].keyName,
            bucketIds: this.keys[id].bucketIds,
            options: ['s3'],
        });
    }

    private deleteKey(data: PhpArray): FakeResponse {
        const id = strval(data.applicationKeyId ?? '');
        if (!Object.hasOwn(this.keys, id)) {
            return Http.response(FakeB2.error(400, 'bad_request', 'applicationKeyId not valid'), 400);
        }
        const deleted = this.keys[id];
        delete this.keys[id];

        return Http.response({ applicationKeyId: id, keyName: deleted.keyName, capabilities: deleted.capabilities, accountId: FakeB2.ACCOUNT });
    }

    private listVersions(data: PhpArray): FakeResponse {
        const id = strval(data.bucketId ?? '');
        if (!Object.hasOwn(this.buckets, id)) {
            return Http.response(FakeB2.error(400, 'bad_bucket_id', 'Bucket does not exist'), 400);
        }
        const files = this.files[id] ?? [];
        let start = 0;
        if (data.startFileId !== undefined && data.startFileId !== null) {
            files.forEach((file, i) => {
                if (file.fileId === data.startFileId) {
                    start = i;
                }
            });
        }
        const count = Math.max(1, Math.min(10000, intval(data.maxFileCount ?? 100)));
        const page = arraySlice(files, start, count);
        const next = files[start + count] ?? null;

        return Http.response({
            files: page.map((f) => ({ ...f, accountId: FakeB2.ACCOUNT, bucketId: id })),
            nextFileName: next?.fileName ?? null,
            nextFileId: next?.fileId ?? null,
        });
    }

    private s3(request: Request, host: string, path: string): FakeResponse {
        this.calls.push({ method: request.method().toUpperCase(), path: 's3:' + host + path, body: [], query: [] as unknown as Record<string, string>, host });
        const bucket = host.includes('.s3.') ? host.split('.s3.')[0] : ltrim(path, '/').split('/')[0];
        const auth = strval(request.header('Authorization')[0] ?? '');
        const match = new RegExp('Credential=([^/]+)/\\d{8}/' + FakeB2.REGION + '/s3/aws4_request').exec(auth);
        const keyId = match === null ? null : match[1];
        const key = keyId === null ? null : Object.hasOwn(this.keys, keyId) ? this.keys[keyId] : null;
        const target = this.bucketNamed(bucket);

        let code: string | null = null;
        if (target === null) {
            code = 'NoSuchBucket';
        } else if (key === null) {
            code = 'InvalidAccessKeyId';
        } else if (!key.capabilities.includes('writeFiles') || (key.bucketIds.length > 0 && !key.bucketIds.includes(target.bucketId))) {
            code = 'AccessDenied';
        }
        if (code !== null) {
            return Http.response(`<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>Nope</Message></Error>`, code === 'NoSuchBucket' ? 404 : 403);
        }
        this.uploads.push({ key: strval(keyId), bucket, path });

        return Http.response('', 200);
    }

    static error(status: number, code: string, message: string): { status: number; code: string; message: string } {
        return { status, code, message };
    }
}
