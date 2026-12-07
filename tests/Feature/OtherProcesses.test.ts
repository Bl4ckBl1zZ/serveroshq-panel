/** tests/Feature/OtherProcessesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory } from '@tests/factories';
import { actingAs, config, now, postJson, travel, travelTo, type AssertableInertia } from '@tests/harness';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

async function machineSendingOther(): Promise<Machine> {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return machine;
}

async function sendOther(machine: Machine, payload: Record<string, unknown>): Promise<void> {
    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'telemetry', payload }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
}

test('what runs outside the services is kept and shown on the machine page', async () => {
    travelTo('2026-12-06 12:00:00');
    const machine = await machineSendingOther();

    await sendOther(machine, {
        samples: [],
        other: {
            cpu_percent: 53.26,
            mem_used: 3 * 2 ** 30,
            processes: 212,
            top: [
                { name: 'claude', user: 'deploy', cpu_percent: 41.256, mem_used: 2 ** 30, processes: 3 },
                { name: 'kernel', user: 'root', kernel: true, cpu_percent: 250, mem_used: 0, processes: 180 },
                { name: 'x'.repeat(200), cpu_percent: 'lots', mem_used: 2 ** 30 },
                { name: 'bash', user: 'deploy', cpu_percent: 0.1, mem_used: 3 * 2 ** 20, processes: 2 },
                { user: 'nameless' },
                'not a group',
            ],
        },
    });

    const other = (await machine.refresh()).other_processes!;
    expect(other.cpu).toEqual(53.26);
    expect(other.memUsed).toBe(3 * 2 ** 30);
    expect(other.processes).toBe(212);
    expect(other.at).toBe(now().getTimestamp());
    expect(other.top).toHaveLength(3);
    expect(other.top[0]).toEqual({ name: 'claude', user: 'deploy', kernel: false, cpu: 41.26, memUsed: 2 ** 30, processes: 3 });
    expect(other.top[1].kernel).toBe(true);
    expect(other.top[1].cpu).toEqual(100);
    expect([...other.top[2].name]).toHaveLength(64);
    expect(other.top[2].cpu).toEqual(0);
    expect(other.top.map((group) => group.name)).not.toContain('bash');

    const workspace = (await machine.related<Workspace>('workspace'))!;
    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page.where('machine.otherProcesses.top.0.name', 'claude').where('machine.otherProcesses.processes', 212).etc(),
    );
});

test('a batch that says nothing about other processes leaves the last reading alone', async () => {
    const machine = await machineSendingOther();
    await sendOther(machine, { samples: [], other: { cpu_percent: 5, mem_used: 10, processes: 1, top: [] } });

    await sendOther(machine, { samples: [{ ts: now().getTimestamp(), service: 'docker:abc', cpu_percent: 1 }] });

    expect((await machine.refresh()).other_processes!.cpu).toEqual(5);
});

test('an old reading of other processes is not shown', async () => {
    const machine = await machineSendingOther();
    await sendOther(machine, { samples: [], other: { cpu_percent: 5, mem_used: 10, processes: 1, top: [] } });
    expect((await machine.refresh()).otherProcessesNow()).not.toBeNull();

    travel(Machine.OTHER_PROCESSES_FRESH_SECS + 1).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();

    expect((await machine.refresh()).otherProcessesNow()).toBeNull();
});
