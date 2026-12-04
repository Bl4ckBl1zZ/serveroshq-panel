import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeVultr } from './FakeVultr';

const api = 'https://api.vultr.com/v2/';
const vultr = () => Http.withToken(FakeVultr.KEY);

afterEach(() => resetHttpFakes());

describe('FakeVultr', () => {
    test('lists instances with a base64 cursor and records the call', async () => {
        const fake = FakeVultr.install();
        fake.instance(FakeVultr.id(2), 'web-2', '203.0.113.2').instance(FakeVultr.id(1), 'web-1', '203.0.113.1', '2001:db8:1::');

        const first = await vultr().get(api + 'instances', { per_page: 1 });
        expect(first.status()).toBe(200);
        expect(first.json('instances.0.id')).toBe('cb676a46-66fd-4dfb-b839-000000000002');
        expect(first.json('meta')).toEqual({ total: 2, links: { next: 'MQ==', prev: '' } });

        const second = await vultr().get(api + 'instances', { per_page: 1, cursor: 'MQ==' });
        expect(second.json('instances.0')).toMatchObject({ label: 'web-1', v6_main_ip: '2001:db8:1::1', v6_network_size: 64 });
        expect(second.json('meta.links.next')).toBe('');
        expect(fake.called()).toEqual(['GET instances', 'GET instances']);
        expect(fake.calls[1].query).toEqual({ per_page: '1', cursor: 'MQ==' });
    });

    test('answers 401 without the key and the canned account with it', async () => {
        const fake = FakeVultr.install();

        const denied = await Http.withToken('wrong').get(api + 'account');
        expect(denied.status()).toBe(401);
        expect(denied.json()).toEqual({ error: 'Invalid API token.', status: 401 });
        expect((await vultr().get(api + 'account')).json('account.balance')).toBe(-12.5);
        expect(fake.called('GET')).toHaveLength(2);
        expect(fake.calls[0].query).toEqual([]);
    });

    test('creates an instance that turns active after a read, and checks user_data', async () => {
        const fake = FakeVultr.install();

        const bad = await vultr().post(api + 'instances', { label: 'x', plan: 'vc2-1c-1gb', region: 'ams', user_data: 'not base64!' });
        expect(bad.status()).toBe(400);
        expect(bad.json('error')).toBe('Invalid user_data. It must be base64 encoded.');

        const created = await vultr().post(api + 'instances', { label: 'web-3', plan: 'vc2-2c-4gb', region: 'fra', user_data: Buffer.from('#cloud-config').toString('base64'), tags: 'serveros' });
        const id = FakeVultr.id(901);
        expect(created.status()).toBe(202);
        expect(created.json('instance')).toMatchObject({ id, status: 'pending', power_status: 'stopped', main_ip: '0.0.0.0', ram: 4096, hostname: 'web-3', tags: ['serveros'], default_password: 'v3ry-s3cret' });

        expect((await vultr().get(api + `instances/${id}`)).json('instance.status')).toBe('pending');
        const ready = await vultr().get(api + `instances/${id}`);
        expect(ready.json('instance')).toMatchObject({ status: 'active', power_status: 'running', main_ip: '203.0.113.55', v6_main_ip: '2001:db8:55::1' });
        expect(fake.instances[id].status).toBe('active');
        expect(fake.bodyOf('POST', 'instances')).toMatchObject({ label: 'web-3', plan: 'vc2-2c-4gb' });
    });

    test('upgrades only to bigger plans, landing after the settle polls', async () => {
        const fake = FakeVultr.install();
        const id = FakeVultr.id(1);
        fake.instance(id, 'web-1', '203.0.113.1');
        fake.settlePolls = 0;

        expect((await vultr().get(api + `instances/${id}/upgrades`)).json('upgrades.plans')).toEqual(['vc2-2c-4gb', 'vc2-4c-8gb']);
        const down = await vultr().patch(api + `instances/${id}`, { plan: 'vc2-1c-1gb' });
        expect(down.status()).toBe(400);
        expect(down.json('error')).toBe('Invalid plan. Downgrades are not supported.');

        const up = await vultr().patch(api + `instances/${id}`, { plan: 'vc2-4c-8gb' });
        expect(up.json('instance.server_status')).toBe('locked');
        expect((await vultr().get(api + `instances/${id}`)).json('instance')).toMatchObject({ plan: 'vc2-4c-8gb', ram: 8192, disk: 160, vcpu_count: 4, server_status: 'ok' });
    });

    test('powers instances and 404s unknown ones', async () => {
        const fake = FakeVultr.install();
        const id = FakeVultr.id(1);
        fake.instance(id, 'web-1', '203.0.113.1');

        expect((await vultr().post(api + `instances/${id}/halt`)).status()).toBe(204);
        expect(fake.instances[id].power_status).toBe('stopped');
        expect((await vultr().post(api + `instances/${id}/start`)).status()).toBe(204);
        expect(fake.instances[id].power_status).toBe('running');

        const missing = await vultr().get(api + `instances/${FakeVultr.id(9)}`);
        expect(missing.status()).toBe(404);
        expect(missing.json()).toEqual({ error: 'Not found', status: 404 });
        expect((await vultr().delete(api + `instances/${id}`)).status()).toBe(204);
        expect(fake.instances).toEqual({});
    });

    test('failNext answers once with the default body', async () => {
        const fake = FakeVultr.install();
        fake.failNext('get', 'plans', 500).failNext('GET', 'regions', 429, { error: 'Rate limit reached', status: 429 }, { 'Retry-After': '2' });

        const plans = await vultr().get(api + 'plans');
        expect(plans.status()).toBe(500);
        expect(plans.json()).toEqual({ error: 'Internal error', status: 500 });
        expect((await vultr().get(api + 'plans')).json('plans.5')).toEqual({
            id: 'vcg-a100-1c-6g-4vram',
            vcpu_count: 1,
            ram: 6144,
            disk: 70,
            disk_count: 1,
            bandwidth: 2048,
            monthly_cost: 90,
            hourly_cost: 0.123,
            type: 'vcg',
            locations: ['ewr'],
            gpu_vram_gb: 4,
            gpu_type: 'NVIDIA_A100',
        });
        const regions = await vultr().get(api + 'regions');
        expect(regions.status()).toBe(429);
        expect(regions.header('Retry-After')).toBe('2');
    });

    test('snapshots are taken and deleted', async () => {
        const fake = FakeVultr.install();
        const id = FakeVultr.id(1);
        fake.instance(id, 'web-1', '203.0.113.1');

        expect((await vultr().post(api + 'snapshots', { instance_id: 'nope' })).json('error')).toBe('Invalid instance_id');
        const taken = await vultr().post(api + 'snapshots', { instance_id: id, description: 'before resize' });
        expect(taken.status()).toBe(201);
        const snapshotId = '5359435d-28b6-4ec5-ad8f-000000000501';
        expect(taken.json('snapshot')).toEqual(FakeVultr.snapshotOf(snapshotId, 'before resize', 'pending', '2026-11-27T10:00:00+00:00'));
        expect((await vultr().get(api + 'snapshots')).json('snapshots.0.size')).toBe(0);

        expect((await vultr().delete(api + `snapshots/${snapshotId}`)).status()).toBe(204);
        expect((await vultr().delete(api + `snapshots/${snapshotId}`)).status()).toBe(404);
        expect(fake.snapshots).toEqual({});
    });
});
