/**
 * The scheduler (routes/console.php's Schedule::... entries, Illuminate\Console\Scheduling).
 *
 *   const schedule = await buildSchedule();         // every entry for config('serveros.edition')
 *   schedule.events();                              // ScheduledEvent[] (command, expression, flags)
 *   schedule.dueEvents(new Date('2026-12-07T07:41:00Z'));
 *   const runner = new ScheduleRunner(schedule);
 *   await runner.tick();                            // what the worker calls every second
 *
 * Entries are defined in `defineSchedule()` with Laravel's fluent API, line for line.
 * Every-minute-or-slower events run once in a minute whose cron matches; `everyThirtySeconds`
 * events run in each 30 s slot of such a minute (Laravel's repeatSeconds). Command events
 * run in this process through the console kernel (Laravel spawns `php artisan ...`):
 * unported commands are skipped and reported once, failures are reported, never thrown.
 *
 * Locks, on the cache store (so `cache_locks` with the database store):
 *   - withoutOverlapping: `framework/schedule-` + sha1(expression + 'php artisan <command>'),
 *     for expiresAt minutes, released when the run ends (CacheEventMutex).
 *   - onOneServer: the same name + the minute ('Hi'), 3600 s, never released (CacheSchedulingMutex).
 *
 * Not ported: evenInMaintenanceMode (no entry uses it; maintenance mode isn't ported),
 * output capture (sendOutputTo/emailOutputTo, unused).
 */
import crypto from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { nowMs, time } from '@/server/laravel/clock';
import { Edition } from '@/server/support/Edition';
import { Heartbeat } from '@/server/support/Heartbeat';
import { Log, report } from '@/server/log';
import { currentExtensions } from '@/server/support/Extensions/bridge';
import { CommandNotPortedException, isCommandPorted, runCommand } from './kernel';

/** App\Support\SchedulerHeartbeat::KEY. */
export const SCHEDULER_HEARTBEAT_KEY = Heartbeat.Scheduler.key;

export type EventCallback = () => unknown;

export class ScheduledEvent {
    expression = '* * * * *';
    repeatSeconds: number | null = null;
    timezone: string;
    withoutOverlappingFlag = false;
    /** withoutOverlapping lock lifetime, minutes. */
    expiresAt = 1440;
    onOneServerFlag = false;
    runInBackgroundFlag = false;
    evenInMaintenanceModeFlag = false;
    description: string | null = null;

    constructor(
        /** The artisan command line ('monitors:run --prune'), null for closures. */
        readonly artisanCommand: string | null,
        readonly callback: EventCallback | null = null,
    ) {
        this.timezone = String(config('app.schedule_timezone', null) ?? config('app.timezone', 'UTC') ?? 'UTC');
    }

    /** As in schedule.json: 'artisan backups:run-due' (Laravel: "'/usr/bin/php' 'artisan' backups:run-due"). */
    get command(): string | null {
        return this.artisanCommand === null ? null : `artisan ${this.artisanCommand}`;
    }

    // ---------------------------------------------------------------- frequencies (ManagesFrequencies)

    cron(expression: string): this {
        this.expression = expression;
        return this;
    }
    private spliceIntoPosition(position: number, value: string | number): this {
        const segments = this.expression.split(' ');
        segments[position - 1] = String(value);
        return this.cron(segments.join(' '));
    }
    everySecondsRepeat(seconds: number): this {
        this.repeatSeconds = seconds;
        return this.everyMinute();
    }
    everyThirtySeconds(): this {
        return this.everySecondsRepeat(30);
    }
    everyMinute(): this {
        return this.spliceIntoPosition(1, '*');
    }
    everyFiveMinutes(): this {
        return this.spliceIntoPosition(1, '*/5');
    }
    everyTenMinutes(): this {
        return this.spliceIntoPosition(1, '*/10');
    }
    everyFifteenMinutes(): this {
        return this.spliceIntoPosition(1, '*/15');
    }
    everyThirtyMinutes(): this {
        return this.spliceIntoPosition(1, '0,30');
    }
    hourly(): this {
        return this.spliceIntoPosition(1, 0);
    }
    hourlyAt(minute: number): this {
        return this.spliceIntoPosition(1, minute);
    }
    daily(): this {
        return this.hourlyAt(0).spliceIntoPosition(2, 0);
    }
    dailyAt(time: string): this {
        const [hour, minute = '0'] = time.split(':');
        return this.spliceIntoPosition(2, Number(hour)).spliceIntoPosition(1, Number(minute));
    }
    weeklyOn(dayOfWeek: number | string, time = '0:0'): this {
        this.dailyAt(time);
        return this.spliceIntoPosition(5, dayOfWeek);
    }

