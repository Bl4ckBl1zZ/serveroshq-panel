/** tests/Feature/ServiceSamplesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory } from '@tests/factories';
import { config, postJson, travel, travelTo } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { ServiceSample } from '@/server/models/ServiceSample';

async function sendServiceReading(machine: Machine, ts: number): Promise<void> {
    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples: [{ ts, service: 'docker:abc123def456', cpu_percent: 3.2, mem_used: 1000, process_count: 2 }] } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

test('service readings are kept at most once per 15 seconds per machine', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    travelTo('2026-10-10 12:00:00');
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();

    await sendServiceReading(machine, now().getTimestamp());
    await sendServiceReading(machine, now().getTimestamp() + 5);
    expect(await ServiceSample.query().count()).toBe(1);
    expect((await machine.fresh())!.service_stats).toHaveProperty(['docker:abc123def456']);

    travel(ServiceSample.EVERY_SECONDS).seconds();
    await sendServiceReading(machine, now().getTimestamp());
    expect(await ServiceSample.query().count()).toBe(2);
});

async function sampleAt(machine: Machine, ts: number, service = 'docker:abc123def456'): Promise<void> {
    await ServiceSample.query().create({ machine_id: machine.id, service, ts, cpu: 1, mem_used: 100 });
}

test('pruning drops day-old readings from every machine and thins older ones to a minute', async () => {
    travelTo('2026-10-10 12:00:00');
    const nowTs = now().getTimestamp();
    const quiet = await MachineFactory.new().create();
    const live = await MachineFactory.new().create();

    await sampleAt(quiet, nowTs - 4 * 86400);
    const minute = Math.trunc((nowTs - 7200) / 60) * 60;
    for (const offset of [0, 15, 30, 45]) {
        await sampleAt(live, minute + offset);
        await sampleAt(live, minute + offset, 'systemd:nginx.service');
    }
    for (const ago of [60, 45, 30]) {
        await sampleAt(live, nowTs - ago);
    }

    await artisan('logs:prune').assertSuccessful();

    expect(await ServiceSample.query().where('machine_id', quiet.id).count()).toBe(0);
    expect(await ServiceSample.query().where('ts', '<', nowTs - ServiceSample.FULL_SECONDS).pluck('ts', 'service')).toEqual({ 'docker:abc123def456': minute, 'systemd:nginx.service': minute });
    expect(await ServiceSample.query().where('ts', '>=', nowTs - ServiceSample.FULL_SECONDS).count()).toBe(3);
});
