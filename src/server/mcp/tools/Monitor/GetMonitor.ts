/** App\Mcp\Tools\Monitor\GetMonitor (get_monitor). */
import { sql } from 'kysely';
import { RANGES } from '@/server/http/controllers/MonitorController';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import { Monitor } from '@/server/models/Monitor';
import type { MonitorCheck } from '@/server/models/MonitorCheck';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import { phpRound } from '@/server/support/Integrations/cloud';
import { TelegramAlerts } from '@/server/support/Monitors/TelegramAlerts';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class GetMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\GetMonitor';

    static readonly POINTS = 24;

    name(): string {
        return 'get_monitor';
    }

    title(): string {
        return 'Get a monitor';
    }

    description(): string {
        return (
            'Returns one uptime monitor as its page shows it: what it checks and every setting (interval, timeout, expected status, keyword, linked machine), its status and the last error, uptime (last 24 h and 7 days from its checks, 30 and 90 days from daily totals; percent, null before any check), daily uptime for the last `days` days (default 30, up to 90), response times over `range` (24h default, or 7d: average, fastest and slowest of passing checks, failed checks, and a 24-point series), the latest checks (default 20) and incidents (stretches it was down, with cause and length; openIncident is the current one), the HTTPS certificate’s expiry, and alertState: ' +
            'whether alerts are on for it, muted (until when, or because its machine is in maintenance), which channels the workspace sends to, and wouldAlert (an alert would go out now if it went down). Checks are kept for 7 days.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                monitor: Monitors.schema(),
                range: Schema.string('Response times over the last 24h (default) or 7d.', Object.keys(RANGES)),
                checks: Schema.integer('How many of the latest checks to include (default 20).', 0, 100),
                incidents: Schema.integer('How many of the latest incidents to include (default 20).', 0, 50),
                days: Schema.integer('Daily uptime for this many days, oldest first (default 30).', 1, Monitor.DAYS),
            },
            ['monitor'],
        );
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            monitor: ['required', Monitors.reference()],
            range: ['nullable', Rule.in(Object.keys(RANGES))],
            checks: ['nullable', 'integer', 'between:0,100'],
            incidents: ['nullable', 'integer', 'between:0,50'],
            days: ['nullable', 'integer', 'between:1,' + Monitor.DAYS],
        } as never);
        const monitor = await Monitors.find(context, data.monitor);
        const range = (data.range as string | null | undefined) ?? '24h';
        const workspace = context.workspace;
        const email = Boolean(workspace.alert_email ?? true);
        const webhook = filled(workspace.alert_webhook_url);
        const telegram = TelegramAlerts.configured(workspace);
        const alerts = await Monitors.alerts(monitor);
        const open = (await monitor.openIncident().first()) as MonitorIncident | null;

        const incidents = (await monitor
            .incidents()
            .latest('started_at')
            .limit(Math.trunc(Number(data.incidents ?? 20)))
            .get()) as MonitorIncident[];
        const checks = (await monitor
            .checks()
            .latest('checked_at')
            .limit(Math.trunc(Number(data.checks ?? 20)))
            .get()) as MonitorCheck[];

        return {
            monitor: await Monitors.detail(monitor, context),
            uptime: {
                last24Hours: await this.uptimeSince(monitor, now().subDay()),
                last7Days: await this.uptimeSince(monitor, now().subWeek()),
                last30Days: monitor.uptime(30),
                last90Days: monitor.uptime(Monitor.DAYS),
            },
            days: monitor.days(Math.trunc(Number(data.days ?? 30))),
            responseTime: await this.responseTime(monitor, range),
            openIncident: open?.toPageProps() ?? null,
            incidents: incidents.map((i) => ({ ...i.toPageProps(), ongoing: i.resolved_at === null })),
            checks: checks.map((c) => ({
                at: c.checked_at.toIso8601String(),
                ok: c.ok,
                ms: c.response_ms,
                statusCode: c.status_code,
                error: c.error,
            })),
            certificate: monitor.isHttps()
                ? {
                      expiresAt: monitor.ssl_expires_at?.toIso8601String() ?? null,
                      daysLeft: monitor.ssl_expires_at !== null ? Math.floor(now().diffInDays(monitor.ssl_expires_at, false)) : null,
                      checkedAt: monitor.ssl_checked_at?.toIso8601String() ?? null,
                  }
                : null,
            alertState: {
                ...alerts,
                channels: { email, webhook, telegram },
                wouldAlert: monitor.alerts && !alerts.muted && !monitor.paused && (email || webhook || telegram),
            },
        };
    }

    private async uptimeSince(monitor: Monitor, since: Carbon): Promise<number | null> {
        const row = (await monitor
            .checks()
            .where('checked_at', '>=', since)
            .toKysely(true)
            .select([sql`count(*)`.as('total'), sql`sum(case when ok then 1 else 0 end)`.as('passed')])
            .executeTakeFirst()) as { total: unknown; passed: unknown } | undefined;
        const total = Math.trunc(Number(row?.total ?? 0));

        return row === undefined || total === 0 ? null : phpRound((Math.trunc(Number(row.passed)) / total) * 100, 3);
    }

    private async responseTime(monitor: Monitor, range: string): Promise<Record<string, unknown>> {
        const hours = RANGES[range];
        const end = now().getTimestamp();
        const start = end - hours * 3600;
        const size = Math.trunc((hours * 3600) / GetMonitor.POINTS);
        const buckets: [number, number, number][] = Array.from({ length: GetMonitor.POINTS }, () => [0, 0, 0]);
        const times: number[] = [];
        let failed = 0;

        const checks = (await monitor.checks().where('checked_at', '>=', now().subHours(hours)).orderBy('checked_at').get()) as MonitorCheck[];

        for (const check of checks) {
            const i = Math.min(GetMonitor.POINTS - 1, Math.max(0, Math.floor((check.checked_at.getTimestamp() - start) / size)));
            if (check.ok && check.response_ms !== null) {
                times.push(check.response_ms);
                buckets[i][0] += check.response_ms;
                buckets[i][1]++;
            }
            if (!check.ok) {
                failed++;
                buckets[i][2]++;
            }
        }

        return {
            range,
            checks: checks.length,
            failed,
            averageMs: times.length === 0 ? null : phpRound(times.reduce((a, b) => a + b, 0) / times.length),
            fastestMs: times.length === 0 ? null : Math.min(...times),
            slowestMs: times.length === 0 ? null : Math.max(...times),
            series: buckets.map((bucket, i) => ({
                from: Carbon.createFromTimestamp(start + i * size).toAtomString(),
                averageMs: bucket[1] > 0 ? phpRound(bucket[0] / bucket[1]) : null,
                failed: bucket[2],
            })),
        };
    }
}
