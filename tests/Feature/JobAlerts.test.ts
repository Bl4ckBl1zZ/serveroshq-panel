/** tests/Feature/JobAlertsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, postJson, travel } from '@tests/harness';
import { now } from '@/server/laravel/clock';
import type { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { JobAlerts } from '@/server/support/Health/JobAlerts';
import { MachineSample } from '@/server/models/MachineSample';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function alertingMachine(): Promise<[Workspace, Machine]> {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine];
}

async function backupFinishing(machine: Machine, state: string, error: string | null = null): Promise<Backup> {
    const backup = await machine.backups().create({ service: 'docker:db', service_name: 'postgres', trigger: 'scheduled', state });
    await backup.forceFill({ error, finished_at: now() }).save();
    await JobAlerts.make().backupFinished(backup);

    return backup;
}

let tick = 0;
async function deployFinishing(machine: Machine, state: string, error: string | null = null): Promise<DaemonJob> {
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'api',
        state,
        error: error ? { message: error } : null,
        finished_at: now(),
    });
    await job.forceFill({ created_at: now().addSeconds(++tick) }).save();
    await JobAlerts.make().deployFinished(job);

    return job;
}

async function alertSubjects(workspace: Workspace): Promise<string[]> {
    return Notification.sent(await ownerOf(workspace), MonitorAlert).map((n) => (n as MonitorAlert).subject);
}

test('a failing backup alerts once, not for every failure in a row, and again when it works', async () => {
    const [workspace, machine] = await alertingMachine();

    await backupFinishing(machine, 'succeeded');
    await backupFinishing(machine, 'failed', 'The bucket said 403 Forbidden.');
    await backupFinishing(machine, 'failed', 'The bucket said 403 Forbidden.');
    await backupFinishing(machine, 'succeeded');
    await backupFinishing(machine, 'succeeded');

    expect(await alertSubjects(workspace)).toEqual(['postgres on web-1 couldn’t be backed up', 'postgres on web-1 is backing up again']);
    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n) => (n as MonitorAlert).lines.includes('The bucket said 403 Forbidden.'));
});

test('a failing deploy alerts once with why, and again when one works', async () => {
    const [workspace, machine] = await alertingMachine();

    await deployFinishing(machine, 'succeeded');
    await deployFinishing(machine, 'failed', 'npm run build exited with 1');
    await deployFinishing(machine, 'timed_out');
    await deployFinishing(machine, 'cancelled');
    await deployFinishing(machine, 'succeeded');

    expect(await alertSubjects(workspace)).toEqual(['api on web-1 failed to deploy', 'api on web-1 deployed']);
    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n) => (n as MonitorAlert).lines.includes('npm run build exited with 1'));
});

test('the first deploy failing alerts, and a first success says nothing', async () => {
    const [workspace, machine] = await alertingMachine();

    await deployFinishing(machine, 'succeeded');
    expect(await alertSubjects(workspace)).toEqual([]);

    const [other, fresh] = await alertingMachine();
    await deployFinishing(fresh, 'failed');
    expect(await alertSubjects(other)).toEqual(['api on web-1 failed to deploy']);
});

test('machines under planned work stay quiet', async () => {
    const [workspace, machine] = await alertingMachine();
    await machine.forceFill({ maintenance_until: now().addHour() }).save();

    await backupFinishing(machine, 'failed');
    await deployFinishing(machine, 'failed');

    expect(await alertSubjects(workspace)).toEqual([]);
});

test('a dip between CPU checks resets the ten-minute window and recovery needs less than 80%', async () => {
    const [workspace, machine] = await alertingMachine();
    const check = async (percent: number) => {
        await machine.forceFill({ cpu_percent: percent, last_seen_at: now() }).save();
        return MachineWatcher.make().run();
    };
    expect(await check(90)).toBe(0);
    travel(5).minutes();
    await MachineSample.record(machine, [{ ts: now().getTimestamp(), cpu: 89, mem: null, disk: null }]);
    travel(6).minutes();
    expect(await check(96)).toBe(0);
    travel(10).minutes();
    expect(await check(90)).toBe(1);
    expect(await check(99)).toBe(0);
    expect(await check(80)).toBe(0);
    expect(await check(79)).toBe(1);
    expect(await alertSubjects(workspace)).toEqual(['web-1’s CPU usage is at 90%', 'web-1’s CPU usage is back to normal']);
});

test('memory alerts once it stays high, not for a spike, and again when it’s back to normal', async () => {
    const [workspace, machine] = await alertingMachine();
    await machine.forceFill({ facts: { memory_bytes: 4000 * 1048576 } }).save();
    const watch = () => MachineWatcher.make().run();
    const memory = (percent: number) => machine.forceFill({ memory_used_mb: 40 * percent, last_seen_at: now() }).save();

    await memory(95);
    expect(await watch()).toBe(0);
    travel(5).minutes();
    await memory(95);
    expect(await watch()).toBe(0);
    await memory(70);
    expect(await watch()).toBe(0);

    await memory(96);
    await watch();
    travel(11).minutes();
    await memory(96);
    expect(await watch()).toBe(1);
    expect(await watch()).toBe(0);

    await memory(88);
    expect(await watch()).toBe(0);
    await memory(60);
    expect(await watch()).toBe(1);

    expect(await alertSubjects(workspace)).toEqual(['web-1 is using 96% of its memory', 'web-1’s memory is back to normal']);
});

test('a deploy the daemon reports as failed alerts, through the gateway', async () => {
    const [workspace, machine] = await alertingMachine();
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'api', state: 'running' });

    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'failed', error: { message: 'Health check never passed' } } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();

    expect(await alertSubjects(workspace)).toEqual(['api on web-1 failed to deploy']);
});