    // ---------------------------------------------------------------- options

    withoutOverlapping(expiresAt = 1440): this {
        this.withoutOverlappingFlag = true;
        this.expiresAt = expiresAt;
        return this;
    }
    onOneServer(): this {
        this.onOneServerFlag = true;
        return this;
    }
    runInBackground(): this {
        this.runInBackgroundFlag = true;
        return this;
    }
    evenInMaintenanceMode(): this {
        this.evenInMaintenanceModeFlag = true;
        return this;
    }
    name(description: string): this {
        this.description = description;
        return this;
    }
    timezoneIs(timezone: string): this {
        this.timezone = timezone;
        return this;
    }

    // ---------------------------------------------------------------- state

    /** Event::mutexName / CallbackEvent::mutexName. */
    mutexName(): string {
        const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');
        if (this.artisanCommand === null) return `framework/schedule-${sha1(this.description ?? '')}`;
        return `framework/schedule-${sha1(this.expression + `php artisan ${this.artisanCommand}`)}`;
    }

    /** Whether the cron expression matches the minute containing `at` (seconds ignored). */
    isDue(at: Date): boolean {
        const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
        return CronExpressionParser.parse(this.expression, { tz: this.timezone }).includesDate(minute);
    }

    isRepeatable(): boolean {
        return this.repeatSeconds !== null;
    }

    /** schedule.json's shape, for listings and tests. */
    toJSON(): ScheduleEntryData {
        return {
            command: this.command,
            description: this.description,
            expression: this.expression,
            repeatSeconds: this.repeatSeconds,
            timezone: this.timezone,
            withoutOverlapping: this.withoutOverlappingFlag,
            expiresAt_minutes: this.expiresAt,
            onOneServer: this.onOneServerFlag,
            runInBackground: this.runInBackgroundFlag,
            evenInMaintenanceMode: this.evenInMaintenanceModeFlag,
        };
    }
}

export interface ScheduleEntryData {
    command: string | null;
    description: string | null;
    expression: string;
    repeatSeconds: number | null;
    timezone: string;
    withoutOverlapping: boolean;
    expiresAt_minutes: number;
    onOneServer: boolean;
    runInBackground: boolean;
    evenInMaintenanceMode: boolean;
}

