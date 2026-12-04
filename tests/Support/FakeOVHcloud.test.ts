import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { time } from '@/server/laravel/clock';
import { FakeOVHcloud } from './FakeOVHcloud';
import { OVHcloudClient } from './support/OVHcloudClient';

const BASE = 'https://eu.api.ovh.com/1.0/';
const PROJECT = `cloud/project/${FakeOVHcloud.PROJECT}`;

/** A request signed the way OVHcloudClient signs it, on the fake's clock unless told otherwise. */
const signed = (delta: number = FakeOVHcloud.CLOCK_AHEAD, applicationKey: string = FakeOVHcloud.APPLICATION_KEY, secret: string = FakeOVHcloud.APPLICATION_SECRET) =>
    Http.baseUrl(BASE)
        .acceptJson()
        .withHeaders({ 'X-Ovh-Application': applicationKey, 'X-Ovh-Consumer': FakeOVHcloud.CONSUMER_KEY })
        .withRequestMiddleware((request) => {
            const timestamp = time() + delta;

            return request
                .withHeader('X-Ovh-Timestamp', String(timestamp))
                .withHeader('X-Ovh-Signature', OVHcloudClient.signature(secret, FakeOVHcloud.CONSUMER_KEY, request.getMethod(), request.getUri(), request.getBody(), timestamp));
        });

afterEach(() => resetHttpFakes());

