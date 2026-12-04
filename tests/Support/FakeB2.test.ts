import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { freezeTime, travelBack } from '@/server/laravel/clock';
import { FakeB2 } from './FakeB2';

const authorizeUrl = 'https://api.backblazeb2.com/b2api/v4/b2_authorize_account';
const api = 'https://api004.backblazeb2.com/b2api/v4/';

afterEach(() => {
    resetHttpFakes();
    travelBack();
});

async function authorize(id: string = FakeB2.KEY_ID, key: string = FakeB2.KEY): Promise<string> {
    const response = await Http.withBasicAuth(id, key).get(authorizeUrl);

    return response.json('authorizationToken') as string;
}

describe('FakeB2', () => {
    test('authorizes an application key and refuses a wrong one', async () => {
        const fake = FakeB2.install();

        const ok = await Http.withBasicAuth(FakeB2.KEY_ID, FakeB2.KEY).get(authorizeUrl);
        expect(ok.status()).toBe(200);
        expect(ok.json('accountId')).toBe(FakeB2.ACCOUNT);
        expect(ok.json('authorizationToken')).toBe('fake-b2-auth-fakeb2accountkey');
        expect(ok.json('apiInfo.storageApi')).toMatchObject({ apiUrl: 'https://api004.backblazeb2.com', s3ApiUrl: 'https://s3.us-west-004.backblazeb2.com', allowed: { buckets: [], namePrefix: null } });

        const wrong = await Http.withBasicAuth(FakeB2.KEY_ID, 'fake-b2-wrong-key-for-tests').get(authorizeUrl);
        expect(wrong.status()).toBe(401);
        expect(wrong.json()).toEqual({ status: 401, code: 'unauthorized', message: 'Invalid application key' });
        expect(fake.called()).toEqual(['GET b2_authorize_account', 'GET b2_authorize_account']);
        expect(fake.calls[0].host).toBe('api.backblazeb2.com');
        expect(fake.calls[0].query).toEqual([]);
        expect(fake.bodyOf('b2_authorize_account')).toEqual([]);
    });

    test('lists buckets, needs the apiUrl host and a known auth token', async () => {
        const fake = FakeB2.install();
        fake.bucket('serveros-acme-backups');
        fake.bucket('other-bucket');
        const token = await authorize();

        const listed = await Http.withHeaders({ Authorization: token }).post(api + 'b2_list_buckets', { accountId: FakeB2.ACCOUNT, bucketName: 'other-bucket' });
        expect(listed.json('buckets')).toEqual([{ bucketId: 'b2bucket0002', bucketName: 'other-bucket', bucketType: 'allPrivate', lifecycleRules: [], bucketInfo: [], accountId: FakeB2.ACCOUNT }]);
        expect(fake.bodyOf('b2_list_buckets')).toEqual({ accountId: FakeB2.ACCOUNT, bucketName: 'other-bucket' });

        const wrongHost = await Http.withHeaders({ Authorization: token }).post('https://api.backblazeb2.com/b2api/v4/b2_list_buckets', {});
        expect(wrongHost.status()).toBe(400);
        expect(wrongHost.json('message')).toBe('Use the apiUrl from b2_authorize_account');

        const badToken = await Http.withHeaders({ Authorization: 'nope' }).post(api + 'b2_list_buckets', {});
        expect(badToken.json()).toEqual({ status: 401, code: 'bad_auth_token', message: 'Invalid authorization token' });
    });

    test('checks each call’s capability', async () => {
        const fake = FakeB2.install();
        const secret = fake.accountKey('readonly', ['listBuckets']);
        const token = await authorize('readonly', secret);

        const denied = await Http.withHeaders({ Authorization: token }).post(api + 'b2_create_key', { keyName: 'serveros-x' });
        expect(denied.status()).toBe(401);
        expect(denied.json('message')).toBe('Key is missing the writeKeys capability');
        expect((await Http.withHeaders({ Authorization: token }).post(api + 'b2_nope', {})).json('code')).toBe('not_found');
    });

    test('creates buckets with the name rules and echoes empty settings as lists', async () => {
        const fake = FakeB2.install();
        fake.bucket('taken-elsewhere', false);
        const b2 = Http.withHeaders({ Authorization: await authorize() });

        expect((await b2.post(api + 'b2_create_bucket', { bucketName: 'b2-nope1' })).json('message')).toBe('Invalid bucket name');
        expect((await b2.post(api + 'b2_create_bucket', { bucketName: 'taken-elsewhere' })).json('code')).toBe('duplicate_bucket_name');

        const created = await b2.post(api + 'b2_create_bucket', { accountId: FakeB2.ACCOUNT, bucketName: 'serveros-acme-backups', bucketType: 'allPrivate', bucketInfo: {} });
        expect(created.body()).toContain('"bucketInfo":[]');
        expect(created.json()).toEqual({
            bucketId: 'b2bucket0001',
            bucketName: 'serveros-acme-backups',
            bucketType: 'allPrivate',
            lifecycleRules: [],
            bucketInfo: [],
            accountId: FakeB2.ACCOUNT,
            revision: 1,
            options: ['s3'],
        });

        const rules = [{ fileNamePrefix: '', daysFromHidingToDeleting: 1, daysFromUploadingToHiding: null }];
        const updated = await b2.post(api + 'b2_update_bucket', { bucketId: 'b2bucket0001', lifecycleRules: rules });
        expect(updated.json('lifecycleRules')).toEqual(rules);
        expect(fake.bucketNamed('serveros-acme-backups')!.lifecycleRules).toEqual(rules);
    });

    test('makes and deletes keys, and madeKey is the last serveros- key', async () => {
        const fake = FakeB2.install();
        const bucketId = fake.bucket('serveros-acme-backups');
        const b2 = Http.withHeaders({ Authorization: await authorize() });

        expect((await b2.post(api + 'b2_create_key', { bucketIds: ['missing'] })).json('code')).toBe('bad_bucket_id');
        const made = await b2.post(api + 'b2_create_key', { accountId: FakeB2.ACCOUNT, keyName: 'serveros-acme-backups', capabilities: ['listFiles', 'writeFiles'], bucketIds: [bucketId] });
        expect(made.json()).toEqual({
            accountId: FakeB2.ACCOUNT,
            applicationKeyId: '004fakeb2key2',
            applicationKey: 'fake-b2-secret-004fakeb2key2',
            capabilities: ['listFiles', 'writeFiles'],
            keyName: 'serveros-acme-backups',
            bucketIds: [bucketId],
            options: ['s3'],
        });
        expect(fake.madeKey()).toEqual({ key: 'fake-b2-secret-004fakeb2key2', capabilities: ['listFiles', 'writeFiles'], bucketIds: [bucketId], keyName: 'serveros-acme-backups', namePrefix: null });

        const deleted = await b2.post(api + 'b2_delete_key', { applicationKeyId: '004fakeb2key2' });
        expect(deleted.json('keyName')).toBe('serveros-acme-backups');
        expect(fake.madeKey()).toBeNull();
        expect((await b2.post(api + 'b2_delete_key', { applicationKeyId: '004fakeb2key2' })).json('message')).toBe('applicationKeyId not valid');
        expect(fake.keys).toHaveProperty(FakeB2.KEY_ID);
    });

    test('lists file versions a page at a time', async () => {
        freezeTime();
        const fake = FakeB2.install();
        const bucketId = fake.bucket('serveros-acme-backups');
        fake.file(bucketId, 'a.tar', 10);
        fake.file(bucketId, 'b.tar', 20, 'hide');
        fake.file(bucketId, 'c.tar', 30);
        const b2 = Http.withHeaders({ Authorization: await authorize() });

        const first = await b2.post(api + 'b2_list_file_versions', { bucketId, maxFileCount: 2 });
        expect(first.json('files.1')).toMatchObject({ fileName: 'b.tar', fileId: 'f3', action: 'hide', contentLength: 20, accountId: FakeB2.ACCOUNT, bucketId });
        expect(first.json('nextFileId')).toBe('f4');
        const second = await b2.get(api + 'b2_list_file_versions', { bucketId, startFileId: 'f4', maxFileCount: 2 });
        expect(second.json('files')).toHaveLength(1);
        expect(second.json('nextFileName')).toBeNull();
        expect(fake.bodyOf('b2_list_file_versions')).toEqual({ bucketId, startFileId: 'f4', maxFileCount: '2' });
    });

    test('failNext answers once with the default error', async () => {
        const fake = FakeB2.install();
        fake.failNext('b2_list_buckets', 503).failNext('b2_update_bucket', 401, FakeB2.error(401, 'unauthorized', 'nope'));
        const b2 = Http.withHeaders({ Authorization: await authorize() });

        const failed = await b2.post(api + 'b2_list_buckets', { accountId: FakeB2.ACCOUNT });
        expect(failed.status()).toBe(503);
        expect(failed.json()).toEqual({ status: 503, code: 'service_unavailable', message: 'Service unavailable' });
        expect((await b2.post(api + 'b2_list_buckets', { accountId: FakeB2.ACCOUNT })).status()).toBe(200);
        expect((await b2.post(api + 'b2_update_bucket', {})).json('message')).toBe('nope');
    });

    test('the S3 endpoint checks the bucket, the key and its reach', async () => {
        const fake = FakeB2.install();
        const bucketId = fake.bucket('serveros-acme-backups');
        fake.accountKey('writer', ['writeFiles'], [bucketId]);
        fake.accountKey('lister', ['listFiles']);
        const sign = (id: string) => ({ Authorization: `AWS4-HMAC-SHA256 Credential=${id}/20261127/us-west-004/s3/aws4_request, SignedHeaders=host, Signature=abc` });
        const s3 = 'https://s3.us-west-004.backblazeb2.com/';

        const missing = await Http.withHeaders(sign('writer')).put(s3 + 'nope/x.txt');
        expect(missing.status()).toBe(404);
        expect(missing.body()).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>NoSuchBucket</Code><Message>Nope</Message></Error>');
        expect((await Http.withHeaders(sign('stranger')).put(s3 + 'serveros-acme-backups/x.txt')).body()).toContain('<Code>InvalidAccessKeyId</Code>');
        expect((await Http.withHeaders(sign('lister')).put(s3 + 'serveros-acme-backups/x.txt')).status()).toBe(403);

        const ok = await Http.withHeaders(sign('writer')).put('https://serveros-acme-backups.s3.us-west-004.backblazeb2.com/serveros-test.txt');
        expect(ok.status()).toBe(200);
        expect(fake.uploads).toEqual([{ key: 'writer', bucket: 'serveros-acme-backups', path: '/serveros-test.txt' }]);
        expect(fake.called()).toContain('PUT s3:serveros-acme-backups.s3.us-west-004.backblazeb2.com/serveros-test.txt');
    });
});
