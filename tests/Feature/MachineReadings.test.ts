/** tests/Feature/MachineReadingsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, travelTo, type AssertableInertia } from '@tests/harness';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineDisks } from '@/server/support/Machines/MachineDisks';

const G = 2 ** 30;
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function readingsNow(): Carbon {
    return Carbon.parse('2026-11-27 12:00:00');
}

async function reportingMachine(workspace: Workspace, name: string, seen: Carbon, attributes: Record<string, unknown> = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, cpu_percent: 66, memory_used_mb: 3431 });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: seen,
            load_1: 0.5,
            load_5: 0.4,
            load_15: 0.3,
            processes: 120,
            net_rx_rate: 2048,
            net_tx_rate: 1024,
            facts: { memory_bytes: 8 * G },
            inventory: {
                scanned_at: seen.getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:nginx0000001', name: 'nginx', kind: 'container', manager: 'docker', status: 'running', ports: [80], confidence: 90, details: {} }],
            },
            service_stats: {
                'docker:nginx0000001': { cpu: 12.5, memUsed: 400_000_000, memLimit: null, pids: 9, netRx: 10, netTx: 20, startedAt: seen.subDay().getTimestamp(), restarts: 1, at: seen.getTimestamp() },
            },
            ...attributes,
        })
        .save();

    return machine;
}

function diskSample(mount: string, used: number, free: number) {
    return { mount, used_bytes: used, free_bytes: free, inodes_used: 0, inodes_free: 0, read_bytes: 0, write_bytes: 0 };
}

test('a machine that stopped reporting shows no current readings, only when and what it last read', async () => {
    travelTo(readingsNow());
    const workspace = await WorkspaceFactory.new().create();
    const machine = await reportingMachine(workspace, 'old-box', Carbon.parse('2026-10-19 13:28:01'));
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspace.url() + '/machines/' + machine.id))
        .assertOk()
        .assertInertia((page: AssertableInertia) =>
            page
                .where('machine.connection', 'offline')
                .where('machine.cpu', null)
                .where('machine.memoryMb', null)
                .where('machine.memory', '–')
                .where('live', {
                    cpu: null,
                    memoryMb: null,
                    load: null,
                    processes: null,
                    networkIn: null,
                    networkOut: null,
                    at: null,
                    last: { at: '2026-10-19T13:28:01+00:00', cpu: 66, memoryMb: 3431 },
                })
                .where('machine.serviceStats.docker:nginx0000001.cpu', null)
                .where('machine.serviceStats.docker:nginx0000001.memUsed', null)
                .where('machine.serviceStats.docker:nginx0000001.pids', null)
                .where('machine.serviceStats.docker:nginx0000001.restarts', 1)
                .etc(),
        );

    (await actingAs(owner).get(workspace.url() + '/machines')).assertInertia((page: AssertableInertia) =>
        page.where('machines.0.cpu', null).where('machines.0.memoryMb', null).where('machines.0.memory', '–'),
    );

    (await actingAs(owner).get(workspace.url('/machines/' + machine.id + '/services/docker:nginx0000001')))
        .assertOk()
        .assertInertia((page: AssertableInertia) =>
            page
                .where('stats.cpu', null)
                .where('stats.memUsed', null)
                .where('stats.netRx', null)
                .where('stats.startedAt', Carbon.parse('2026-10-18 13:28:01').getTimestamp())
                .etc(),
        );
});

test('a reporting machine shows its readings as they are, with no last reading line', async () => {
    travelTo(readingsNow());
    const workspace = await WorkspaceFactory.new().create();
    const machine = await reportingMachine(workspace, 'web-1', readingsNow().subSeconds(20), { telemetry_ts: readingsNow().getTimestamp() - 20 });

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page
            .where('machine.cpu', 66)
            .where('machine.memoryMb', 3431)
            .where('live.cpu', 66)
            .where('live.memoryMb', 3431)
            .where('live.load', [0.5, 0.4, 0.3])
            .where('live.processes', 120)
            .where('live.networkIn', 2048)
            .where('live.last', null)
            .where('machine.serviceStats.docker:nginx0000001.cpu', 12.5)
            .etc(),
    );
});

test('home leaves machines that stopped reporting out of average CPU and the busiest', async () => {
    travelTo(readingsNow());
    const workspace = await WorkspaceFactory.new().create({ onboarded_at: now() });
    await reportingMachine(workspace, 'old-box', Carbon.parse('2026-10-19 13:28:01'));
    await reportingMachine(workspace, 'web-1', readingsNow().subSeconds(20), { cpu_percent: 20 });

    (await actingAs(await ownerOf(workspace)).get(workspace.url())).assertInertia((page: AssertableInertia) =>
        page
            .where('overview.averageCpu', 20)
            .where('overview.reporting', 1)
            .where('busiest', (busiest: { name: string }[]) => JSON.stringify(busiest.map((b) => b.name)) === JSON.stringify(['web-1']))
            .etc(),
    );
});

test('disks count each filesystem once, by device, without the files Docker mounts one by one', async () => {
    travelTo(readingsNow());
    const workspace = await WorkspaceFactory.new().create();
    const used = 42_619_461_632;
    const total = 460_738_027_520;
    const mounts = ['/etc/resolv.conf', '/etc/hostname', '/etc/hosts', '/var/lib/docker'];
    const facts = { memory_bytes: 8 * G, disks: mounts.map((mount) => ({ device: '/dev/vda1', fs_type: 'ext4', mount, total_bytes: 485_473_984_512 })) };
    const machine = await reportingMachine(workspace, 'in-docker', Carbon.parse('2026-10-19 13:28:01'), {
        facts,
        disk_percent: 9,
        disks: mounts.map((mount) => ({ mount, used, total })),
    });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page
            .where('machine.disks', [{ mount: '/var/lib/docker', used, total }])
            .where('machine.diskPercent', 9)
            .where('machine.facts.disks', [{ mount: '/var/lib/docker', device: '/dev/vda1', fs_type: 'ext4', total_bytes: 485_473_984_512 }])
            .etc(),
    );

    (await actingAs(owner).get(workspace.url() + '/machines')).assertInertia((page: AssertableInertia) => page.where('machines.0.disks', [{ mount: '/var/lib/docker', used, total }]));

    expect(
        MachineDisks.clean(
            [
                { mount: '/var/lib/docker', used: 10 * G, total: 50 * G },
                { mount: '/', used: 10 * G, total: 50 * G },
                { mount: '/srv', used: 1 * G, total: 20 * G },
                { mount: '/mnt/b', used: 1 * G, total: 20 * G },
                { mount: '/dev/shm', used: 0, total: 4 * G },
                { mount: '/scratch', used: 2 * G, total: 8 * G },
            ],
            {
                disks: [
                    { mount: '/', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 50 * G },
                    { mount: '/var/lib/docker', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 50 * G },
                    { mount: '/srv', device: '/dev/sdb', fs_type: 'xfs', total_bytes: 20 * G },
                    { mount: '/mnt/b', device: '/dev/sdc', fs_type: 'xfs', total_bytes: 20 * G },
                    { mount: '/scratch', device: 'tmpfs', fs_type: 'tmpfs', total_bytes: 8 * G },
                ],
            },
        ),
    ).toStrictEqual([
        { mount: '/', used: 10 * G, total: 50 * G },
        { mount: '/mnt/b', used: 1 * G, total: 20 * G },
        { mount: '/srv', used: 1 * G, total: 20 * G },
    ]);
});

test('without facts, disks with the same used and total bytes count once under the clearest mount', () => {
    expect(
        MachineDisks.clean(
            [
                { mount: '/etc/hosts', used: 40 * G, total: 400 * G },
                { mount: '/var/lib/docker/volumes', used: 40 * G, total: 400 * G },
                { mount: '/var/lib/docker', used: 40 * G, total: 400 * G },
                { mount: '/data', used: 300 * G, total: 1000 * G },
                { mount: '/app/config.json', used: 300 * G, total: 1000 * G },
            ],
            null,
        ),
    ).toStrictEqual([
        { mount: '/data', used: 300 * G, total: 1000 * G },
        { mount: '/var/lib/docker', used: 40 * G, total: 400 * G },
    ]);
});

test('telemetry stores each filesystem once, using the facts sent with it', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const facts = {
        hostname: 'box',
        disks: [
            { device: '/dev/vda1', fs_type: 'ext4', mount: '/etc/hosts', total_bytes: 100 * G },
            { device: '/dev/vda1', fs_type: 'ext4', mount: '/var/lib/docker', total_bytes: 100 * G },
            { device: '/dev/vdb', fs_type: 'ext4', mount: '/mnt/data', total_bytes: 200 * G },
        ],
    };

    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            {
                envelopes: [
                    { v: 1, kind: 'facts', payload: facts },
                    {
                        v: 1,
                        kind: 'telemetry',
                        payload: {
                            samples: [
                                {
                                    ts: Math.floor(Date.now() / 1000),
                                    cpu_percent: 5,
                                    mem_used: G,
                                    disks: [diskSample('/etc/hosts', 30 * G, 70 * G), diskSample('/var/lib/docker', 30 * G, 70 * G), diskSample('/mnt/data', 20 * G, 180 * G)],
                                },
                            ],
                        },
                    },
                ],
            },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    await machine.refresh();
    expect(machine.disks).toStrictEqual([
        { mount: '/var/lib/docker', used: 30 * G, total: 100 * G },
        { mount: '/mnt/data', used: 20 * G, total: 200 * G },
    ]);
    expect(machine.disk_percent).toBe(30);
});
