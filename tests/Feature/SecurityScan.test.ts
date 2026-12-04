/** tests/Feature/SecurityScanTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withHeaders } from '@tests/harness';
import { MachineResource } from '@/server/http/resources/MachineResource';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { SecurityScan, type SecurityCheck } from '@/server/support/SecurityScan';

async function scannedMachine(listeners: Record<string, unknown>[], services: Record<string, unknown>[] = []): Promise<Machine> {
    const machine = await MachineFactory.new().create();
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            facts: { os: 'ubuntu', os_version: '24.04', kernel: '6.8.0', cpu_cores: 4, memory_bytes: 8 * 1024 ** 3, docker_version: null },
            inventory: { scanned_at: now().getTimestamp(), complete: true, listeners, services },
        })
        .save();

    return machine;
}

function checksByKey(report: { checks: SecurityCheck[] }): Record<string, SecurityCheck> {
    return Object.fromEntries(report.checks.map((c) => [c.key, c]));
}

test('databases open to the internet are flagged, local ones are fine', async () => {
    const machine = await scannedMachine([
        { proto: 'tcp', address: '0.0.0.0', port: 22, exe: '/usr/sbin/sshd', pid: 1 },
        { proto: 'tcp', address: '0.0.0.0', port: 5432, exe: '/usr/lib/postgresql/16/bin/postgres', pid: 2 },
        { proto: 'tcp', address: '::', port: 5432, exe: '/usr/lib/postgresql/16/bin/postgres', pid: 2 },
        { proto: 'tcp', address: '127.0.0.1', port: 6379, exe: '/usr/bin/redis-server', pid: 3 },
    ]);

    const ports = checksByKey(await new SecurityScan().report(machine, null)).ports;

    expect(ports.state).toBe('issue');
    expect(ports.summary).toBe('2 open to the internet · 1 local only');
    const issue = ports.items.find((i) => i.tone === 'issue')!.text;
    expect(issue).toContain('5432/tcp');
    expect(issue).toContain('PostgreSQL');

    const safe = await scannedMachine([{ proto: 'tcp', address: '127.0.0.1', port: 5432, exe: 'postgres', pid: 2 }]);
    expect(checksByKey(await new SecurityScan().report(safe, null)).ports.state).toBe('ok');
});

test('the updates check follows its job, and the report finishes when it does', async () => {
    const machine = await scannedMachine([]);
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'package_updates', state: 'running', log: [] });
    const scan = new SecurityScan();

    let report = await scan.report(machine, job);
    expect(checksByKey(report).updates.state).toBe('scanning');
    expect(report.finished).toBe(false);

    await job.forceFill({ state: 'succeeded', result: { upgradable: ['openssl 3.0.13 → 3.0.14', 'curl 8.5 → 8.6'], security: ['openssl 3.0.13 → 3.0.14 (noble-security)'] } }).save();
    report = await scan.report(machine, job);

    expect(checksByKey(report).updates).toMatchObject({ state: 'warn', summary: '1 security update waiting' });
    expect(checksByKey(report).updates.items[0].text).toBe('openssl');
    expect(report.finished).toBe(true);
});

test('the system check reads Docker from discovery when the daemon gives no version', async () => {
    const withDocker = await scannedMachine([], [{ key: 'systemd:docker.service', name: 'docker', status: 'running' }]);
    const without = await scannedMachine([], [{ key: 'systemd:nginx.service', name: 'nginx', status: 'running' }]);
    const scan = new SecurityScan();

    expect(checksByKey(await scan.report(withDocker, null)).system.items.map((i) => i.text)).toContain('Docker is running');
    expect(checksByKey(await scan.report(without, null)).system.items.map((i) => i.text)).toContain('Docker isn’t installed, so deploys won’t run yet');
});

test('starting a scan queues an updates check, and polling reports it', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await scannedMachine([]);
    await machine.forceFill({ workspace_id: workspace.id }).save();
    const url = workspace.url() + '/machines/' + machine.id + '/scan';
    const owner = (await workspace.related<User>('owner'))!;

    const jobId = (await actingAs(owner).postJson(url)).assertAccepted().json('jobId') as string;
    expect((await DaemonJob.query().find(jobId))!.kind).toBe('package_updates');

    (await actingAs(owner).getJson(url + '?job=' + jobId)).assertOk().assertJsonPath('finished', false).assertJsonPath('checks.1.state', 'scanning');
});

test('a new server walks through its setup stages, and the first scan starts on its own', () => setupStages());

export async function setupStages(): Promise<void> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID() }).save();
    const resolved = async () => new MachineResource((await machine.fresh())!).resolve();
    const stage = async () => (await resolved()).setup;

    expect(await stage()).toBe('connecting');

    const ingest = async (envelope: Record<string, unknown>) =>
        (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, ...envelope }] })).assertOk();

    await ingest({ kind: 'heartbeat', payload: { daemon_version: 'v1' } });
    expect(await stage()).toBe('discovering');

    await ingest({ kind: 'inventory', payload: { scanned_at: now().getTimestamp(), complete: true, services: [], listeners: [] } });

    const scan = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'package_updates').sole();
    expect(await stage()).toBe('securing');

    await scan.forceFill({ state: 'succeeded', result: { upgradable: [], security: [] } }).save();
    expect(await stage()).toBeNull();
    expect((await resolved()).setupFindings).toBe(0);

    await ingest({ kind: 'inventory', payload: { scanned_at: now().getTimestamp() + 1, complete: true, services: [], listeners: [] } });
    expect(await DaemonJob.query().where('machine_id', machine.id).where('kind', 'package_updates').count()).toBe(1);
}
