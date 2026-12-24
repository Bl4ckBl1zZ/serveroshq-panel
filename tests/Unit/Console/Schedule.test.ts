/**
 * The scheduler: every routes/console.php entry against port/manifest/schedule.json, cron
 * due-ness at sample times, the per-minute / per-30s-slot runner, the overlap and one-server
 * locks, the heartbeat closure and skipping unported commands.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';
import { time, travelTo } from '@/server/laravel/clock';
import { Artisan, commandModules } from '@/server/console/kernel';
import {
    buildSchedule,
    daemonReleaseMinute,
    defaultInstallPing,
    runEvent,
    Schedule,
    ScheduleRunner,
    SCHEDULER_HEARTBEAT_KEY,
    setInstallPingSchedule,
    type ScheduleEntryData,
} from '@/server/console/schedule';

const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../port/manifest/schedule.json'), 'utf8')) as {
    by_edition: Record<'cloud' | 'self-hosted', ScheduleEntryData[]>;
};

afterEach(() => {
    setInstallPingSchedule(defaultInstallPing);
    Artisan.forget('test:tick');
});

const at = (iso: string) => new Date(iso);
const commandsDue = async (iso: string) =>
    (await buildSchedule())
        .dueEvents(at(iso))
        .map((e) => e.command ?? e.description)
        .sort();

describe('entries', () => {
    it('match schedule.json on cloud', async () => {
        setConfig({ 'serveros.edition': 'cloud' });
        const events = (await buildSchedule()).events().map((e) => e.toJSON());
        expect(events).toHaveLength(37);
        expect(events).toEqual(manifest.by_edition.cloud);
    });

    it('match schedule.json on self-hosted, install:ping included when telemetry is on', async () => {
        setConfig({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.enabled': true });
        const events = (await buildSchedule()).events().map((e) => e.toJSON());
        expect(events).toHaveLength(41);
        const expected = manifest.by_edition['self-hosted'];
        // These minutes depend on the install id and the app key.
        const variable = ['artisan install:ping', 'artisan daemon:sync-releases'];
        expect(events.map((e) => (variable.includes(e.command ?? '') ? { ...e, expression: '' } : e))).toEqual(
            expected.map((e) => (variable.includes(e.command ?? '') ? { ...e, expression: '' } : e)),
        );
        expect(events.at(-1)?.expression).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    });

    it('leave install:ping out without telemetry', async () => {
        setConfig({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.enabled': false });
        const events = (await buildSchedule()).events();
        expect(events).toHaveLength(40);
        expect(events.map((e) => e.command)).not.toContain('artisan install:ping');
    });

    it('take install:ping from the hook', async () => {
        setConfig({ 'serveros.edition': 'self-hosted' });
        setInstallPingSchedule({ enabled: () => true, dailyAt: () => '05:07' });
        const ping = (await buildSchedule()).events().find((e) => e.command === 'artisan install:ping');
        expect(ping?.expression).toBe('7 5 * * *');
        expect(ping?.expiresAt).toBe(30);
    });

    it('compile parameters like Laravel', async () => {
        const prune = (await buildSchedule()).events().find((e) => e.command?.startsWith('artisan model:prune'));
        expect(prune?.artisanCommand).toBe("model:prune --model='App\\Models\\ChatPost'");
    });
});

describe('due events', () => {
    it('are the every-minute ones on an ordinary minute', async () => {
        setConfig({ 'serveros.edition': 'cloud' });
        expect(await commandsDue('2026-12-08T10:07:00Z')).toEqual(
            [
                'artisan agents:dispatch',
                'artisan apps:autoscale',
                'artisan apps:cloud-cleanup',
                'artisan apps:run-schedules',
                'artisan deploys:release-waiting',
                'artisan domains:check',
                'artisan integrations:incidents',
                'artisan integrations:metrics',
                'artisan logs:flush-buffers',
                'artisan machines:watch',
                'artisan maintenance:tick',
                'artisan monitors:run',
                'artisan projects:tick',
                'artisan moves:tick',
                'artisan ssh-access:end',
                'artisan updates:tick',
                'artisan workflows:tick',
                'scheduler-heartbeat',
            ].sort(),
        );
    });

    it('add the hourly, ten, fifteen and five minute ones on the hour', async () => {
        setConfig({ 'serveros.edition': 'cloud' });
        const due = await commandsDue('2026-12-08T10:00:00Z');
        for (const c of [
            'backups:run-due',
            'logs:prune',
            'logs:roll-up-counts',
            'traffic:roll-up',
            'view-as:close-stale',
            'imports:tidy',
            'integrations:railway',
            'secrets:check',
            'images:check',
            'security:cves',
            'plans:expire-manual',
            'plans:end-grace',
            'deploy-sources:prune',
        ])
            expect(due).toContain(`artisan ${c}`);
        expect(due).toHaveLength(31);
        expect(await commandsDue('2026-12-08T10:05:00Z')).toContain('artisan integrations:railway');
        expect(await commandsDue('2026-12-08T10:07:00Z')).not.toContain('artisan integrations:railway');
    });

    it('include the daily, weekly and hourlyAt ones at their minute', async () => {
        setConfig({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.enabled': false });
        expect(await commandsDue('2026-12-08T03:17:00Z')).toContain('artisan monitors:run --prune');
        expect(await commandsDue('2026-12-08T03:23:00Z')).toContain('artisan workflows:tick --prune');
        expect(await commandsDue('2026-12-08T03:29:00Z')).toEqual(expect.arrayContaining(["artisan model:prune --model='App\\Models\\ChatPost'"]));
        expect(await commandsDue(`2026-12-08T03:${String(daemonReleaseMinute()).padStart(2, '0')}:00Z`)).toContain('artisan daemon:sync-releases');
        expect(await commandsDue('2026-12-08T04:19:00Z')).toContain('artisan email-domains:recheck');
        expect(await commandsDue('2026-12-08T10:23:00Z')).toContain('artisan updates:check-due');
        expect(await commandsDue('2026-12-08T10:41:00Z')).toContain('artisan panel:check-updates');
        expect(await commandsDue('2026-12-08T10:47:00Z')).toContain('artisan panel:check-health');
        // Monday 2026-12-07 07:41 UTC; not on Tuesday.
        expect(await commandsDue('2026-12-07T07:41:30Z')).toContain('artisan summaries:send');
        expect(await commandsDue('2026-12-08T07:41:00Z')).not.toContain('artisan summaries:send');
    });

    it('follow the schedule timezone', async () => {
        setConfig({ 'app.schedule_timezone': 'Europe/Berlin' });
        const schedule = new Schedule();
        const e = schedule.command('test:tick').dailyAt('03:17');
        expect(e.isDue(at('2026-12-08T02:17:00Z'))).toBe(true);
        expect(e.isDue(at('2026-12-08T03:17:00Z'))).toBe(false);
    });
});

describe('the runner', () => {
    it('runs each event once a minute, and thirty-second ones once a slot', () => {
        const schedule = new Schedule();
        const minute = schedule.command('test:tick').everyMinute();
        const half = schedule.command('test:tick --half').everyThirtySeconds();
        const runner = new ScheduleRunner(schedule);
        expect(runner.claimDue(at('2026-12-08T10:07:00Z'))).toEqual([minute, half]);
        expect(runner.claimDue(at('2026-12-08T10:07:01Z'))).toEqual([]);
        expect(runner.claimDue(at('2026-12-08T10:07:29Z'))).toEqual([]);
        expect(runner.claimDue(at('2026-12-08T10:07:30Z'))).toEqual([half]);
        expect(runner.claimDue(at('2026-12-08T10:07:59Z'))).toEqual([]);
        expect(runner.claimDue(at('2026-12-08T10:08:02Z'))).toEqual([minute, half]);
    });

    it('runs commands through the kernel, and skips unported ones', async () => {
        const ran: string[] = [];
        Artisan.command('test:tick {--half}', (cmd) => {
            ran.push(cmd.option('half') ? 'half' : 'minute');
        });
        const schedule = new Schedule();
        schedule.command('test:tick').everyMinute().withoutOverlapping(5);
        schedule.command('test:tick --half').everyThirtySeconds().runInBackground();
        schedule.command('backups:run-due').everyMinute();
        // Every app command is ported now, so one is taken out for this check.
        const saved = commandModules.RunDueBackups;
        delete commandModules.RunDueBackups;
        const outcomes = await new ScheduleRunner(schedule).tick(at('2026-12-08T10:07:00Z')).finally(() => {
            commandModules.RunDueBackups = saved;
        });
        expect(outcomes.map((o) => o.status)).toEqual(['ran', 'not-ported', 'ran']);
        expect(ran.sort()).toEqual(['half', 'minute']);
        // The overlap lock is released after the run.
        expect(await Cache.lock(schedule.events()[0].mutexName(), 300).get()).toBe(true);
    });

    it('skips an event while its overlap lock is held', async () => {
        Artisan.command('test:tick', () => 0);
        const event = new Schedule().command('test:tick').everyMinute().withoutOverlapping(5);
        expect(event.mutexName()).toMatch(/^framework\/schedule-[0-9a-f]{40}$/);
        const lock = Cache.lock(event.mutexName(), 300);
        expect(await lock.get()).toBe(true);
        expect((await runEvent(event)).status).toBe('skipped-overlapping');
        await lock.release();
        expect((await runEvent(event)).status).toBe('ran');
    });

    it('runs onOneServer events once per minute across runners', async () => {
        Artisan.command('test:tick', () => 0);
        const schedule = new Schedule();
        schedule.command('test:tick').everyMinute().onOneServer();
        const t = at('2026-12-08T10:07:00Z');
        expect((await new ScheduleRunner(schedule).tick(t))[0].status).toBe('ran');
        expect((await new ScheduleRunner(schedule).tick(t))[0].status).toBe('skipped-other-server');
        expect((await new ScheduleRunner(schedule).tick(at('2026-12-08T10:08:00Z')))[0].status).toBe('ran');
    });

    it('reports a failing closure instead of throwing', async () => {
        const schedule = new Schedule();
        schedule
            .call(() => {
                throw new Error('nope');
            })
            .everyMinute()
            .name('broken');
        const [outcome] = await new ScheduleRunner(schedule).tick(at('2026-12-08T10:07:00Z'));
        expect(outcome.status).toBe('failed');
    });

    it('writes the heartbeat', async () => {
        travelTo('2026-12-08T10:07:00Z');
        const heartbeat = (await buildSchedule()).events()[0];
        expect(heartbeat.description).toBe('scheduler-heartbeat');
        expect((await runEvent(heartbeat)).status).toBe('ran');
        expect(await Cache.get(SCHEDULER_HEARTBEAT_KEY)).toBe(time());
    });
});
