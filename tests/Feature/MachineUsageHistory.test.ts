/** tests/Feature/MachineUsageHistoryTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, travelTo, type AssertableInertia } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

const G = 2 ** 30;

function usageNow(): Carbon {
    return Carbon.parse('2026-10-05 12:00:30');
}

async function sendTelemetry(machine: Machine, samples: Record<string, unknown>[]): Promise<void> {
    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples } }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
}

async function usageReload(workspace: Workspace, machine: Machine, range: string): Promise<Record<string, unknown>> {
    const url = workspace.url() + '/machines/' + machine.id;
    const owner = (await workspace.related<User>('owner'))!;
    const version = (await actingAs(owner).get(url)).inertiaPage().version;

    return (
        await actingAs(owner)
            .withHeaders({
                'X-Inertia': 'true',
                'X-Inertia-Version': String(version ?? ''),
                'X-Inertia-Partial-Component': 'workspace/MachineShow',
                'X-Inertia-Partial-Data': 'history,range',
            })
            .get(url + '?range=' + range)
    )
        .assertOk()
        .json('props') as Record<string, unknown>;
}

test('telemetry folds machine readings into minutes with their average and peak', async () => {
    travelTo(usageNow());
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const minute = usageNow().startOfMinute().getTimestamp();
    const disk = { mount: '/', used_bytes: 40 * G, free_bytes: 60 * G };

    await sendTelemetry(machine, [
        { ts: minute + 5, cpu_percent: 10, mem_used: G, disks: [disk] },
        { ts: minute + 20, cpu_percent: 90, mem_used: 3 * G },
        { ts: minute + 20, service: 'docker:abc', cpu_percent: 100 },
        { ts: minute - 31 * 86400, cpu_percent: 100 },
    ]);
    await sendTelemetry(machine, [{ ts: minute + 9999, cpu_percent: 20, mem_used: 2 * G }]);

    const sample = await MachineSample.query().sole();
    expect(sample.ts).toBe(minute);
    expect(sample.samples).toBe(3);
    expect(Number(sample.cpu)).toEqual(40);
    expect(Number(sample.cpu_max)).toEqual(90);
    expect(sample.mem_used).toBe(2 * G);
    expect(sample.mem_max).toBe(3 * G);
    expect(sample.disk_percent).toBe(40);
});

test('the machine page loads usage history only when asked, with gaps where nothing came in', async () => {
    travelTo(usageNow());
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const minute = usageNow().startOfMinute().getTimestamp();
    for (const [ts, cpu, max] of [[minute, 40, 90], [minute - 120, 10, 15], [minute - 7200, 99, 99]]) {
        await MachineSample.query().create({ machine_id: machine.id, ts, samples: 6, cpu, cpu_max: max, mem_used: 100, mem_max: 200, disk_percent: 50 });
    }

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page.where('range', '24h').missing('history').has('recent', 60).where('recent.59.cpuMax', 90).etc(),
    );

    const props = await usageReload(workspace, machine, '1h');
    const history = props.history as Record<string, unknown>[];
    expect(props.range).toBe('1h');
    expect(history).toHaveLength(60);
    expect(history[59]).toEqual({ ts: minute, cpu: 40, cpuMax: 90, mem: 100, memMax: 200, disk: 50 });
    expect(history[58].cpu).toBeNull();
    expect(history[57].cpu).toEqual(10);
    expect(history[0].cpu).toBeNull();
});

test('longer ranges combine minutes, keeping the highest peak', async () => {
    travelTo(usageNow());
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const midday = usageNow().startOfMinute().getTimestamp();
    for (const [ts, cpu, max] of [[midday - 3600, 10, 100], [midday - 60, 30, 35], [midday, 5, 6]]) {
        await MachineSample.query().create({ machine_id: machine.id, ts, samples: 1, cpu, cpu_max: max });
    }

    const history = (await usageReload(workspace, machine, '30d')).history as Record<string, unknown>[];
    expect(history).toHaveLength(120);
    expect(history[119]).toMatchObject({ ts: midday, cpu: 5 });
    expect(history[118]).toMatchObject({ ts: midday - 21600, cpu: 20, cpuMax: 100 });
});

test('usage history older than 30 days is pruned', async () => {
    const machine = await MachineFactory.new().create();
    await MachineSample.query().create({ machine_id: machine.id, ts: now().subDays(31).getTimestamp(), samples: 1, cpu: 1 });
    await MachineSample.query().create({ machine_id: machine.id, ts: now().subDays(29).getTimestamp(), samples: 1, cpu: 1 });

    await artisan('logs:prune').assertSuccessful();

    expect(await MachineSample.query().count()).toBe(1);
});
