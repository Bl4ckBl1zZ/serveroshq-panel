/** tests/Feature/ScheduledTasksTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

async function scheduledMachine(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:abc123abc123', name: 'shop-db', kind: 'database', manager: 'docker', status: 'running', ports: [], confidence: 90, details: {} },
                    { key: 'systemd:certbot.service', name: 'certbot', kind: 'other', manager: 'systemd', status: 'stopped', ports: [], confidence: 90, details: {} },
                ],
                scheduled: [
                    { source: 'crontab:root', schedule: '0 3 * * *', command: 'docker exec shop-db pg_dumpall > /root/dump.sql', user: 'root' },
                    { source: '/etc/cron.daily', schedule: '@daily', command: '/etc/cron.daily/backup-2021', user: 'root' },
                    {
                        source: 'systemd-timer', schedule: '*-*-* 00,12:00:00', command: 'certbot.service', unit: 'certbot.timer',
                        description: 'Run certbot twice daily', next_run: 'Thu 2026-10-08 00:00:00 UTC', last_run: 'Wed 2026-10-07 12:00:03 UTC',
                    },
                    { source: 'systemd-timer', schedule: 'logrotate.timer', command: 'logrotate.service' },
                ],
            },
        })
        .save();

    return [workspace, machine];
}

test('the machine page lists cron jobs and timers in plain words, linked to their services', async () => {
    const [workspace, machine] = await scheduledMachine();

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page
            .has('scheduled', 4)
            .where('scheduled.0.command', '/etc/cron.daily/backup-2021')
            .where('scheduled.0.when', 'every day')
            .where('scheduled.1.when', 'every day at 03:00')
            .where('scheduled.1.user', 'root')
            .where('scheduled.1.service', { key: 'docker:abc123abc123', name: 'shop-db' })
            .where('scheduled.2.when', 'every day at 00:00 and 12:00')
            .where('scheduled.2.description', 'Run certbot twice daily')
            .where('scheduled.2.nextRun', '2026-10-08T00:00:00+00:00')
            .where('scheduled.2.service.key', 'systemd:certbot.service')
            .where('scheduled.3.when', null)
            .where('scheduled.3.source', 'logrotate.timer')
            .etc(),
    );
});

test('the machine page and get_machine keep millisecond and microsecond timer units', async () => {
    const [workspace, machine] = await scheduledMachine();
    await machine
        .forceFill({
            inventory: {
                ...(machine.inventory as Record<string, unknown>),
                scheduled: [
                    { source: 'systemd-timer', schedule: 'OnUnitActiveSec=500ms', command: 'frequent.service', unit: 'frequent.timer' },
                    { source: 'systemd-timer', schedule: 'OnBootSec=1ms', command: 'once.service', unit: 'once.timer' },
                    { source: 'systemd-timer', schedule: 'OnBootSec=250us', command: 'quick.service', unit: 'quick.timer' },
                ],
            },
        })
        .save();

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/machines/' + machine.id)).assertInertia((page: AssertableInertia) =>
        page
            .has('scheduled', 3)
            .where('scheduled.0.when', 'every 500 milliseconds')
            .where('scheduled.1.when', 'millisecond after the machine starts')
            .where('scheduled.2.when', '250 microseconds after the machine starts')
            .etc(),
    );

    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MachineTools'] });
    const tasks = ((await mcpCall(workspace, await mcpKey(workspace), 'get_machine', { machine: 'web-1' })).data as { scheduledTasks: Record<string, unknown>[] }).scheduledTasks;

    expect(tasks).toHaveLength(3);
    expect(tasks[0].when).toBe('every 500 milliseconds');
    expect(tasks[1].when).toBe('millisecond after the machine starts');
    expect(tasks[2].when).toBe('250 microseconds after the machine starts');
});

test('get_machine includes the scheduled tasks', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MachineTools'] });
    const [workspace] = await scheduledMachine();

    const tasks = ((await mcpCall(workspace, await mcpKey(workspace), 'get_machine', { machine: 'web-1' })).data as { scheduledTasks: Record<string, unknown>[] }).scheduledTasks;

    expect(tasks).toHaveLength(4);
    expect(tasks[1]).toMatchObject({ when: 'every day at 03:00', service: 'docker:abc123abc123', kind: 'cron' });
    expect(tasks[3]).not.toHaveProperty('when');
});
