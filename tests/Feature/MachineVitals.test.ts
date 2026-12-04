/** tests/Feature/MachineVitalsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, travelTo, type AssertableInertia } from '@tests/harness';
import { Carbon } from '@/server/laravel/carbon';
import type { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

function vitalsNow(): Carbon {
    return Carbon.parse('2026-10-15 12:00:30');
}

async function connectedMachine(workspace: Workspace | null = null): Promise<Machine> {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new()
        .for(workspace ?? (await WorkspaceFactory.new().create()))
        .create({ cpu_percent: null, memory_used_mb: null });
    await machine.forceFill({ uid: crypto.randomUUID(), certificate_serial: 'abc123' }).save();

    return machine;
}

async function reportVitals(machine: Machine, samples: Record<string, unknown>[]): Promise<void> {
    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples } }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
}

function vitalsSample(ts: number, rx: number, tx: number, load: number[] = [0.5, 0.4, 0.3], processes = 120): Record<string, unknown> {
    return { ts, cpu_percent: 10, mem_used: 2 ** 30, load, process_count: processes, net_rx_bytes: rx, net_tx_bytes: tx, disks: [] };
}

const sampleAt = (ts: number) => MachineSample.query().where('ts', ts).sole();

async function ownerPage(machine: Machine) {
    const workspace = (await machine.related<Workspace>('workspace'))!;
    return actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id);
}

test('telemetry keeps load, processes and the bytes each minute moved, across requests and a reboot', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 600;

    await reportVitals(machine, [vitalsSample(minute, 1_000_000, 500_000)]);
    await machine.refresh();
    expect(machine.load_1).toBe(0.5);
    expect(machine.load_15).toBe(0.3);
    expect(machine.processes).toBe(120);
    expect(machine.net_rx_bytes).toBe(1_000_000);
    expect(machine.net_rx_rate).toBeNull();
    expect(machine.telemetry_ts).toBe(minute);
    expect((await sampleAt(minute)).net_rx).toBeNull();

    await reportVitals(machine, [vitalsSample(minute + 60, 7_000_000, 1_100_000, [1.0, 0.6, 0.35], 130)]);
    await machine.refresh();
    let row = await sampleAt(minute + 60);
    expect(row.net_rx).toBe(6_000_000);
    expect(row.net_tx).toBe(600_000);
    expect(Number(row.load_1)).toEqual(1.0);
    expect(Number(row.load_5)).toEqual(0.6);
    expect(row.processes).toBe(130);
    expect(machine.net_rx_rate).toBe(100_000);
    expect(machine.net_tx_rate).toBe(10_000);
    expect(machine.processes).toBe(130);
    expect(machine.load_1).toBe(1.0);

    await reportVitals(machine, [vitalsSample(minute + 120, 2_000, 1_000)]);
    await machine.refresh();
    row = await sampleAt(minute + 120);
    expect(row.net_rx).toBeNull();
    expect(row.net_tx).toBeNull();
    expect(machine.net_rx_rate).toBeNull();
    expect(machine.net_rx_bytes).toBe(2_000);

    await reportVitals(machine, [vitalsSample(minute + 180, 62_000, 7_000)]);
    await machine.refresh();
    expect((await sampleAt(minute + 180)).net_rx).toBe(60_000);
    expect(machine.net_rx_rate).toBe(1_000);
    expect(machine.net_tx_rate).toBe(100);
});

test('a minute sent in two parts counts every byte once and keeps the rate right', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 600;

    await reportVitals(machine, [vitalsSample(minute, 100, 0)]);
    await reportVitals(machine, [vitalsSample(minute, 300, 0), vitalsSample(minute + 60, 700, 0)]);

    expect((await sampleAt(minute)).net_rx).toBe(200);
    expect((await sampleAt(minute + 60)).net_rx).toBe(400);
    expect((await machine.fresh())!.net_rx_rate).toBe(10);
});

test('an older reading sent late is kept in its minute but moves no bytes and leaves the newest values', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 600;

    await reportVitals(machine, [vitalsSample(minute, 1_000, 0), vitalsSample(minute + 60, 2_000, 0, undefined, 99)]);
    await reportVitals(machine, [vitalsSample(minute - 300, 500, 0, [9, 9, 9], 7)]);

    const late = await sampleAt(minute - 300);
    await machine.refresh();
    expect(late.net_rx).toBeNull();
    expect(Number(late.load_1)).toEqual(9);
    expect(late.processes).toBe(7);
    expect(machine.processes).toBe(99);
    expect(machine.net_rx_bytes).toBe(2_000);
    expect(machine.telemetry_ts).toBe(minute + 60);
});

test('a rate over a long gap is left out rather than shown as current', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 3600;

    await reportVitals(machine, [vitalsSample(minute, 1_000, 0)]);
    await reportVitals(machine, [vitalsSample(minute + 1800, 901_000, 0)]);

    expect((await sampleAt(minute + 1800)).net_rx).toBe(900_000);
    expect((await machine.fresh())!.net_rx_rate).toBeNull();
});

test('a daemon saying hello after a reboot starts the counters again', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    await machine.forceFill({ facts: { hostname: 'box', boot_ts: 1_700_000_000 } }).save();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 600;
    await reportVitals(machine, [vitalsSample(minute, 1_000, 1_000)]);
    const hello = async (boot: number) =>
        (
            await postJson(
                '/api/gateway/hello',
                { serial: 'abc123', hello: { machine_id: machine.uid, daemon_version: 'v0.1.0', supported_majors: [1], facts: { hostname: 'box', boot_ts: boot } } },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await hello(1_700_000_001);
    expect((await machine.fresh())!.net_rx_bytes).toBe(1_000);

    await hello(1_760_000_000);
    expect((await machine.fresh())!.net_rx_bytes).toBeNull();

    await reportVitals(machine, [vitalsSample(minute + 60, 5_000, 5_000)]);
    expect((await sampleAt(minute + 60)).net_rx).toBeNull();
    expect((await machine.fresh())!.net_rx_bytes).toBe(5_000);
});

test('the machine page shows the newest load, processes and network, and the month’s traffic', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    const minute = vitalsNow().startOfMinute().getTimestamp() - 120;
    await reportVitals(machine, [vitalsSample(minute, 1_000_000, 100_000)]);
    await reportVitals(machine, [vitalsSample(minute + 60, 4_000_000, 700_000, [0.75, 0.5, 0.25], 210)]);

    (await ownerPage(machine)).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/MachineShow')
            .missing('preview')
            .where('live.load', [0.75, 0.5, 0.25])
            .where('live.processes', 210)
            .where('live.networkIn', 50_000)
            .where('live.networkOut', 10_000)
            .where('live.at', Carbon.createFromTimestamp(minute + 60).toIso8601String())
            .where('traffic.received', 3_000_000)
            .where('traffic.sent', 600_000)
            .where('traffic.since', Carbon.createFromTimestamp(minute + 60).toIso8601String())
            .etc(),
    );
});

test('the month’s traffic says since when only part of the month was counted', async () => {
    travelTo(vitalsNow());
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const start = vitalsNow().startOfMonth().getTimestamp();
    const row = (ts: number, rx: number | null, tx: number | null) => MachineSample.query().create({ machine_id: machine.id, ts, samples: 1, net_rx: rx, net_tx: tx });
    await row(start + 86_400, 1_000, 10);
    await row(start + 2 * 86_400, 2_000, 20);
    await row(start + 3 * 86_400, null, null);

    expect(await MachineSample.monthTraffic(machine)).toStrictEqual({
        received: 3_000,
        sent: 30,
        since: Carbon.createFromTimestamp(start + 86_400).toIso8601String(),
    });

    await row(start - 600, 5_000, 5_000);
    expect(await MachineSample.monthTraffic(machine)).toStrictEqual({ received: 3_000, sent: 30, since: null });
});

test('a machine with nothing reported shows no load, network, processes or traffic, and no made-up CPU', async () => {
    travelTo(vitalsNow());
    const machine = await connectedMachine();
    await MachineSample.query().create({ machine_id: machine.id, ts: vitalsNow().startOfMinute().getTimestamp(), samples: 1, cpu: 12 });

    (await ownerPage(machine)).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .missing('preview')
            .where('machine.cpu', null)
            .where('live', { cpu: null, memoryMb: null, load: null, processes: null, networkIn: null, networkOut: null, at: null, last: null })
            .where('traffic', null)
            .etc(),
    );
});
