/**
 * App\Support\Maintenance\ScheduledMaintenance (app/Support/Maintenance/ScheduledMaintenance.php):
 * maintenance planned for later. It shows on the status page as soon as it is planned,
 * starts on time (maintenance:tick), can reboot the machine or install its updates, and
 * ends early once the machine is back.
 *
 *   await ScheduledMaintenance.make().schedule(machine, user, startsAt, 30, 'Kernel update', true, 'reboot');
 */
import { transaction } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { rawDb } from '@/server/orm/db';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';

type Bag = Record<string, unknown>;

const UPDATES_TIMEOUT = 1800;
const REBOOT_PATIENCE_MINUTES = 15;
const FAILED_JOB_STATES = ['failed', 'timed_out', 'refused', 'cancelled'];

/** PHP's (bool) cast of a decoded JSON value. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value) && value !== '0';
}

export class ScheduledMaintenance {
    static readonly phpClass = 'App\\Support\\Maintenance\\ScheduledMaintenance';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    /** app(ScheduledMaintenance::class): a test can bind its own. */
    static make(): ScheduledMaintenance {
        return app.make<ScheduledMaintenance>(ScheduledMaintenance.phpClass, () => new ScheduledMaintenance());
    }

    async schedule(machine: Machine, by: User, startsAt: Carbon, minutes: number, reason: string | null, isPublic: boolean, action: string): Promise<MaintenanceWindow> {
        const endsAt = startsAt.addMinutes(minutes);
        const overlap = await MaintenanceWindow.query()
            .where('machine_id', machine.id)
            .whereIn('state', ['scheduled', 'active'])
            .where('starts_at', '<', endsAt)
            .where('ends_at', '>', startsAt)
            .first();
        if (overlap !== null) {
            throw ValidationException.withMessages({
                starts_at: `That overlaps maintenance already planned on ${machine.name} (${overlap.starts_at.format('j M H:i')} UTC). Cancel that one first, or pick another time.`,
            });
        }

        const window = await MaintenanceWindow.query().create({
            workspace_id: machine.workspace_id,
            machine_id: machine.id,
            created_by: by.id,
            starts_at: startsAt,
            ends_at: endsAt,
            reason: reason !== null && reason.trim() !== '' ? reason.trim() : null,
            public: isPublic,
            action,
        });
        await Activity.record(machine.workspace_id, 'machine.maintenance_scheduled', machine.name, machine, by, {
            starts_at: window.starts_at.toIso8601String(),
            minutes,
            reason: window.reason,
            action,
        });

        return window;
    }

    async cancel(window: MaintenanceWindow, by: User): Promise<void> {
        if (!['scheduled', 'active'].includes(window.state)) {
            AuditContext.nothingChanged();

            return;
        }
        const active = window.state === 'active';
        await window.forceFill({ state: 'cancelled', finished_at: now(), phase: null }).save();
        if (active) {
            await this.endMachineMaintenance(window);
        }
        const machine = (await window.related<Machine>('machine'))!;
        await Activity.record(window.workspace_id, 'machine.maintenance_cancelled', machine.name, machine, by, {
            starts_at: window.starts_at.toIso8601String(),
            active,
        });
    }

    async tick(): Promise<number> {
        let changed = 0;

        const starting = await MaintenanceWindow.query().where('state', 'scheduled').where('starts_at', '<=', now()).get();
        for (const window of starting) {
            await this.start(window);
            changed++;
        }

        const active = await MaintenanceWindow.query().where('state', 'active').get();
        for (const window of active) {
            changed += (await this.progress(window)) ? 1 : 0;
        }

        return changed;
    }

    async start(window: MaintenanceWindow): Promise<void> {
        const machine = (await window.related<Machine>('machine'))!;
        if (machine.workspace_id !== window.workspace_id) {
            await window.forceFill({ state: 'cancelled', finished_at: now(), outcome: 'The machine moved to another workspace.' }).save();

            return;
        }
        if (window.ends_at.isPast()) {
            await window.forceFill({ state: 'done', started_at: now(), finished_at: now(), outcome: 'Missed: its time had passed before it could start.' }).save();

            return;
        }

        await transaction(async () => {
            const until = machine.inMaintenance() && machine.maintenance_until!.gt(window.ends_at) ? machine.maintenance_until : window.ends_at;
            await machine
                .forceFill({
                    maintenance_until: until,
                    maintenance_reason: window.reason ?? machine.maintenance_reason,
                    maintenance_public: window.public,
                })
                .save();
            await window.forceFill({ state: 'active', started_at: now() }).save();
            await Activity.record(machine.workspace_id, 'machine.maintenance', machine.name, machine, await window.related<User | null>('creator'), {
                minutes: Math.ceil(now().diffInMinutes(window.ends_at)),
                reason: window.reason,
                scheduled: true,
            });
        });

        if (window.action === 'reboot') {
            await this.runJob(window, 'reboot', { type: 'reboot' }, 60, 'rebooting');
        } else if (window.action === 'updates') {
            await this.runJob(window, 'package_updates', { type: 'package_updates', apply: true, security_only: false }, UPDATES_TIMEOUT, 'updating');
        }
    }

    async progress(window: MaintenanceWindow): Promise<boolean> {
        if (window.ends_at.isPast()) {
            await this.finish(window, window.outcome ?? (window.phase === 'rebooting' ? 'Its time ran out before the machine was back.' : null), false);

            return true;
        }

        const job = window.job_id ? await DaemonJob.query().find(window.job_id) : null;

        if (window.phase === 'updating' && job !== null) {
            if (job.state === 'succeeded') {
                const result = (job.result ?? {}) as Bag;
                if (phpBool(result.reboot_required ?? false)) {
                    await this.runJob(window, 'reboot', { type: 'reboot' }, 60, 'rebooting');
                } else {
                    await this.finish(window, 'Updates installed. No restart was needed.', true);
                }

                return true;
            }
            if (FAILED_JOB_STATES.includes(job.state) || job.isStale()) {
                await window.forceFill({ phase: null, outcome: 'The updates didn’t finish: ' + (ScheduledMaintenance.jobError(job) || 'the job stopped answering') + '.' }).save();

                return true;
            }
        }

        if (window.phase === 'rebooting' && job !== null) {
            const machine = (await window.related<Machine>('machine'))!;
            if (FAILED_JOB_STATES.includes(job.state)) {
                await window.forceFill({ phase: null, outcome: 'The restart didn’t start: ' + (ScheduledMaintenance.jobError(job) || 'the daemon refused it') + '.' }).save();

                return true;
            }
            if (machine.isOnline() && machine.connected_at != null && job.created_at != null && machine.connected_at.gt(job.created_at)) {
                const seconds = Math.max(1, Math.trunc(job.created_at.diffInSeconds(machine.connected_at)));
                await this.finish(window, (window.action === 'updates' ? 'Updates installed, and back after a restart of ' : 'Back after a restart of ') + ScheduledMaintenance.duration(seconds) + '.', true);

                return true;
            }
            if (job.created_at != null && job.created_at.lt(now().subMinutes(REBOOT_PATIENCE_MINUTES)) && window.outcome === null) {
                await window.forceFill({ outcome: `Not back yet, ${REBOOT_PATIENCE_MINUTES} minutes after the restart. Check it in your provider’s console.` }).save();

                return true;
            }
        }

        return false;
    }

    async quietTime(machine: Machine): Promise<{ startsAt: string; cpu: number; days: number } | null> {
        const from = now().subDays(14).getTimestamp();
        const rows = (await rawDb()
            .selectFrom('machine_samples')
            .select(['ts', 'cpu'])
            .where('machine_id', '=', machine.id)
            .where('ts', '>=', from)
            .where('cpu', 'is not', null)
            .execute()) as { ts: number | string; cpu: number | string }[];
        if (rows.length === 0) {
            return null;
        }
        const stamps = rows.map((r) => Number(r.ts));
        const days = Math.ceil((Math.max(...stamps) - Math.min(...stamps)) / 86400);
        if (days < 3) {
            return null;
        }

        const buckets = new Map<string, number[]>();
        for (const row of rows) {
            const at = now().setTimestamp(Number(row.ts));
            const key = `${at.dayOfWeekIso}-${at.hour}`;
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key)!.push(Number(row.cpu));
        }
        // asort: by average, ties keep their first-seen order.
        const averages = [...buckets.entries()].map(([key, cpus]) => [key, cpus.reduce((a, b) => a + b, 0) / cpus.length] as const);
        averages.sort((a, b) => a[1] - b[1]);

        const soonest = now().addHour().startOfHour();
        for (const [key, average] of averages) {
            const [dow, hour] = key.split('-').map((n) => Number.parseInt(n, 10));
            let candidate = soonest.setTimeOfDay(hour, 0);
            while (candidate.dayOfWeekIso !== dow || candidate.lt(soonest)) {
                candidate = candidate.addDay().setTimeOfDay(hour, 0);
            }

            return { startsAt: candidate.toIso8601String(), cpu: Math.round(average * 10) / 10, days };
        }

        return null;
    }

    private async runJob(window: MaintenanceWindow, kind: string, job: Bag, timeout: number, phase: string): Promise<void> {
        const machine = (await window.related<Machine>('machine'))!;
        const user = await window.related<User | null>('creator');
        const workspace = (await window.related<Workspace>('workspace'))!;
        let reason: string | null;
        if (machine.workspace_id !== window.workspace_id) {
            reason = `${machine.name} moved to another workspace, so nothing was run.`;
        } else if (user === null || !(await workspace.allows(user, WorkspacePermission.ManageMachines))) {
            reason = 'Whoever planned it has left the workspace or can’t manage machines any more, so nothing was run.';
        } else if (!machine.isOnline()) {
            reason = `${machine.name} wasn’t reporting when it started, so nothing was run.`;
        } else {
            reason = await this.queue.unavailable(machine);
        }
        if (reason !== null) {
            await window.forceFill({ phase: null, outcome: reason }).save();

            return;
        }

        let record: DaemonJob;
        try {
            record = await this.queue.queue(machine, user!, kind, job, null, timeout);
        } catch (e) {
            report(e);
            await window.forceFill({ phase: null, outcome: 'Couldn’t start it: ' + (e instanceof Error ? e.message : String(e)) }).save();

            return;
        }
        await window.forceFill({ phase, job_id: record.id }).save();
    }

    private async finish(window: MaintenanceWindow, outcome: string | null, early: boolean): Promise<void> {
        await window.forceFill({ state: 'done', phase: early ? 'back' : window.phase, finished_at: now(), outcome }).save();
        if (early) {
            await this.endMachineMaintenance(window);
            const machine = (await window.related<Machine>('machine'))!;
            await Activity.system(window.workspace_id, 'machine.maintenance_done', machine.name, machine, { outcome });
        }
    }

    private async endMachineMaintenance(window: MaintenanceWindow): Promise<void> {
        const machine = await (await window.related<Machine>('machine'))!.fresh();
        if (machine !== null && machine.inMaintenance() && machine.maintenance_until!.lte(window.ends_at.addMinute())) {
            await machine.forceFill({ maintenance_until: null, maintenance_reason: null }).save();
        }
    }

    private static jobError(job: DaemonJob): string {
        const error = job.error;
        if (error === null || typeof error !== 'object') return '';
        return String((error as Bag).message ?? '').trim().replace(/\.+$/, '');
    }

    static duration(seconds: number): string {
        if (seconds < 90) {
            return `${seconds} seconds`;
        }
        const minutes = Math.round(seconds / 60);

        return `${minutes} minutes`;
    }
}