describe('FakeOVHcloud', () => {
    test('tells its clock and answers /me for signed calls', async () => {
        const ovh = FakeOVHcloud.install();
        const clock = await Http.get(BASE + 'auth/time');
        expect(Number(clock.body())).toBe(ovh.now());
        expect(ovh.clockReads).toBe(1);

        const me = await signed().get('me');
        expect(me.status()).toBe(200);
        expect(me.body()).toContain('"currency":{"code":"EUR","symbol":"\\u20ac"}');
        expect(me.json('nichandle')).toBe('sr12345-ovh');
        expect(ovh.called()).toEqual(['GET me']);
        expect(ovh.calls[1].headers['X-Ovh-Signature']).toMatch(/^\$1\$[0-9a-f]{40}$/);
    });

    test('turns down bad keys, a clock that is off and a wrong signature', async () => {
        FakeOVHcloud.install();
        expect((await signed(FakeOVHcloud.CLOCK_AHEAD, 'nope').get('me')).json()).toEqual({ class: 'Client::Forbidden', message: 'This application key is invalid', errorCode: 'INVALID_KEY', httpCode: '403 Error' });
        const late = await signed(0).get('me');
        expect(late.status()).toBe(400);
        expect(late.json('errorCode')).toBe('QUERY_TIME_OUT');
        const forged = await signed(FakeOVHcloud.CLOCK_AHEAD, FakeOVHcloud.APPLICATION_KEY, 'wrong-secret').get('me');
        expect(forged.json('message')).toBe('Invalid signature');
    });

    test('lists projects, regions, flavors and images', async () => {
        FakeOVHcloud.install();
        expect((await signed().get('cloud/project')).json()).toEqual([FakeOVHcloud.PROJECT]);
        expect((await signed().get(`${PROJECT}/region`)).json()).toEqual(['GRA11', 'SBG5', 'BHS5']);
        expect((await signed().get(`${PROJECT}/region/BHS5`)).json('services.0.endpoint')).toBe('https://compute.bhs5.cloud.ovh.net/');
        const flavors = (await signed().get(`${PROJECT}/flavor`, { region: 'BHS5' })).json() as { name: string; available: boolean }[];
        expect(flavors.map((f) => f.name)).toEqual(['d2-2', 'b2-7', 'b2-15']);
        expect(flavors[2].available).toBe(false);
        const images = (await signed().get(`${PROJECT}/image`, { region: 'GRA11', osType: 'linux' })).json() as { name: string }[];
        expect(images).toHaveLength(8);
        expect((await signed().get(`${PROJECT}/nope`)).status()).toBe(404);
        expect((await signed().get('cloud/project/other')).json('message')).toBe('This service does not exist');
    });

    test('creates an instance that settles after a read', async () => {
        const ovh = FakeOVHcloud.install();
        const body = {
            name: 'web-1',
            region: 'GRA11',
            flavorId: FakeOVHcloud.flavorId('GRA11', 'b2-7'),
            imageId: FakeOVHcloud.imageId('GRA11', 'Ubuntu 24.04'),
            sshKeyId: 'c2FtQGxhcHRvcA==',
            userData: '#cloud-config',
        };
        const created = await signed().post(`${PROJECT}/instance`, body);
        const id = FakeOVHcloud.id(901);
        expect(created.json()).toMatchObject({ id, name: 'web-1', status: 'BUILD', ipAddresses: [], planCode: 'b2-7.consumption', sshKeyId: 'c2FtQGxhcHRvcA==' });
        expect(ovh.bodyOf('POST', `${PROJECT}/instance`)).toEqual(body);

        expect((await signed().get(`${PROJECT}/instance/${id}`)).json('status')).toBe('BUILD');
        const settled = await signed().get(`${PROJECT}/instance/${id}`);
        expect(settled.json('status')).toBe('ACTIVE');
        expect(settled.json('ipAddresses.0.ip')).toBe('203.0.113.102');
        expect(settled.json('flavor.name')).toBe('b2-7');

        const bad = await signed().post(`${PROJECT}/instance`, { ...body, userData: 5 });
        expect(bad.json('message')).toBe('Invalid userData');
        expect((await signed().get(`${PROJECT}/instance/nope`)).json('message')).toBe('The requested object (instanceId = nope) does not exist');
    });

    test('takes, lists and deletes snapshots', async () => {
        const ovh = FakeOVHcloud.install().instance(FakeOVHcloud.id(1), 'web-1', '203.0.113.10');
        const taken = await signed().post(`${PROJECT}/instance/${FakeOVHcloud.id(1)}/snapshot`, { snapshotName: 'nightly' });
        const snapshot = taken.json('snapshotId') as string;
        expect(snapshot).toBe(FakeOVHcloud.flavorId('snapshot', '1'));
        const listed = (await signed().get(`${PROJECT}/snapshot`, { instanceId: FakeOVHcloud.id(1) })).json() as Record<string, unknown>[];
        expect(listed).toHaveLength(1);
        expect(listed[0]).not.toHaveProperty('instance');
        expect(listed[0]).toMatchObject({ id: snapshot, name: 'nightly', status: 'queued', size: 0 });
        expect(ovh.queryOf('GET', `${PROJECT}/snapshot`)).toEqual({ instanceId: FakeOVHcloud.id(1) });
        expect((await signed().delete(`${PROJECT}/snapshot/${snapshot}`)).json('name')).toBe('nightly');
        expect(ovh.snapshots).toEqual({});
    });

    test('fails the next call to a path and refuses calls not granted', async () => {
        const ovh = FakeOVHcloud.install().dedicatedServer('ns1.example.net', '198.51.100.20');
        ovh.failNext('GET', 'dedicated/server', 500);
        ovh.failNext('get', 'dedicated/server', 409, { message: 'Busy' });
        expect((await signed().get('dedicated/server')).json()).toEqual({ class: 'Client::ServerError', message: 'Internal server error', errorCode: 'INTERNAL', httpCode: '500 Error' });
        const busy = await signed().get('dedicated/server');
        expect([busy.status(), busy.json()]).toEqual([409, { message: 'Busy' }]);
        expect((await signed().get('dedicated/server')).json()).toEqual(['ns1.example.net']);
        expect((await signed().get('dedicated/server/ns1.example.net/ips')).json()).toEqual(['198.51.100.20/32', '2001:41d0:303:1a00::/56']);

        ovh.denied.push('GET dedicated/server*');
        expect((await signed().get('dedicated/server/ns1.example.net')).json('errorCode')).toBe('NOT_GRANTED_CALL');
    });

    test('serves the public catalogue without keys', async () => {
        const ovh = FakeOVHcloud.install();
        const catalogue = await Http.get(BASE + 'order/catalog/public/cloud', { ovhSubsidiary: 'US' });
        expect(catalogue.json('locale')).toEqual({ currencyCode: 'USD', subsidiary: 'US', taxRate: 20 });
        expect(catalogue.json('addons.0.pricings.0.price')).toBe(990000);
        expect(catalogue.json('plans')).toEqual([]);
        expect((await signed().get('order/catalog/public/cloud')).json('message')).toBe('The catalogue is public, so it never takes keys');
        ovh.catalogueDown = true;
        expect((await Http.get(BASE + 'order/catalog/public/cloud')).status()).toBe(503);
    });
});
