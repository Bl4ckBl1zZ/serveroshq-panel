import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeHetzner } from './FakeHetzner';

const api = 'https://api.hetzner.cloud/v1/';
const hz = () => Http.withToken(FakeHetzner.TOKEN);

afterEach(() => resetHttpFakes());

describe('FakeHetzner', () => {
    test('lists servers with Hetzner’s pagination meta and records the call', async () => {
        const fake = FakeHetzner.install();
        fake.server(42, 'web-1', '203.0.113.10').server(7, 'web-2', null, '2001:db8:1::/64');

        const response = await hz().get(api + 'servers', { per_page: 1, page: 2 });

        expect(response.status()).toBe(200);
        expect(response.json('servers.0.id')).toBe(7);
        expect(response.json('servers.0.public_net')).toEqual({ ipv4: null, ipv6: { ip: '2001:db8:1::/64', blocked: false, dns_ptr: [] } });
        expect(response.json('meta.pagination')).toEqual({ page: 2, per_page: 1, previous_page: 1, next_page: null, last_page: 2, total_entries: 2 });
        expect(fake.called()).toEqual(['GET servers']);
        expect(fake.calls[0].query).toEqual({ per_page: '1', page: '2' });
    });

    test('answers 401 without the token', async () => {
        const fake = FakeHetzner.install();

        const response = await Http.withToken('nope').get(api + 'locations');

        expect(response.status()).toBe(401);
        expect(response.json()).toEqual({ error: { code: 'unauthorized', message: 'unable to authenticate' } });
        expect(fake.called('GET')).toEqual(['GET locations']);
        expect(fake.calls[0].query).toEqual([]);
        expect(fake.calls[0].body).toEqual([]);
    });

    test('canned catalogue: locations, server types with prices, system images', async () => {
        FakeHetzner.install();

        expect((await hz().get(api + 'locations')).json('locations.0')).toEqual({
            id: 53,
            name: 'fsn1',
            description: 'Falkenstein DC',
            country: 'DE',
            city: 'Falkenstein',
            latitude: 50,
            longitude: 12,
            network_zone: 'eu-central',
        });
        const types = await hz().get(api + 'server_types');
        expect(types.json('server_types.0.prices.0.price_monthly')).toEqual({ net: '3.8571', gross: '4.59' });
        expect(types.json('server_types.2.locations.1.available')).toBe(false);
        expect(types.json('server_types.4.deprecation')).toEqual({ announced: '2026-01-01T00:00:00+00:00', unavailable_after: '2026-06-01T00:00:00+00:00' });
        expect(FakeHetzner.type('zz').prices[0].price_monthly).toEqual({ net: '4.2017', gross: '5' });
        expect((await hz().get(api + 'images', { type: 'system' })).json('images.5.description')).toBe('Rocky 9');
        expect((await hz().get(api + 'pricing')).json()).toEqual({ pricing: { currency: 'EUR', vat_rate: '19.00' } });
    });

    test('creates a server that runs once its action succeeds', async () => {
        const fake = FakeHetzner.install();

        const created = await hz().post(api + 'servers', { name: 'web-3', server_type: 'cx32', location: 'hel1' });

        expect(created.status()).toBe(201);
        expect(created.json('server')).toMatchObject({ id: 900, status: 'initializing', public_net: { ipv4: { ip: '203.0.113.150' }, ipv6: { ip: '2001:db8:384::/64' } } });
        expect(created.json('server.server_type.name')).toBe('cx32');
        expect(created.json('action')).toEqual({ id: 100, command: 'x', status: 'running', progress: 0, started: '2026-11-27T10:00:00+00:00', finished: null, resources: [], error: null });
        expect(created.json('next_actions')).toEqual([]);

        const polled = await hz().get(api + 'actions/100');
        expect(polled.json('action')).toMatchObject({ id: 100, status: 'success', progress: 100, error: null });
        expect(fake.servers.get(900)!.status).toBe('running');
        expect(fake.bodyOf('POST', 'servers')).toEqual({ name: 'web-3', server_type: 'cx32', location: 'hel1' });
    });

    test('change_type needs the server off, and a failing action reports its error', async () => {
        const fake = FakeHetzner.install();
        fake.server(42, 'web-1', '203.0.113.10');
        fake.failActions = 'change_type';
        fake.actionPolls = 1;

        const on = await hz().post(api + 'servers/42/actions/change_type', { server_type: 'cx32' });
        expect(on.status()).toBe(422);
        expect(on.json('error.code')).toBe('server_not_stopped');

        fake.servers.get(42)!.status = 'off';
        const change = await hz().post(api + 'servers/42/actions/change_type', { server_type: 'cx32' });
        const id = change.json('action.id') as number;
        expect((await hz().get(api + `actions/${id}`)).json('action')).toMatchObject({ status: 'running', progress: 50 });
        expect((await hz().get(api + `actions/${id}`)).json('action.error')).toEqual({ code: 'action_failed', message: 'cannot change to this server type' });
        expect(fake.servers.get(42)!.server_type.name).toBe('cx22');
        expect((await hz().get(api + 'actions/9999')).status()).toBe(404);
    });

    test('a shutdown keeps the server stopping for the given polls', async () => {
        const fake = FakeHetzner.install();
        fake.server(42, 'web-1', '203.0.113.10');
        fake.shutdownPolls = 1;

        await hz().post(api + 'servers/42/actions/shutdown');
        expect(fake.servers.get(42)!.status).toBe('stopping');
        expect((await hz().get(api + 'servers/42')).json('server.status')).toBe('stopping');
        expect((await hz().get(api + 'servers/42')).json('server.status')).toBe('off');
        expect(fake.shutdownPolls).toBe(-1);
    });

    test('failNext answers once with the default body and headers', async () => {
        const fake = FakeHetzner.install();
        fake.failNext('get', 'servers', 503, [], { 'Retry-After': '1' });
        fake.failNext('GET', 'ssh_keys', 403, { error: { code: 'forbidden', message: 'insufficient permissions' } });

        const failed = await hz().get(api + 'servers');
        expect(failed.status()).toBe(503);
        expect(failed.json()).toEqual({ error: { code: 'server_error', message: 'Boom' } });
        expect(failed.header('Retry-After')).toBe('1');
        expect((await hz().get(api + 'servers')).status()).toBe(200);
        expect((await hz().get(api + 'ssh_keys')).json('error.code')).toBe('forbidden');
        expect((await hz().get(api + 'ssh_keys')).json('ssh_keys.0.name')).toBe('sam@laptop');
    });

    test('snapshots are taken, listed and deleted', async () => {
        const fake = FakeHetzner.install();
        fake.server(42, 'web-1', '203.0.113.10');
        fake.images.set(700, { id: 700, type: 'snapshot', status: 'available', description: 'before upgrade' });

        const taken = await hz().post(api + 'servers/42/actions/create_image', { description: 'before resize', type: 'snapshot' });
        expect(taken.status()).toBe(201);
        expect(taken.json('image')).toMatchObject({ id: 5000, status: 'creating', description: 'before resize', created_from: { id: 42, name: 'web-1' } });

        const listed = await hz().get(api + 'images', { type: 'snapshot' });
        expect((listed.json('images') as { id: number }[]).map((i) => i.id)).toEqual([700, 5000]);

        expect((await hz().delete(api + 'images/700')).status()).toBe(204);
        expect(fake.images.has(700)).toBe(false);
        expect((await hz().delete(api + 'servers/42')).json('action.id')).toBe(101);
        expect(fake.servers.has(42)).toBe(false);
    });
});
