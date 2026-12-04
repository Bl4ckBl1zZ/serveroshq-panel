import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeDigitalOcean } from './FakeDigitalOcean';

const api = 'https://api.digitalocean.com/v2/';
const ocean = () => Http.withToken(FakeDigitalOcean.TOKEN);

afterEach(() => resetHttpFakes());

describe('FakeDigitalOcean', () => {
    test('lists droplets a page at a time and records the call', async () => {
        const fake = FakeDigitalOcean.install();
        fake.droplet(101, 'web-1', '203.0.113.10').droplet(7, 'web-2', null, '2001:db8::5');

        const response = await ocean().get(api + 'droplets', { per_page: 1 });

        expect(response.status()).toBe(200);
        expect(response.json('droplets.0.id')).toBe(101);
        expect(response.json('droplets.0.networks.v4')).toEqual([
            { ip_address: '203.0.113.10', netmask: '255.255.240.0', gateway: '203.0.113.1', type: 'public' },
            { ip_address: '10.110.0.101', netmask: '255.255.240.0', gateway: '10.110.0.1', type: 'private' },
        ]);
        expect(response.json('links.pages')).toEqual({ next: 'https://api.digitalocean.com/v2/droplets?page=2', last: 'https://api.digitalocean.com/v2/droplets?page=2' });
        expect(response.json('meta')).toEqual({ total: 2 });
        expect(fake.called()).toEqual(['GET droplets']);
        expect(fake.calls[0].query).toEqual({ per_page: '1' });

        const last = await ocean().get(api + 'droplets', { per_page: 1, page: 2 });
        expect(last.json('droplets.0.id')).toBe(7);
        expect(last.body()).toContain('"links":{"pages":[]}');
    });

    test('answers 401 without the token and the canned account with it', async () => {
        const fake = FakeDigitalOcean.install();

        const denied = await Http.withToken('wrong').get(api + 'account');
        expect(denied.status()).toBe(401);
        expect(denied.json()).toEqual({ id: 'Unauthorized', message: 'Unable to authenticate you' });

        const account = await ocean().get(api + 'account');
        expect(account.json('account.team')).toEqual({ uuid: '5df3e3004a17e242b7c20ca6c9fc25b701a47ece', name: 'Acme' });
        expect(fake.called('GET')).toEqual(['GET account', 'GET account']);
        expect(fake.calls[0].query).toEqual([]);
    });

    test('creates a droplet whose action finishes and gives it addresses', async () => {
        const fake = FakeDigitalOcean.install();

        const missing = await ocean().post(api + 'droplets', { name: 'x', size: 's-1vcpu-1gb', region: 'fra1' });
        expect(missing.status()).toBe(422);
        expect(missing.json('message')).toBe('user_data is missing');

        const created = await ocean().post(api + 'droplets', { name: 'web-3', size: 's-2vcpu-4gb', region: 'fra1', user_data: '#cloud-config' });
        expect(created.status()).toBe(202);
        expect(created.json('droplet')).toMatchObject({ id: 7000, name: 'web-3', status: 'new', size_slug: 's-2vcpu-4gb', memory: 4096, region: { slug: 'fra1', name: 'Frankfurt 1' } });
        expect(created.json('links.actions')).toEqual([{ id: 300, rel: 'create', href: 'https://api.digitalocean.com/v2/actions/300' }]);
        expect(fake.bodyOf('POST', 'droplets')).toMatchObject({ name: 'web-3', user_data: '#cloud-config' });

        const action = await ocean().get(api + 'actions/300');
        expect(action.json('action')).toMatchObject({ id: 300, status: 'completed', type: 'create', completed_at: '2026-11-27T10:01:00Z', resource_id: 7000 });
        const droplet = fake.droplets.get(7000)!;
        expect(droplet.status).toBe('active');
        expect(droplet.networks.v4[1]).toEqual({ ip_address: '203.0.113.0', netmask: '255.255.240.0', gateway: '203.0.113.1', type: 'public' });
        expect(droplet.networks.v6).toEqual([{ ip_address: '2001:db8:1b58::1', netmask: 64, gateway: '2001:db8::1', type: 'public' }]);
    });

    test('resizes only a droplet that is off, after polls, and records the action types', async () => {
        const fake = FakeDigitalOcean.install();
        fake.droplet(101, 'web-1', '203.0.113.10');
        fake.actionPolls = 1;

        const on = await ocean().post(api + 'droplets/101/actions', { type: 'resize', size: 's-2vcpu-4gb', disk: true });
        expect(on.status()).toBe(422);
        expect(on.json('message')).toBe('Droplet is currently on. Please power it off to run this event.');

        const off = await ocean().post(api + 'droplets/101/actions', { type: 'power_off' });
        expect(off.status()).toBe(201);
        expect(fake.droplets.get(101)!.status).toBe('off');

        const resize = await ocean().post(api + 'droplets/101/actions', { type: 'resize', size: 's-2vcpu-4gb', disk: true });
        const id = resize.json('action.id') as number;
        expect((await ocean().get(api + `actions/${id}`)).json('action.status')).toBe('in-progress');
        expect((await ocean().get(api + `actions/${id}`)).json('action.status')).toBe('completed');
        expect(fake.droplets.get(101)).toMatchObject({ size_slug: 's-2vcpu-4gb', disk: 80, memory: 4096 });
        expect(fake.actionsAsked()).toEqual(['resize', 'power_off', 'resize']);
        expect(fake.bodyOf('POST', 'droplets/101/actions', 'resize')).toEqual({ type: 'resize', size: 's-2vcpu-4gb', disk: true });

        const listed = await ocean().get(api + 'droplets/101/actions');
        expect((listed.json('actions') as { id: number }[]).map((a) => a.id)).toEqual([301, 300]);
    });

    test('a shutdown leaves the droplet active for the given polls, then off', async () => {
        const fake = FakeDigitalOcean.install();
        fake.droplet(101, 'web-1', '203.0.113.10');
        fake.shutdownPolls = 2;

        await ocean().post(api + 'droplets/101/actions', { type: 'shutdown' });
        expect(fake.droplets.get(101)!.status).toBe('active');
        expect((await ocean().get(api + 'droplets/101')).json('droplet.status')).toBe('active');
        expect((await ocean().get(api + 'droplets/101')).json('droplet.status')).toBe('off');
        expect(fake.shutdownPolls).toBe(0);
    });

    test('failNext answers the canned failure once, and failActions errors the action', async () => {
        const fake = FakeDigitalOcean.install();
        fake.droplet(101, 'web-1', '203.0.113.10');
        fake.failNext('POST', 'droplets/101/actions', 422, { id: 'unprocessable_entity', message: 'Droplet already has a pending event.' });
        fake.failNext('get', 'sizes', 500, [], { 'Retry-After': '3' });
        fake.failActions = 'reboot';

        const failed = await ocean().post(api + 'droplets/101/actions', { type: 'reboot' });
        expect(failed.status()).toBe(422);
        expect(failed.json()).toEqual({ id: 'unprocessable_entity', message: 'Droplet already has a pending event.' });

        const sizes = await ocean().get(api + 'sizes');
        expect(sizes.status()).toBe(500);
        expect(sizes.json()).toEqual({ id: 'server_error', message: 'Server Error' });
        expect(sizes.header('Retry-After')).toBe('3');
        expect((await ocean().get(api + 'sizes')).json('sizes.5.gpu_info')).toEqual({ count: 1, model: 'nvidia_h100' });

        const reboot = await ocean().post(api + 'droplets/101/actions', { type: 'reboot' });
        expect(reboot.status()).toBe(201);
        fake.settle();
        expect(fake.actions.get(reboot.json('action.id') as number)!.status).toBe('errored');
    });

    test('snapshots list the droplet’s own and can be taken and deleted', async () => {
        const fake = FakeDigitalOcean.install();
        fake.droplet(101, 'web-1', '203.0.113.10');
        fake.snapshots.set(880, FakeDigitalOcean.snapshotOf(880, 'before upgrade', 101, undefined, '2026-11-20T10:00:00Z'));
        fake.snapshots.set(881, FakeDigitalOcean.snapshotOf(881, 'someone else', 999));

        const listed = await ocean().get(api + 'droplets/101/snapshots');
        expect(listed.json('snapshots')).toEqual([FakeDigitalOcean.snapshotOf(880, 'before upgrade', 101, 50, '2026-11-20T10:00:00Z')]);

        await ocean().post(api + 'droplets/101/actions', { type: 'snapshot', name: 'before resize' });
        fake.settle();
        expect(fake.snapshots.get(88000)).toMatchObject({ id: 88000, name: 'before resize', resource_id: '101', min_disk_size: 50 });
        expect(fake.droplets.get(101)!.snapshot_ids).toEqual([88000]);

        expect((await ocean().delete(api + 'snapshots/881')).status()).toBe(204);
        expect((await ocean().delete(api + 'snapshots/881')).status()).toBe(404);
        expect(fake.snapshots.has(881)).toBe(false);
        expect((await ocean().delete(api + 'droplets/5')).json('id')).toBe('not_found');
    });
});
