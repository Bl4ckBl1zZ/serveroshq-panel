/**
 * App\Support\Deploys\AppSchedules (app/Support/Deploys/AppSchedules.php): commands an app runs
 * on a schedule, in its live container, like cron: `php artisan schedule:run` every minute, a
 * nightly cleanup. They're kept with the app's other switches (machines.app_settings[<app>]
 * ['schedules']) and run from the panel's scheduler as service_exec jobs, as the person who
 * saved them. A run that's still going isn't started again.
 */
import { CronExpressionParser } from 'cron-parser';
import { Gate } from '@/server/auth/gate';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from './AppDeploys';
import { AppReleases } from './AppReleases';
import { filled, isRecord, isRuntimeException, truthy } from './php';

type Bag = Record<string, unknown>;

export interface AppSchedule {
    id: string;
    name: string | null;
    command: string;
    cron: string;
    enabled: boolean;
    timeout: number;
    user_id: number | null;
}

/** Laravel's own @-names, as cron has them. */
function expression(cron: string): string {
    switch (cron.trim().toLowerCase()) {
        case '@yearly':
        case '@annually':
            return '0 0 1 1 *';
        case '@monthly':
            return '0 0 1 * *';
        case '@weekly':
            return '0 0 * * 0';
        case '@daily':
        case '@midnight':
            return '0 0 * * *';
        case '@hourly':
            return '0 * * * *';
        default:
            return cron.trim();
    }
}

/** CronExpression::isValidExpression(): five fields cron understands. */
function validExpression(cron: string): boolean {
    if (cron.trim().split(/\s+/).length !== 5) return false;
    try {
        CronExpressionParser.parse(cron, { tz: 'UTC' });
        return true;
    } catch {
        return false;
    }
}

function isDue(cron: string, at: Carbon): boolean {
    const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);

    return CronExpressionParser.parse(expression(cron), { tz: 'UTC' }).includesDate(minute);
}

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

export class AppSchedules {
    static readonly KEY = 'App\\Support\\Deploys\\AppSchedules';
    static readonly MAX = 20;
    static readonly DEFAULT_TIMEOUT = 300;
    static readonly TRIGGER = 'schedule:';

    constructor(private readonly queue: DaemonJobQueue) {}

    static make(): AppSchedules {
        return app.make<AppSchedules>(AppSchedules.KEY, () => new AppSchedules(DaemonJobQueue.make()));
    }

    static rules(): Record<string, unknown[]> {
        return {
            schedules: ['present', 'array', `max:${AppSchedules.MAX}`],
            'schedules.*': ['array'],
            'schedules.*.id': ['nullable', 'string', 'regex:/^[a-z0-9]{6}$/'],
            'schedules.*.name': ['nullable', 'string', 'max:80'],
            'schedules.*.command': ['required', 'string', 'max:2000'],
            'schedules.*.cron': [
                'required',
                'string',
                'max:120',
                (_attribute: string, value: unknown, fail: (message: string) => void): void => {
                    if (typeof value !== 'string' || !validExpression(expression(value))) {
                        fail('Use five cron fields, like */5 * * * * (every five minutes), or @hourly, @daily, @weekly.');
                    }
                },
            ],
            'schedules.*.enabled': ['sometimes', 'boolean'],
            'schedules.*.timeout': ['sometimes', 'nullable', 'integer', 'between:10,3600'],
        };
    }

    static of(machine: Machine, appName: string): AppSchedule[] {
        const schedules = ((machine.app_settings?.[appName] ?? {}) as Bag).schedules ?? [];
        const list = Array.isArray(schedules) ? schedules : isRecord(schedules) ? Object.values(schedules) : [];
        const out: AppSchedule[] = [];
        for (const s of list) {
            if (!isRecord(s) || typeof s.id !== 'string' || typeof s.command !== 'string' || typeof s.cron !== 'string') continue;
            out.push({
                id: s.id,
                name: typeof s.name === 'string' ? s.name : null,
                command: s.command,
                cron: s.cron,
                enabled: truthy(s.enabled ?? true),
                timeout: isInt(s.timeout) ? s.timeout : AppSchedules.DEFAULT_TIMEOUT,
                user_id: isInt(s.user_id) ? s.user_id : null,
            });
        }

        return out;
    }

