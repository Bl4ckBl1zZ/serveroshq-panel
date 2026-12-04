/** tests/Feature/MachineDisksZfsTest.php */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, type AssertableInertia } from '@tests/harness';
import type { User } from '@/server/models/User';
import { MachineDisks } from '@/server/support/Machines/MachineDisks';

type Sample = { mount: string; used_bytes: number; free_bytes: number; inodes_used: number; inodes_free: number; read_bytes: number; write_bytes: number };
type Fact = { mount: string; device: string; fs_type: string; total_bytes: number };

/**
 * The df fixture as the daemon reports it: facts (device and type per mount) and telemetry (used and
 * available bytes per mount, as statvfs gives them, so a mount's total is used + available).
 */
function zfsMachineDf(): { facts: Fact[]; samples: Sample[] } {
    const bytes = (size: string): number => (size === '0' ? 0.0 : Number.parseFloat(size.slice(0, -1)) * 1024 ** 'KMGTPE'.indexOf(size.slice(-1)) * 1024);
    const facts: Fact[] = [];
    const samples: Sample[] = [];
    const file = path.resolve(import.meta.dirname, '../fixtures/disks/zfs-pools.df.txt');
    for (const line of fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '')) {
        if (line.startsWith('#') || line.startsWith('Filesystem')) continue;
        const [device, size, used, avail, mount, type] = line.trim().split(/\s+/);
        facts.push({ mount, device, fs_type: type, total_bytes: bytes(size) });
        samples.push({ mount, used_bytes: bytes(used), free_bytes: bytes(avail), inodes_used: 0, inodes_free: 0, read_bytes: 0, write_bytes: 0 });
    }

    return { facts, samples };
}

const G = 2 ** 30;
const T = 2 ** 40;

test('the datasets of a ZFS pool count once as the pool, and a FUSE mount reporting 16E is left out', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const df = zfsMachineDf();

    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            {
                envelopes: [
                    { v: 1, kind: 'facts', payload: { hostname: 'nas', memory_bytes: 64 * G, disks: df.facts } },
                    { v: 1, kind: 'telemetry', payload: { samples: [{ ts: Math.floor(Date.now() / 1000), cpu_percent: 5, mem_used: G, disks: df.samples }] } },
                ],
            },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    // appdata: 447G + 32G + 288G used by its datasets, plus the 914G they all share as free space.
    const appdataUsed = (447 + 32 + 288) * G;
    // pool: the used bytes of its seven datasets, plus the 21T they share.
    const poolUsed = Math.trunc(7.4 * G) + 2 * T + 862 * G + 16 * G + 14 * T + Math.trunc(1.1 * T) + 407 * G;

    await machine.refresh();
    expect(machine.disks).toStrictEqual([
        { mount: '/', used: 679 * G, total: (679 + 191) * G },
        { mount: '/mnt/pool', used: poolUsed, total: poolUsed + 21 * T },
        { mount: '/mnt/appdata', used: appdataUsed, total: appdataUsed + 914 * G },
        { mount: '/mnt/fast', used: 241 * G, total: 241 * G + Math.trunc(1.6 * T) },
        { mount: '/mnt/backup', used: Math.trunc(2.1 * 2 ** 20), total: Math.trunc(2.1 * 2 ** 20) + Math.trunc(7.2 * T) },
    ]);

    const disks = machine.disks as { used: number; total: number }[];
    const total = disks.reduce((sum, d) => sum + d.total, 0);
    const used = disks.reduce((sum, d) => sum + d.used, 0);
    // About 20 TB used of 51 TB, where every dataset counted on its own came to 19 of 104 TB
    // (and every mount, the 16E one included, to many exabytes).
    expect(Math.round(used / T)).toEqual(20.0);
    expect(Math.round(total / T)).toEqual(51.0);
    expect(machine.disk_percent).toBe(78);

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page
            .has('machine.disks', 5)
            .where('machine.disks.1.mount', '/mnt/pool')
            .where('machine.facts.disks', (disks: { mount: string }[]) => !disks.map((d) => d.mount).includes('/home/me/9drive-cloud'))
            .etc(),
    );
});

test('readings stored before pools were grouped are grouped when shown', () => {
    const df = zfsMachineDf();
    const stored = df.samples.map((s) => ({ mount: s.mount, used: Math.trunc(s.used_bytes), total: Math.trunc(Math.min(s.used_bytes + s.free_bytes, 2 ** 63 /* PHP_INT_MAX as a float */)) }));

    const once = MachineDisks.clean(stored, { disks: df.facts });

    expect(once.map((d) => d.mount)).toStrictEqual(['/', '/mnt/pool', '/mnt/appdata', '/mnt/fast', '/mnt/backup']);
    expect(MachineDisks.clean(once, { disks: df.facts })).toStrictEqual(once);
});

test('a dataset mounted twice counts once, and datasets of different pools stay apart', () => {
    expect(
        MachineDisks.clean(
            [
                { mount: '/tank', used: 1 * G, total: 101 * G },
                { mount: '/tank/data', used: 40 * G, total: 140 * G },
                { mount: '/srv/data', used: 40 * G, total: 140 * G },
                { mount: '/backup', used: 10 * G, total: 60 * G },
                { mount: '/home', used: 30 * G, total: 200 * G },
                { mount: '/home/.snapshots', used: 30 * G, total: 200 * G },
                { mount: '/mnt/share', used: 500 * G, total: 1000 * G },
            ],
            {
                disks: [
                    { mount: '/tank', device: 'tank', fs_type: 'zfs', total_bytes: 101 * G },
                    { mount: '/tank/data', device: 'tank/data', fs_type: 'zfs', total_bytes: 140 * G },
                    { mount: '/srv/data', device: 'tank/data', fs_type: 'zfs', total_bytes: 140 * G },
                    { mount: '/backup', device: 'backup', fs_type: 'zfs', total_bytes: 60 * G },
                    { mount: '/home', device: '/dev/sda2', fs_type: 'btrfs', total_bytes: 200 * G },
                    { mount: '/home/.snapshots', device: '/dev/sda2', fs_type: 'btrfs', total_bytes: 200 * G },
                    { mount: '/mnt/share', device: 'nas:/export', fs_type: 'nfs4', total_bytes: 1000 * G },
                ],
            },
        ),
    ).toStrictEqual([
        { mount: '/tank', used: 41 * G, total: 141 * G },
        { mount: '/backup', used: 10 * G, total: 60 * G },
        { mount: '/home', used: 30 * G, total: 200 * G },
    ]);
});
