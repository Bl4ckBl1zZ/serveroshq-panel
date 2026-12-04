import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { travelBack, travelTo } from '@/server/laravel/clock';
import { FakeCloudflare } from './FakeCloudflare';
import { FakeR2 } from './FakeR2';

const api = 'https://api.cloudflare.com/client/v4/';
const buckets = `${api}accounts/${FakeR2.ACCOUNT}/r2/buckets`;
const r2 = (token: string = FakeR2.TOKEN) => Http.withToken(token);

afterEach(() => {
    resetHttpFakes();
    travelBack();
});

describe('FakeR2', () => {
    test('lists the token’s accounts and the jurisdiction’s buckets', async () => {
        travelTo('2026-11-27T10:00:00Z');
        const fake = FakeR2.install(new FakeCloudflare());
        fake.bucket('serveros-acme-backups');
        fake.bucket('serveros-acme-eu', 'eu');

        const accounts = await r2().get(api + 'accounts');
        expect(accounts.json()).toEqual({ success: true, errors: [], messages: [], result: [{ id: FakeR2.ACCOUNT, name: 'Acme' }], result_info: { page: 1, per_page: 50, total_pages: 1 } });

        const listed = await r2().get(buckets, { per_page: 5 });
        expect(listed.json('result')).toEqual({
            buckets: [{ name: 'serveros-acme-backups', creation_date: '2026-11-27T10:00:00Z', location: 'weur', jurisdiction: 'default', storage_class: 'Standard' }],
        });
        expect(listed.json('result_info')).toEqual({ cursor: '', per_page: 5 });
        const eu = await r2().withHeaders({ 'cf-r2-jurisdiction': 'eu' }).get(buckets);
        expect(eu.json('result.buckets.0.name')).toBe('serveros-acme-eu');
        expect(fake.called()).toEqual(['GET accounts', `GET accounts/${FakeR2.ACCOUNT}/r2/buckets`, `GET accounts/${FakeR2.ACCOUNT}/r2/buckets`]);
        expect(fake.calls[2].jurisdiction).toBe('eu');
        expect(fake.calls[0].query).toEqual([]);
    });

    test('refuses unknown tokens, other accounts and tokens without R2', async () => {
        const fake = FakeR2.install();
        fake.token('no-r2-token', null, false);

        const unknown = await r2('nope').get(api + 'accounts');
        expect(unknown.status()).toBe(403);
        expect(unknown.json()).toEqual(FakeCloudflare.error(10000, 'Authentication error'));
        expect((await r2().get(`${api}accounts/cd34cd34cd34cd34cd34cd34cd34cd34/r2/buckets`)).json('errors.0')).toEqual({ code: 9109, message: 'Unauthorized to access requested resource' });
        expect((await r2('no-r2-token').get(buckets)).json('errors.0.code')).toBe(10000);
    });

    test('creates buckets with the default lifecycle and sets rules', async () => {
        const fake = FakeR2.install();

        expect((await r2().post(buckets, { name: 'Bad_Name' })).json('errors.0')).toEqual({ code: 10005, message: 'The bucket name is not valid.' });
        const created = await r2().withHeaders({ 'cf-r2-jurisdiction': 'eu' }).post(buckets, { name: 'serveros-acme-backups', locationHint: 'eeur' });
        expect(created.json('result')).toMatchObject({ name: 'serveros-acme-backups', location: 'eeur', jurisdiction: 'eu', storage_class: 'Standard' });
        expect(fake.lifecycle['eu/serveros-acme-backups'][0].id).toBe('Default Multipart Abort Rule');
        expect((await r2().withHeaders({ 'cf-r2-jurisdiction': 'eu' }).post(buckets, { name: 'serveros-acme-backups' })).status()).toBe(409);

        const rules = [{ id: 'expire', enabled: true, conditions: { prefix: '' }, deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } } }];
        const set = await r2().withHeaders({ 'cf-r2-jurisdiction': 'eu' }).put(`${buckets}/serveros-acme-backups/lifecycle`, { rules });
        expect(set.body()).toBe('{"success":true,"errors":[],"messages":[],"result":[]}');
        expect(fake.lifecycle['eu/serveros-acme-backups']).toEqual(rules);
        expect((await r2().put(`${buckets}/missing/lifecycle`, { rules })).json('errors.0.code')).toBe(10006);
    });

    test('makes account and user tokens as the token allows, and deletes them', async () => {
        const fake = FakeR2.install();
        fake.token(FakeR2.TOKEN, undefined, undefined, ['user']);

        const groups = await r2().get(`${api}user/tokens/permission_groups`, { name: 'Workers R2 Storage Bucket Item Write' });
        expect(groups.json('result')).toEqual([{ id: FakeR2.WRITE_GROUP, name: 'Workers R2 Storage Bucket Item Write', scopes: ['com.cloudflare.edge.r2.bucket'] }]);
        expect((await r2().post(`${api}accounts/${FakeR2.ACCOUNT}/tokens`, { name: 'x' })).json('errors.0.code')).toBe(9109);

        const resource = `com.cloudflare.edge.r2.bucket.${FakeR2.ACCOUNT}_default_serveros-acme-backups`;
        const policies = [{ effect: 'allow', resources: { [resource]: '*' }, permission_groups: [{ id: FakeR2.WRITE_GROUP }] }];
        const made = await r2().post(`${api}user/tokens`, { name: 'serveros-acme-backups', policies });
        expect(made.json('result')).toEqual({ id: 'faker2tokenid0001', name: 'serveros-acme-backups', status: 'active', value: 'fake-r2-made-token-value-faker2tokenid0001', policies });
        expect(fake.madeToken()!.policies[0].resources).toEqual({ [resource]: '*' });
        expect(fake.bodyOf('POST', 'user/tokens')).toEqual({ name: 'serveros-acme-backups', policies });

        expect((await r2().delete(`${api}user/tokens/faker2tokenid0002`)).json('errors.0')).toEqual({ code: 1003, message: 'Token not found' });
        expect((await r2().delete(`${api}user/tokens/faker2tokenid0001`)).json('result')).toEqual({ id: 'faker2tokenid0001' });
        expect(fake.madeToken()).toBeNull();
    });

    test('answers GraphQL storage for its accounts only', async () => {
        const fake = FakeR2.install();
        fake.storage['eu_serveros-acme-backups'] = { objectCount: 3, payloadSize: 2048, metadataSize: 10 };
        const query = (accountTag: string) => ({ query: '{ viewer { accounts } }', variables: { accountTag, bucketName: 'eu_serveros-acme-backups' } });

        const ok = await r2().post(api + 'graphql', query(FakeR2.ACCOUNT));
        expect(ok.json()).toEqual({ data: { viewer: { accounts: [{ r2StorageAdaptiveGroups: [{ max: { objectCount: 3, payloadSize: 2048, metadataSize: 10 } }] }] } }, errors: null });
        expect(fake.bodyOf('POST', 'graphql')!.variables).toEqual({ accountTag: FakeR2.ACCOUNT, bucketName: 'eu_serveros-acme-backups' });

        const other = await r2().post(api + 'graphql', query('someone-else'));
        expect(other.status()).toBe(200);
        expect(other.json()).toEqual({ data: null, errors: [{ message: 'not authorized for that account', path: ['viewer', 'accounts'] }] });
    });

    test('failNext answers once, and other Cloudflare paths go to the FakeCloudflare', async () => {
        const cloudflare = new FakeCloudflare();
        const fake = FakeR2.install(cloudflare);
        fake.failNext('get', `accounts/${FakeR2.ACCOUNT}/r2/buckets`, 403, FakeCloudflare.error(10042, 'Please enable R2 through the Cloudflare Dashboard.'));
        fake.failNext('GET', 'accounts', 500);

        expect((await r2().get(buckets)).json('errors.0.code')).toBe(10042);
        expect((await r2().get(buckets)).status()).toBe(200);
        expect((await r2().get(api + 'accounts')).json()).toEqual(FakeCloudflare.error(10001, 'Internal error'));

        const verify = await Http.withToken(FakeCloudflare.TOKEN).get(api + 'user/tokens/verify');
        expect(verify.json('result.status')).toBe('active');
        expect(cloudflare.called()).toEqual(['GET user/tokens/verify']);
        expect(fake.called()).not.toContain('GET user/tokens/verify');
    });

    test('without a FakeCloudflare other paths are 404s', async () => {
        FakeR2.install();

        const response = await r2().get(api + 'zones');
        expect(response.status()).toBe(404);
        expect(response.json()).toEqual(FakeCloudflare.error(7000, 'No route for that URI'));
    });

    test('the S3 endpoint checks the bucket and the made or pasted key', async () => {
        const fake = FakeR2.install();
        fake.bucket('serveros-acme-backups');
        fake.pastedKey('pastedkey', 'serveros-acme-backups');
        fake.pastedKey('elsewhere', 'other');
        const resource = `com.cloudflare.edge.r2.bucket.${FakeR2.ACCOUNT}_default_serveros-acme-backups`;
        fake.made['madekey'] = { kind: 'user', name: 'serveros-acme-backups', policies: [{ resources: { [resource]: '*' } }], value: 'secret' };
        fake.made['wrongkey'] = { kind: 'user', name: 'x', policies: [{ resources: { other: '*' } }], value: 'secret' };
        const sign = (id: string) => ({ Authorization: `AWS4-HMAC-SHA256 Credential=${id}/20261127/auto/s3/aws4_request, SignedHeaders=host, Signature=abc` });
        const s3 = `https://${FakeR2.ACCOUNT}.r2.cloudflarestorage.com/`;

        const missing = await Http.withHeaders(sign('madekey')).put(s3 + 'nope/x.txt');
        expect(missing.status()).toBe(404);
        expect(missing.body()).toBe('<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchBucket</Code><Message>Nope</Message></Error>');
        expect((await Http.withHeaders(sign('stranger')).put(s3 + 'serveros-acme-backups/x.txt')).body()).toContain('<Code>InvalidAccessKeyId</Code>');
        expect((await Http.withHeaders(sign('wrongkey')).put(s3 + 'serveros-acme-backups/x.txt')).body()).toContain('<Code>AccessDenied</Code>');
        expect((await Http.withHeaders(sign('elsewhere')).put(s3 + 'serveros-acme-backups/x.txt')).status()).toBe(403);

        expect((await Http.withHeaders(sign('madekey')).put(s3 + 'serveros-acme-backups/serveros-test.txt')).status()).toBe(200);
        expect((await Http.withHeaders(sign('pastedkey')).put(s3 + 'serveros-acme-backups/serveros-test.txt')).status()).toBe(200);
        expect(fake.uploads).toEqual([
            { key: 'madekey', path: '/serveros-acme-backups/serveros-test.txt' },
            { key: 'pastedkey', path: '/serveros-acme-backups/serveros-test.txt' },
        ]);
        expect(fake.calls[0]).toEqual({ method: 'PUT', path: `s3:${FakeR2.ACCOUNT}.r2.cloudflarestorage.com/nope/x.txt`, body: [], query: [], jurisdiction: 'default' });
    });
});