    /** Replaces the app's schedules with the list given (an id keeps a schedule's runs together), as the person saving them. */
    static async save(machine: Machine, appName: string, given: Bag[], user: User): Promise<{ added: number; changed: number; removed: number }> {
        const before = new Map(AppSchedules.of(machine, appName).map((s) => [s.id, s]));
        const next: AppSchedule[] = [];
        for (const schedule of given) {
            const id = typeof schedule.id === 'string' && before.has(schedule.id) ? schedule.id : Str.random(6).toLowerCase();
            next.push({
                id,
                name: filled(schedule.name ?? null) ? String(schedule.name).trim() : null,
                command: String(schedule.command).trim(),
                cron: String(schedule.cron).trim(),
                enabled: truthy(schedule.enabled ?? true),
                timeout: schedule.timeout !== undefined && schedule.timeout !== null ? Math.trunc(Number(schedule.timeout)) : AppSchedules.DEFAULT_TIMEOUT,
                user_id: user.id,
            });
        }

        const kept = new Map(next.map((s) => [s.id, s]));
        const sameSchedule = (a: AppSchedule, b: AppSchedule): boolean =>
            a.name === b.name && a.command === b.command && a.cron === b.cron && a.enabled === b.enabled && a.timeout === b.timeout;
        const counts = {
            added: [...kept.keys()].filter((id) => !before.has(id)).length,
            changed: [...kept.entries()].filter(([id, s]) => before.has(id) && !sameSchedule(before.get(id)!, s)).length,
            removed: [...before.keys()].filter((id) => !kept.has(id)).length,
        };

        const settings = structuredClone((machine.app_settings ?? {}) as Record<string, Bag>);
        settings[appName] = { ...(isRecord(settings[appName]) ? settings[appName] : {}), schedules: next };
        if (next.length === 0) delete settings[appName].schedules;
        await machine.forceFill({ app_settings: settings }).save();

        return counts;
    }

    /** Whether the app can run scheduled commands: it runs as one container. */
    static unavailable(spec: Bag | null): string | null {
        if (spec === null) return 'Deploy the app first.';
        if (filled(spec.compose_file ?? null)) {
            return 'Scheduled commands run in apps that run as one container. In a Compose app, add a service to its Compose file that runs them.';
        }

        return null;
    }

    /** For the app's page. */
    static async props(machine: Machine, appName: string): Promise<Bag[]> {
        const schedules = AppSchedules.of(machine, appName);
        if (schedules.length === 0) return [];
        const runs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'service_exec')
            .whereIn(
                'trigger',
                schedules.map((s) => AppSchedules.TRIGGER + s.id),
            )
            .latest()
            .limit(100)
            .get();
        const ids = schedules.map((s) => s.user_id).filter((id): id is number => id !== null && id !== 0);
        const names = ids.length === 0 ? {} : await User.query().whereIn('id', ids).pluck<string>('name', 'id');

