import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { travelBack, travelTo } from '@/server/laravel/clock';
import { FakeTailscale } from './FakeTailscale';

const API = 'https://api.tailscale.com/api/v2';

const ts = () => Http.withToken(FakeTailscale.TOKEN);

afterEach(() => {
    resetHttpFakes();
    travelBack();
});

describe('FakeTailscale', () => {
    test('lists devices in the PHP shape', async () => {
        travelTo('2026-11-30T12:00:00Z');
        const fake = FakeTailscale.install();
        const id = fake.device('laptop', '100.64.0.9');

        const response = await ts().get(`${API}/tailnet/-/devices?fields=all`);

        expect(id).toBe('n000001CNTRL');
        expect(response.body()).toBe(
            '{"devices":[{"id":"1002","nodeId":"n000001CNTRL","name":"laptop.tail1234.ts.net","hostname":"laptop","addresses":["100.64.0.9","fd7a:115c:a1e0::2"],"os":"linux","clientVersion":"1.90.0","authorized":true,"isExternal":false,"tags":[],"created":"2026-11-27T12:00:00Z","lastSeen":"2026-11-30T12:00:00Z","connectedToControl":true,"clientConnectivity":{"endpoints":[]}}]}',
        );
        expect(fake.called()).toEqual(['GET tailnet/-/devices']);
        expect(fake.calls[0].query).toEqual({ fields: 'all' });
        expect(fake.calls[0].auth).toBe('Bearer ' + FakeTailscale.TOKEN);
    });

    test('swaps an OAuth client for an access token that works', async () => {
        const fake = FakeTailscale.install();

        const bad = await Http.asForm().post(`${API}/oauth/token`, { grant_type: 'client_credentials', client_id: FakeTailscale.CLIENT_ID, client_secret: 'nope' });
        expect(bad.status()).toBe(401);
        expect(bad.json()).toEqual({ error: 'invalid_client' });

        const good = await Http.asForm().post(`${API}/oauth/token`, { grant_type: 'client_credentials', client_id: FakeTailscale.CLIENT_ID, client_secret: FakeTailscale.CLIENT_SECRET });
        expect(good.json('scope')).toBe('devices:core auth_keys');
        expect((await Http.withToken(good.json('access_token')).get(`${API}/tailnet/acme.example/devices`)).status()).toBe(200);
        expect((await Http.withToken(good.json('access_token')).get(`${API}/tailnet/other.example/devices`)).json()).toEqual({ message: 'tailnet not found' });
        expect(fake.calls[0].body).toMatchObject({ grant_type: 'client_credentials', client_id: FakeTailscale.CLIENT_ID });
    });

    test('creates auth keys with allowed tags and a machine joins with one', async () => {
        travelTo('2026-11-30T12:00:00Z');
        const fake = FakeTailscale.install();
        const capabilities = { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: ['tag:serveros'] } } };

        const refused = await ts().post(`${API}/tailnet/-/keys`, { capabilities: { devices: { create: { tags: ['tag:serveros', 'tag:admin'] } } } });
        expect(refused.status()).toBe(400);
        expect(refused.json('message')).toBe('requested tags [tag:admin] are invalid or not permitted');

        const created = await ts().post(`${API}/tailnet/-/keys`, { capabilities, expirySeconds: 3600, description: 'ServerOS web-1' });
        expect(created.json()).toEqual({ id: 'k000001CNTRL', key: 'fake-tailscale-auth-key-1', created: '2026-11-30T12:00:00Z', expires: '2026-11-30T13:00:00Z', capabilities });
        expect(fake.lastKey()).toEqual({
            id: 'k000001CNTRL',
            key: 'fake-tailscale-auth-key-1',
            tags: ['tag:serveros'],
            reusable: false,
            preauthorized: true,
            ephemeral: false,
            expirySeconds: 3600,
            description: 'ServerOS web-1',
            deleted: false,
        });

        const node = fake.joinWith('fake-tailscale-auth-key-1', 'web-1');
        expect(fake.devices[node]).toMatchObject({ hostname: 'web-1', tags: ['tag:serveros'], created: '2026-11-30T12:00:00Z', addresses: ['100.101.102.103', 'fd7a:115c:a1e0::3'] });
    });

    test('revokes keys and removes devices', async () => {
        const fake = FakeTailscale.install();
        await ts().post(`${API}/tailnet/-/keys`, {});
        const device = fake.device('web-1', '100.64.0.7');

        const deleted = await ts().delete(`${API}/tailnet/-/keys/k000001CNTRL`);
        expect(deleted.status()).toBe(200);
        expect(deleted.body()).toBe('');
        expect((await ts().delete(`${API}/tailnet/-/keys/k000001CNTRL`)).status()).toBe(404);
        expect(() => fake.joinWith('fake-tailscale-auth-key-1', 'web-2')).toThrow('No such key, or it was revoked.');

        expect((await ts().delete(`${API}/device/${fake.devices[device].id}`)).status()).toBe(200);
        expect(fake.devices).toEqual({});
        expect((await ts().delete(`${API}/device/${device}`)).json()).toEqual({ message: 'not found' });
        expect(fake.writes()).toEqual(['POST tailnet/-/keys', 'DELETE tailnet/-/keys/k000001CNTRL', 'DELETE tailnet/-/keys/k000001CNTRL', 'DELETE device/1003', `DELETE device/${device}`]);
    });

    test('a wrong token is 401 and failNext fails once', async () => {
        const fake = FakeTailscale.install();
        expect((await Http.withToken('nope').get(`${API}/tailnet/-/devices`)).json()).toEqual({ message: 'API token invalid' });
        expect(fake.calls[0].auth).toBe('Bearer nope');

        fake.failNext('get', 'tailnet/-/devices', 502);
        const failed = await ts().get(`${API}/tailnet/-/devices`);
        expect(failed.status()).toBe(502);
        expect(failed.json()).toEqual({ message: 'internal error' });
        expect((await ts().get(`${API}/tailnet/-/devices`)).json()).toEqual({ devices: [] });
        expect(fake.bodyOf('GET', 'tailnet/-/devices')).not.toBeNull();
    });
});