/** Escape a parameter like Symfony's ProcessUtils::escapeArgument (POSIX). */
function escapeArgument(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Schedule::compileParameters. */
function compileParameters(parameters: Record<string, unknown> | unknown[]): string {
    const entries = Array.isArray(parameters) ? parameters.map((v, i) => [i, v] as const) : Object.entries(parameters);
    return entries
        .map(([key, value]) => {
            if (Array.isArray(value)) {
                const items = value.map((v) => escapeArgument(String(v)));
                return typeof key === 'string' && key.startsWith('--') ? items.map((v) => `${key}=${v}`).join(' ') : items.join(' ');
            }
            let v = String(value);
            if (!/^-?\d+(\.\d+)?$/.test(v) && !/^(-.$|--.*)/i.test(v)) v = escapeArgument(v);
            return typeof key === 'number' ? v : `${key}=${v}`;
        })
        .join(' ');
}

export class Schedule {
    private list: ScheduledEvent[] = [];

    /** Schedule::command('name --opt', [params]). */
    command(command: string, parameters: Record<string, unknown> | unknown[] = []): ScheduledEvent {
        const params = compileParameters(parameters);
        const event = new ScheduledEvent(params ? `${command} ${params}` : command);
        this.list.push(event);
        return event;
    }

    /** Schedule::call(fn). */
    call(callback: EventCallback): ScheduledEvent {
        const event = new ScheduledEvent(null, callback);
        this.list.push(event);
        return event;
    }

    events(): ScheduledEvent[] {
        return [...this.list];
    }

    /** Schedule::dueEvents($app): events whose cron matches the minute of `at`. */
    dueEvents(at: Date = new Date(nowMs())): ScheduledEvent[] {
        return this.list.filter((e) => e.isDue(at));
    }
}

// ------------------------------------------------------------------ install:ping hook

export interface InstallPingSchedule {
    /** InstallPing::enabled(). */
    enabled(): boolean | Promise<boolean>;
    /** InstallPing::dailyAt(): 'HH:MM'. */
    dailyAt(): string | Promise<string>;
}

/** App\Support\InstallPing::enabled() and ::dailyAt(), ported for the schedule. */
export const defaultInstallPing: InstallPingSchedule = {
    enabled() {
        return Edition.selfHosted() && Boolean(config('serveros.telemetry.enabled', true));
    },
    async dailyAt() {
        let seed = '';
        try {
            const { db } = await import('@/server/db');
            const row = (await db().selectFrom('install_identity').select('install_id').where('id', '=', 1).executeTakeFirst()) as
                | { install_id: string | null }
                | undefined;
            seed = String(row?.install_id ?? '');
        } catch {
            seed = '';
        }
        if (seed === '') seed = String(config('app.key', '') ?? '');
        const minute = Number.parseInt(crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8), 16) % 1440;
        return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    },
};

let installPing: InstallPingSchedule = defaultInstallPing;

/** Hook for the support port of App\Support\InstallPing to take over. */
export function setInstallPingSchedule(provider: InstallPingSchedule): void {
    installPing = provider;
}

// ------------------------------------------------------------------ routes/console.php

/** routes/console.php, line for line. */
export async function defineSchedule(schedule: Schedule): Promise<void> {
    schedule.call(() => Heartbeat.Scheduler.record()).everyMinute().name('scheduler-heartbeat');
    if (Edition.selfHosted() && Heartbeat.queueNeedsWorker()) {
        schedule.call(async () => {
            const { RecordQueueHeartbeat } = await import('@/server/jobs/RecordQueueHeartbeat');
            await Cache.add(Heartbeat.Worker.key + ':started', time());
            await RecordQueueHeartbeat.dispatch();
        }).everyMinute().name('queue-heartbeat');
    }

    schedule.command('backups:run-due').hourly().withoutOverlapping();
    schedule.command('projects:tick').everyMinute().withoutOverlapping(5);
    schedule.command('moves:tick').everyMinute().withoutOverlapping(5);
    schedule.command('logs:prune').hourly().withoutOverlapping();
    schedule.command('logs:roll-up-counts').everyFiveMinutes().withoutOverlapping(30);
    schedule.command('traffic:roll-up').everyTenMinutes().withoutOverlapping(10);
    schedule.command('logs:flush-buffers').everyMinute().withoutOverlapping(5);
    schedule.command('view-as:close-stale').everyFiveMinutes().withoutOverlapping();
    schedule.command('imports:tidy').everyFiveMinutes().withoutOverlapping();
    schedule.command('monitors:run').everyThirtySeconds().withoutOverlapping(5).runInBackground();
    schedule.command('monitors:run --prune').dailyAt('03:17').withoutOverlapping();
    schedule.command('model:prune', { '--model': ['App\\Models\\ChatPost'] }).dailyAt('03:29').withoutOverlapping();
    schedule.command('machines:watch').everyMinute().withoutOverlapping(5);
    schedule.command('integrations:incidents').everyMinute().withoutOverlapping(5);
    schedule.command('integrations:metrics').everyMinute().withoutOverlapping(5).onOneServer();
    schedule.command('integrations:railway').everyFiveMinutes().withoutOverlapping(10).onOneServer();
    schedule.command('maintenance:tick').everyMinute().withoutOverlapping(5);
    schedule.command('updates:check-due').hourlyAt(23).withoutOverlapping(30);
    schedule.command('updates:tick').everyMinute().withoutOverlapping(5);
    // The CVE watcher: free feeds (OSV, CISA KEV, NVD, EPSS) against every connected machine's waiting updates, emails and the Discord feed.
    schedule.command('secrets:check').everyFifteenMinutes().withoutOverlapping(30).runInBackground();
    schedule.command('images:check').everyFifteenMinutes().withoutOverlapping(30).runInBackground();
    schedule.command('security:cves').everyFifteenMinutes().withoutOverlapping(30).runInBackground();
    schedule.command('domains:check').everyMinute().withoutOverlapping(5);
    schedule.command('email-domains:recheck').dailyAt('04:19').withoutOverlapping();
    schedule.command('workflows:tick').everyThirtySeconds().withoutOverlapping(5);
    schedule.command('agents:dispatch').everyMinute().withoutOverlapping(5).onOneServer();
    schedule.command('workflows:tick --prune').dailyAt('03:23').withoutOverlapping();
    schedule.command('summaries:send').weeklyOn(1, '07:41').withoutOverlapping();
    schedule.command('plans:expire-manual').hourly().withoutOverlapping();
    schedule.command('plans:end-grace').hourly().withoutOverlapping();
    schedule.command('deploy-sources:prune').hourly().withoutOverlapping();
    schedule.command('deploys:release-waiting').everyMinute().withoutOverlapping(5);
    schedule.command('apps:run-schedules').everyMinute().withoutOverlapping(5).onOneServer();
    schedule.command('apps:autoscale').everyMinute().withoutOverlapping(5).onOneServer();
    schedule.command('apps:cloud-cleanup').everyMinute().withoutOverlapping(10).onOneServer();
    schedule.command('ssh-access:end').everyMinute().withoutOverlapping(5);

    if (Edition.selfHosted()) {
        schedule.command('daemon:sync-releases').hourlyAt(daemonReleaseMinute()).withoutOverlapping();
        schedule.command('panel:check-updates').hourlyAt(41).withoutOverlapping();
        schedule.command('panel:check-health').hourlyAt(47).withoutOverlapping();
    }

    if (await installPing.enabled()) {
        schedule.command('install:ping').dailyAt(await installPing.dailyAt()).withoutOverlapping(30);
    }
}

