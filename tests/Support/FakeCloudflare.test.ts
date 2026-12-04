import { afterEach, describe, expect, test } from 'vitest';
import { Http, StrayRequestException, resetHttpFakes } from '@/server/httpClient';
import { FakeCloudflare } from './FakeCloudflare';

const API = 'https://api.cloudflare.com/client/v4';

const cf = () => Http.withToken(FakeCloudflare.TOKEN);

afterEach(() => resetHttpFakes());

describe('FakeCloudflare', () => {
    test('verifies the token and lists accounts and zones, paged', async () => {
        const fake = FakeCloudflare.install();
        fake.zone('example.com');
        fake.zone('acme.dev', 'pending');

        expect((await cf().get(`${API}/user/tokens/verify`)).body()).toBe('{"success":true,"errors":[],"messages":[],"result":{"id":"tok1","status":"active"}}');
        expect((await cf().get(`${API}/accounts`)).json('result')).toEqual([{ id: 'acc1', name: 'Acme' }]);

        const zones = await cf().get(`${API}/zones`, { per_page: 1, page: 2 });
        expect(zones.json('result')).toEqual([{ id: fake.zoneId('acme.dev'), name: 'acme.dev', status: 'pending', account: { id: 'acc1', name: 'Acme' } }]);
        expect(zones.json('result_info')).toEqual({ page: 2, per_page: 1, count: 2, total_count: 2, total_pages: 2 });
        expect(fake.called()).toEqual(['GET user/tokens/verify', 'GET accounts', 'GET zones']);
        expect(fake.calls[2].query).toEqual({ per_page: '1', page: '2' });
        expect(fake.writes()).toEqual([]);
    });

    test('zone ids are the md5 of the name', () => {
        const fake = new FakeCloudflare();
        expect(fake.zone('example.com')).toBe('5ababd603b22780302dd8d83498e5172');
        expect(fake.zoneId('example.com')).toBe('5ababd603b22780302dd8d83498e5172');
    });

    test('filters DNS records by name.exact and type', async () => {
        const fake = FakeCloudflare.install();
        const zone = fake.zone('example.com');
        fake.record('example.com', 'A', 'app.example.com', '203.0.113.10');
        fake.record('example.com', 'AAAA', 'app.example.com', '2001:db8::1');
        fake.record('example.com', 'A', 'www.example.com', '203.0.113.11');

        const response = await cf().get(`${API}/zones/${zone}/dns_records?name.exact=app.example.com&type=A`);

        expect(response.body()).toBe(
            '{"success":true,"errors":[],"messages":[],"result":[{"id":"rec000001","type":"A","name":"app.example.com","content":"203.0.113.10","proxied":false,"ttl":1,"comment":null}],"result_info":{"page":1,"per_page":20,"count":1,"total_count":1,"total_pages":1}}',
        );
        expect(fake.calls[0].query).toEqual({ 'name.exact': 'app.example.com', type: 'A' });
        expect(fake.recordsNamed('app.example.com')).toHaveLength(2);
    });

    test('creates, updates and deletes records, and refuses a CNAME clash', async () => {
        const fake = FakeCloudflare.install();
        const zone = fake.zone('example.com');
        fake.record(zone, 'A', 'app.example.com', '203.0.113.10');

        const clash = await cf().post(`${API}/zones/${zone}/dns_records`, { type: 'CNAME', name: 'app.example.com', content: 'x.example.net' });
        expect(clash.status()).toBe(400);
        expect(clash.json('errors.0')).toEqual({ code: 81053, message: 'An A, AAAA, or CNAME record with that host already exists.' });

        const created = await cf().post(`${API}/zones/${zone}/dns_records`, { type: 'CNAME', name: 'www.example.com', content: 'app.example.com', proxied: true, comment: 'serveros' });
        expect(created.json('result')).toEqual({ id: 'rec000002', type: 'CNAME', name: 'www.example.com', content: 'app.example.com', proxied: true, ttl: 1, comment: 'serveros' });

        const updated = await cf().patch(`${API}/zones/${zone}/dns_records/rec000002`, { content: 'other.example.com', name: 'ignored.example.com' });
        expect(updated.json('result.content')).toBe('other.example.com');
        expect(fake.records[zone].rec000002.name).toBe('www.example.com');

        expect((await cf().delete(`${API}/zones/${zone}/dns_records/rec000002`)).json('result')).toEqual({ id: 'rec000002' });
        const missing = await cf().delete(`${API}/zones/${zone}/dns_records/rec000002`);
        expect(missing.status()).toBe(404);
        expect(missing.json('errors.0.code')).toBe(81044);

        expect(fake.writes()).toEqual([
            `POST zones/${zone}/dns_records`,
            `POST zones/${zone}/dns_records`,
            `PATCH zones/${zone}/dns_records/rec000002`,
            `DELETE zones/${zone}/dns_records/rec000002`,
            `DELETE zones/${zone}/dns_records/rec000002`,
        ]);
        expect(fake.bodyOf('PATCH', `zones/${zone}/dns_records/rec000002`)).toEqual({ content: 'other.example.com', name: 'ignored.example.com' });
    });

    test('purges the cache and records the hosts', async () => {
        const fake = FakeCloudflare.install();
        const zone = fake.zone('example.com');

        await cf().post(`${API}/zones/${zone}/purge_cache`, { hosts: ['app.example.com'] });

        expect(fake.purges).toEqual([{ zone: 'example.com', hosts: ['app.example.com'] }]);
    });

    test('answers unknown zones and routes with 404', async () => {
        const fake = FakeCloudflare.install();
        fake.zone('example.com');

        const unknown = await cf().get(`${API}/zones/nope/dns_records`);
        expect(unknown.status()).toBe(404);
        expect(unknown.body()).toBe('{"success":false,"errors":[{"code":7003,"message":"Could not route to \\/zones\\/nope, perhaps your object identifier is invalid?"}],"messages":[],"result":null}');
        expect((await cf().get(`${API}/memberships`)).json('errors.0.code')).toBe(7000);
    });

    test('rejects a wrong token: 401 on verify, 403 elsewhere', async () => {
        FakeCloudflare.install();

        const verify = await Http.withToken('wrong').get(`${API}/user/tokens/verify`);
        expect(verify.status()).toBe(401);
        expect(verify.json('errors')).toEqual([{ code: 1000, message: 'Invalid API Token' }]);
        const zones = await Http.get(`${API}/zones`);
        expect(zones.status()).toBe(403);
        expect(zones.json('errors')).toEqual([{ code: 10000, message: 'Authentication error' }]);
    });

    test('failNext fails the next call to a path, once', async () => {
        const fake = FakeCloudflare.install();
        fake.failNext('get', 'zones', 503).failNext('GET', 'zones', 429, FakeCloudflare.error(10013, 'Rate limited'));

        const first = await cf().get(`${API}/zones`);
        expect(first.status()).toBe(503);
        expect(first.json()).toEqual(FakeCloudflare.error(500, 'Internal error'));
        expect((await cf().get(`${API}/zones`)).json('errors.0.message')).toBe('Rate limited');
        expect((await cf().get(`${API}/zones`)).status()).toBe(200);
    });

    test('strict install blocks stray requests', async () => {
        FakeCloudflare.install();

        await expect(Http.get('https://example.com/')).rejects.toThrow(StrayRequestException);
    });
});