        return schedules.map((s) => {
            const last = runs.find((run) => run.trigger === AppSchedules.TRIGGER + s.id) ?? null;
            const result = isRecord(last?.result) ? (last!.result as Bag) : {};

            return {
                id: s.id,
                name: s.name,
                command: s.command,
                cron: s.cron,
                enabled: s.enabled,
                timeout: s.timeout,
                by: s.user_id === null ? null : ((names as Record<string, string>)[s.user_id] ?? null),
                nextRunAt: s.enabled ? (AppSchedules.next(s.cron)?.toIso8601String() ?? null) : null,
                lastRun:
                    last === null
                        ? null
                        : {
                              jobId: last.id,
                              state: last.isStale() ? 'stale' : last.state,
                              exitCode: isInt(result.exit_code) ? result.exit_code : null,
                              at: last.created_at?.toIso8601String() ?? null,
                              finishedAt: last.finished_at?.toIso8601String() ?? null,
                          },
            };
        });
    }

    static next(cron: string): Carbon | null {
        try {
            const next = CronExpressionParser.parse(expression(cron), { tz: 'UTC', currentDate: new Date(now().getTime()) }).next();

            return Carbon.instance(next.toDate());
        } catch {
            return null;
        }
    }

    /** Starts every schedule that's due this minute. Called every minute by the scheduler; a schedule already started this minute isn't again. */
    async runDue(): Promise<{ started: number; skipped: number }> {
        let started = 0;
        let skipped = 0;
        const at = now();

        await Machine.query()
            .whereNotNull('app_settings')
            .with('workspace')
            .each(async (machine: Machine) => {
                for (const appName of Object.keys(machine.app_settings ?? {})) {
                    for (const schedule of AppSchedules.of(machine, appName)) {
                        let due = false;
                        try {
                            due = isDue(schedule.cron, at);
                        } catch {
                            due = false;
                        }
                        if (!schedule.enabled || !due) continue;
                        // One schedule's trouble never stops the others.
                        let ran = false;
                        try {
                            ran = await this.run(machine, appName, schedule);
                        } catch (e) {
                            report(e);
                        }
                        if (ran) started++;
                        else skipped++;
                    }
                }
            });

        return { started, skipped };
    }

    private async run(machine: Machine, appName: string, schedule: AppSchedule): Promise<boolean> {
        const trigger = AppSchedules.TRIGGER + schedule.id;
        const recent = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'service_exec')
            .where('trigger', trigger)
            .where('created_at', '>=', now().subSeconds(schedule.timeout + 120))
            .latest()
            .get();
        if (recent.some((job) => job.created_at !== null && job.created_at.gte(now().startOfMinute()))) return false;
        if (recent.some((job) => job.isActive() && !job.isStale())) return this.skip(machine, appName, schedule, 'the run before it is still going');

        const user = schedule.user_id === null ? null : await User.query().find(schedule.user_id);
        const workspace = await machine.related<Workspace>('workspace');
        if (user === null || !(await workspace.members().whereKey(user.id).exists()) || !(await Gate.forUser(user).allows('manageMachines', workspace))) {
            return this.skip(machine, appName, schedule, 'whoever saved it can no longer manage machines. Save it again as someone who can');
        }
        if (!user.hasEnabledTwoFactorAuthentication()) {
            return this.skip(machine, appName, schedule, `${user.name} needs two-factor authentication on for it to run commands as them`);
        }
        if (AppSchedules.unavailable(await AppDeploys.spec(machine, appName)) !== null) return this.skip(machine, appName, schedule, 'the app runs as a Compose stack');
        const container = await AppReleases.find(machine, appName);
        if (container === null || !String(container.key ?? '').startsWith('docker:') || (container.status ?? null) !== 'running') {
            return this.skip(machine, appName, schedule, 'the app isn’t running');
        }
        if ((await this.queue.unavailable(machine, 'service_exec')) !== null) return false;

        try {
            await this.queue.queue(
                machine,
                user,
                'service_exec',
                { type: 'service_exec', service: String(container.key), command: schedule.command, timeout_secs: schedule.timeout },
                String(container.key),
                schedule.timeout + 60,
                { trigger, audit: false },
            );
        } catch (e) {
            if (!isRuntimeException(e)) throw e;
            return this.skip(machine, appName, schedule, e.message);
        }

        return true;
    }

    private async skip(machine: Machine, appName: string, schedule: AppSchedule, reason: string): Promise<boolean> {
        // Said at most once an hour, so a schedule every minute doesn't fill the activity log.
        if (await Cache.add(`app-schedule-skipped:${machine.id}:${appName}:${schedule.id}`, true, 3600)) {
            await Activity.system(machine.workspace_id, 'app.schedule_skipped', appName, machine, {
                schedule: schedule.name ?? [...schedule.command].slice(0, 80).join(''),
                reason: reason.replace(/\.+$/, ''),
            });
        }

        return false;
    }
}