/**
 * For parity (port/manifest/schedule.json entries): a command entry is ported when its
 * command is; the callback entries (the heartbeat) are defined above with real bodies.
 */
export async function isEntryPorted(entry: { command: string | null; description: string | null }): Promise<boolean> {
    if (entry.command === null) return entry.description === 'scheduler-heartbeat' || entry.description === 'queue-heartbeat';
    const name = entry.command.replace(/^artisan\s+/, '').split(/\s+/)[0];
    return isCommandPorted(name);
}

/**
 * A fresh Schedule with every entry for the current edition (app(Schedule::class)), then the
 * packages' (Extensions::addSchedule, Laravel's callAfterResolving(Schedule::class, ...)).
 */
export async function buildSchedule(): Promise<Schedule> {
    const schedule = new Schedule();
    await defineSchedule(schedule);
    await currentExtensions()?.defineSchedule(schedule);
    return schedule;
}

// ------------------------------------------------------------------ running

export type RunOutcome =
    | { event: ScheduledEvent; status: 'ran'; exitCode: number }
    | { event: ScheduledEvent; status: 'skipped-overlapping' | 'skipped-other-server' | 'not-ported' }
    | { event: ScheduledEvent; status: 'failed'; error: unknown };

/** CacheEventMutex. */
export const EventMutex = {
    async create(event: ScheduledEvent): Promise<boolean> {
        return Cache.lock(event.mutexName(), event.expiresAt * 60).get();
    },
    async forget(event: ScheduledEvent): Promise<void> {
        await Cache.lock(event.mutexName(), event.expiresAt * 60).forceRelease();
    },
    async exists(event: ScheduledEvent): Promise<boolean> {
        return Cache.lock(event.mutexName(), event.expiresAt * 60).isLocked();
    },
};

