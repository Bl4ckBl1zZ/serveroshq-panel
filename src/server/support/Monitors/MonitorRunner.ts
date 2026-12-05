/**
 * App\Support\Monitors\MonitorRunner: runs the monitors that are due, keeps each check,
 * moves a monitor down after CONFIRM_AFTER failures in a row and up on the first success,
 * and tells people (MonitorAlerts, status page subscribers) when that changes.
 *
 *   await MonitorRunner.make().runDue();
 *   await MonitorRunner.make().apply(monitor, ProbeResult.fail('Connection refused'));
 */
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { MonitorCheck } from '@/server/models/MonitorCheck';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { Workspace } from '@/server/models/Workspace';
import { StatusSubscriptions } from '@/server/support/StatusPages/StatusSubscriptions';
import { MonitorAlerts } from './MonitorAlerts';
import { MonitorProbe } from './MonitorProbe';
import type { ProbeResult } from './ProbeResult';

export class MonitorRunner {
    static readonly KEY = 'App\\Support\\Monitors\\MonitorRunner';

    static readonly BATCH = 50;

    static readonly CERTIFICATE_EVERY_HOURS = 6;

    static readonly INACTIVE_RETRY_MINUTES = 5;

    constructor(
        private readonly probe: MonitorProbe = MonitorProbe.make(),
        private readonly alerts: MonitorAlerts = MonitorAlerts.make(),
    ) {}

    /** app(MonitorRunner::class): a test can bind its own with app.instance(MonitorRunner.KEY, ...). */
    static make(): MonitorRunner {
        return app.make<MonitorRunner>(MonitorRunner.KEY, () => new MonitorRunner());
    }

    async runDue(): Promise<number> {
        const candidates = await Monitor.query()
            .with('workspace')
            .where('paused', false)
            .where((q) => q.whereNull('next_check_at').orWhere('next_check_at', '<=', now()))
            .orderBy('next_check_at')
            .limit(1000)
            .get();
        const due: Monitor[] = [];
        const skipped: number[] = [];
        for (const monitor of candidates) {
            if ((await monitor.related<Workspace>('workspace')).isActive()) due.push(monitor);
            else skipped.push(monitor.id);
        }
        // Move skipped monitors back in the queue so they can't crowd out the active ones.
        if (skipped.length > 0) {
            await Monitor.query().whereIn('id', skipped).update({ next_check_at: now().addMinutes(MonitorRunner.INACTIVE_RETRY_MINUTES) });
        }

        for (let i = 0; i < due.length; i += MonitorRunner.BATCH) {
            await this.run(due.slice(i, i + MonitorRunner.BATCH));
        }

        return due.length;
    }

    async run(monitors: Monitor[]): Promise<void> {
        const results = await this.probe.check(monitors);

        for (const monitor of monitors) {
            const result = results[monitor.id];
            if (result !== undefined) await this.apply(monitor, result);
        }
    }

    async apply(monitor: Monitor, result: ProbeResult): Promise<void> {
        const at = now();

        await MonitorCheck.query().create({
            monitor_id: monitor.id,
            checked_at: at,
            ok: result.ok,
            response_ms: result.responseMs,
            status_code: result.statusCode,
            error: result.error,
        });

        monitor.recordDay(result.ok, result.responseMs, at);
        monitor.last_checked_at = at;
        monitor.last_response_ms = result.responseMs;
        monitor.last_error = result.error;
        const machine = async () => (monitor.machine_id ? await monitor.related<Machine | null>('machine') : null);

        if (result.ok) {
            const wasDown = monitor.status === 'down';
            if (monitor.status !== 'up') {
                monitor.status = 'up';
                monitor.status_changed_at = at;
            }
            monitor.failures = 0;
            monitor.next_check_at = at.copy().addSeconds(monitor.interval_seconds);
            await monitor.save();

            if (wasDown) {
                const incident = await monitor.openIncident().first();
                await incident?.update({ resolved_at: at });
                await Activity.system(monitor.workspace_id, 'monitor.up', monitor.name, await machine(), {
                    monitor_id: monitor.id,
                    seconds: incident ? Math.trunc(incident.started_at.diffInSeconds(at)) : null,
                });
                await this.alerts.recovered(monitor, incident);
                await this.tellSubscribers(monitor, incident, false);
            }
        } else {
            monitor.failures++;
            const confirmed = monitor.failures >= Monitor.CONFIRM_AFTER;
            const goesDown = confirmed && monitor.status !== 'down';

            if (goesDown) {
                monitor.status = 'down';
                monitor.status_changed_at = at;
            }
            monitor.next_check_at = at.copy().addSeconds(confirmed ? monitor.interval_seconds : Math.min(30, monitor.interval_seconds));
            await monitor.save();

            if (goesDown) {
                const incident = await monitor.incidents().create({
                    started_at: at,
                    cause: result.error ?? 'Check failed.',
                });
                await Activity.system(monitor.workspace_id, 'monitor.down', monitor.name, await machine(), {
                    monitor_id: monitor.id,
                    cause: incident.cause,
                });
                await this.alerts.down(monitor, incident);
                await this.tellSubscribers(monitor, incident, true);
            }
        }

        await this.certificate(monitor);
    }

    private async tellSubscribers(monitor: Monitor, incident: MonitorIncident | null, down: boolean): Promise<void> {
        const machine = monitor.machine_id === null ? null : await monitor.related<Machine | null>('machine');
        if (machine?.inMaintenance()) return;
        await StatusSubscriptions.outage(monitor, incident, down);
    }

    private async certificate(monitor: Monitor): Promise<void> {
        if (!config('monitors.check_certificates') || !monitor.isHttps()) return;
        if (monitor.ssl_checked_at !== null && monitor.ssl_checked_at.gt(now().subHours(MonitorRunner.CERTIFICATE_EVERY_HOURS))) return;

        const expires = await this.probe.certificateExpiry(monitor);
        monitor.ssl_checked_at = now();
        if (expires !== null) monitor.ssl_expires_at = expires;

        const soon = monitor.ssl_expires_at !== null && monitor.ssl_expires_at.lt(now().addDays(Monitor.SSL_WARN_DAYS));
        if (!soon) {
            monitor.ssl_alerted_at = null;
        } else if (monitor.ssl_alerted_at === null && !(await monitor.muted())) {
            monitor.ssl_alerted_at = now();
            await monitor.save();
            await this.alerts.certificateExpiring(monitor);
            return;
        }

        await monitor.save();
    }
}