/** CacheSchedulingMutex: one server per minute. */
export const SchedulingMutex = {
    async create(event: ScheduledEvent, at: Date): Promise<boolean> {
        const hi = `${String(at.getUTCHours()).padStart(2, '0')}${String(at.getUTCMinutes()).padStart(2, '0')}`;
        return Cache.lock(event.mutexName() + hi, 3600).get();
    },
};

const reportedNotPorted = new Set<string>();

/** Forget which unported commands were already reported (tests: resetBackgroundFakes). */
export function resetScheduleWarnings(): void {
    reportedNotPorted.clear();
}

/** Run one event now (Event::run): locks, then the command or closure. Never throws. */
export async function runEvent(event: ScheduledEvent, at: Date = new Date(nowMs())): Promise<RunOutcome> {
    try {
        if (event.onOneServerFlag && !(await SchedulingMutex.create(event, at))) return { event, status: 'skipped-other-server' };
        if (event.withoutOverlappingFlag && !(await EventMutex.create(event))) return { event, status: 'skipped-overlapping' };
    } catch (e) {
        // The cache is down: skip the event this time rather than fail the whole tick.
        report(e);
        return { event, status: 'failed', error: e };
    }
    try {
        if (event.callback) {
            await event.callback();
            return { event, status: 'ran', exitCode: 0 };
        }
        const result = await runCommand(event.artisanCommand!);
        if (result.exitCode !== 0) Log.warning(`Scheduled command [${event.artisanCommand}] exited with ${result.exitCode}.`, { output: result.output.slice(-2000) });
        return { event, status: 'ran', exitCode: result.exitCode };
    } catch (e) {
        if (e instanceof CommandNotPortedException) {
            if (!reportedNotPorted.has(e.command)) {
                reportedNotPorted.add(e.command);
                Log.warning(`Scheduler: skipping [${event.artisanCommand}], the command is not ported yet.`);
            }
            return { event, status: 'not-ported' };
        }
        report(e);
        return { event, status: 'failed', error: e };
    } finally {
        if (event.withoutOverlappingFlag) {
            try {
                await EventMutex.forget(event);
            } catch (e) {
                report(e);
            }
        }
    }
}

/**
 * The worker's scheduler: call tick() every second. Each due event runs once per minute
 * (once per repeatSeconds slot for sub-minute events). Foreground events of one tick run
 * one after another; background ones start without waiting. tick() resolves once its
 * foreground events finish; the worker doesn't wait for it, so a slow minute never
 * delays the next.
 */
export class ScheduleRunner {
    private lastRun = new Map<ScheduledEvent, string>();
    /** The events due in the current minute: cron ignores seconds, so they're worked out once a minute, not every tick. */
    private minute: { start: number; due: ScheduledEvent[] } | null = null;

    constructor(private readonly schedule: Schedule) {}

    /** The events that should start at `at` and haven't yet (marks them started). */
    claimDue(at: Date): ScheduledEvent[] {
        const minuteStart = Math.floor(at.getTime() / 60_000) * 60_000;
        const second = Math.floor((at.getTime() - minuteStart) / 1000);
        const due: ScheduledEvent[] = [];
        if (this.minute?.start !== minuteStart) this.minute = { start: minuteStart, due: this.schedule.dueEvents(at) };
        for (const event of this.minute.due) {
            const slot = event.repeatSeconds ? Math.floor(second / event.repeatSeconds) : 0;
            const key = `${minuteStart}:${slot}`;
            if (this.lastRun.get(event) === key) continue;
            this.lastRun.set(event, key);
            due.push(event);
        }
        return due;
    }

    async tick(at: Date = new Date(nowMs())): Promise<RunOutcome[]> {
        const due = this.claimDue(at);
        const outcomes: RunOutcome[] = [];
        const background: Promise<RunOutcome>[] = [];
        for (const event of due) {
            if (event.runInBackgroundFlag) background.push(runEvent(event, at));
            else outcomes.push(await runEvent(event, at));
        }
        outcomes.push(...(await Promise.all(background)));
        return outcomes;
    }
}

// Spread self-hosted installs across the hour without moving their check after a restart.
export function daemonReleaseMinute() {
    return crypto.createHash('sha256').update('daemon-releases:' + (config('app.key') ?? '')).digest().readUInt32BE() % 60;
}
