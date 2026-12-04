/**
 * App\Support\Monitors\MonitorReport (app/Support/Monitors/MonitorReport.php): what the
 * monitor page shows: uptime figures, the response-time chart, the 90 days, incidents
 * and the latest checks.
 *
 *   const report = new MonitorReport(monitor);
 *   await report.chart('24h') // { step: 900, bars: [...96], averageMs }
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import { Monitor } from '@/server/models/Monitor';
import type { MonitorCheck } from '@/server/models/MonitorCheck';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { Builder } from '@/server/orm/Builder';

/** Symfony\Component\HttpFoundation\Response::$statusTexts. */
const STATUS_TEXTS: Record<number, string> = {
    100: 'Continue', 101: 'Switching Protocols', 102: 'Processing', 103: 'Early Hints',
    200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information', 204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status', 208: 'Already Reported', 226: 'IM Used',
    300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 305: 'Use Proxy', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
    400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable', 407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict', 410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Content Too Large', 414: 'URI Too Long', 415: 'Unsupported Media Type', 416: 'Range Not Satisfiable', 417: 'Expectation Failed', 418: 'I\'m a teapot', 421: 'Misdirected Request', 422: 'Unprocessable Content', 423: 'Locked', 424: 'Failed Dependency', 425: 'Too Early', 426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests', 431: 'Request Header Fields Too Large', 451: 'Unavailable For Legal Reasons',
    500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported', 506: 'Variant Also Negotiates', 507: 'Insufficient Storage', 508: 'Loop Detected', 510: 'Not Extended', 511: 'Network Authentication Required',
};

export class MonitorReport {
    static readonly LONG_OUTAGE_SECONDS = 1800;

    static readonly BARS: Record<string, { bars: number; step: number }> = {
        '24h': { bars: 96, step: 900 },
        '7d': { bars: 84, step: 7200 },
    };

    static readonly RECENT_CHECKS = 5;

    static readonly INCIDENTS = 50;

    constructor(private readonly monitor: Monitor) {}

    async figures(): Promise<{ uptime30: number | null; uptime90: number | null; averageMs: number | null; lastIncident: { startedAt: string; resolvedAt: string | null } | null }> {
        const average = await this.monitor.checks().where('checked_at', '>=', now().subDay()).where('ok', true).whereNotNull('response_ms').avg('response_ms');
        const last = await this.monitor.incidents().latest('started_at').first();

        return {
            uptime30: this.monitor.uptime(30),
            uptime90: this.monitor.uptime(Monitor.DAYS),
            averageMs: average === null ? null : Math.round(Number(average)),
            lastIncident: last ? { startedAt: last.started_at.toIso8601String(), resolvedAt: last.resolved_at?.toIso8601String() ?? null } : null,
        };
    }

    async chart(range: string): Promise<{ step: number; bars: { at: string; ms: number | null; failed: number }[]; averageMs: number | null }> {
        const { bars: count, step } = MonitorReport.BARS[range] ?? MonitorReport.BARS['24h'];
        const end = (Math.floor(now().getTimestamp() / step) + 1) * step;
        const start = end - count * step;
        const total = new Array<number>(count).fill(0);
        const timed = new Array<number>(count).fill(0);
        const failed = new Array<number>(count).fill(0);

        const rows = await this.monitor.checks().where('checked_at', '>=', Carbon.createFromTimestamp(start)).select('checked_at', 'ok', 'response_ms').get();
        for (const row of rows) {
            if (row.checked_at === null || row.checked_at === undefined) continue;
            const at = row.checked_at.getTimestamp();
            const i = Math.floor((at - start) / step);
            if (i < 0 || i >= count) continue;
            if (!row.ok) {
                failed[i]++;
            } else if (row.response_ms !== null) {
                total[i] += Math.trunc(Number(row.response_ms));
                timed[i]++;
            }
        }

        const bars = [];
        for (let i = 0; i < count; i++) {
            bars.push({
                at: Carbon.createFromTimestamp(start + i * step).toIso8601String(),
                ms: timed[i] > 0 ? Math.round(total[i] / timed[i]) : null,
                failed: failed[i],
            });
        }
        const checks = timed.reduce((a, b) => a + b, 0);

        return { step, bars, averageMs: checks > 0 ? Math.round(total.reduce((a, b) => a + b, 0) / checks) : null };
    }

    async days(): Promise<{ day: string; percent: number | null; down: number; tone: string }[]> {
        const days = this.monitor.days(Monitor.DAYS);
        const first = Carbon.parse(days[0].day).startOfDay();
        const at = now();
        const down: Record<string, number> = {};
        const worst: Record<string, number> = {};

        const incidents = await this.monitor
            .incidents()
            .where((q: Builder<MonitorIncident>) => q.whereNull('resolved_at').orWhere('resolved_at', '>=', first))
            .get();

        for (const incident of incidents) {
            const to = incident.resolved_at ?? at;
            const length = Math.trunc(incident.started_at.diffInSeconds(to));
            let cursor = incident.started_at.gt(first) ? incident.started_at : first;
            while (cursor.lt(to)) {
                const next = cursor.copy().startOfDay().addDay();
                const slice = next.lt(to) ? next : to;
                const key = cursor.toDateString();
                down[key] = (down[key] ?? 0) + Math.trunc(cursor.diffInSeconds(slice));
                worst[key] = Math.max(worst[key] ?? 0, length);
                cursor = slice;
            }
        }

        return days.map((day) => {
            const longest = worst[day.day] ?? null;

            return {
                ...day,
                down: down[day.day] ?? 0,
                tone: longest === null ? (day.percent === null ? 'none' : 'up') : longest >= MonitorReport.LONG_OUTAGE_SECONDS ? 'long' : 'short',
            };
        });
    }

    async incidents(): Promise<{ count: number; list: Record<string, unknown>[] }> {
        const query = () => this.monitor.incidents().where((q: Builder<MonitorIncident>) => q.whereNull('resolved_at').orWhere('started_at', '>=', now().subDays(Monitor.DAYS)));

        const list = await query().latest('started_at').limit(MonitorReport.INCIDENTS).get();
        const issues = new Map<number, IntegrationIncident[]>();
        const ids = list.map((incident) => incident.id);
        if (ids.length > 0) {
            for (const issue of await IntegrationIncident.query().whereIn('monitor_incident_id', ids).whereNotNull('external_url').get()) {
                const key = Number(issue.monitor_incident_id);
                issues.set(key, [...(issues.get(key) ?? []), issue]);
            }
        }

        return {
            count: await query().count(),
            list: list.map((incident) => {
                const props = incident.toPageProps();

                return {
                    ...props,
                    cause: MonitorReport.cause(props.cause),
                    issues: (issues.get(incident.id) ?? []).map((issue) => issue.link()).filter((link) => link !== null),
                    tone: incident.resolved_at === null ? 'ongoing' : props.seconds >= MonitorReport.LONG_OUTAGE_SECONDS ? 'long' : 'short',
                };
            }),
        };
    }

    async checks(): Promise<{ id: number; at: string; ok: boolean; ms: number | null; code: number | null; label: string; error: string | null }[]> {
        const checks = await this.monitor.checks().latest('checked_at').latest('id').limit(MonitorReport.RECENT_CHECKS).get();

        return checks.map((check) => ({
            id: check.id,
            at: check.checked_at.toIso8601String(),
            ok: check.ok,
            ms: check.response_ms,
            code: check.status_code,
            label: MonitorReport.label(check),
            error: check.error,
        }));
    }

    static cause(cause: string): string {
        cause = cause.replace(/^Timed out after (\d+) s\./, (_m, n: string) => 'Timed out after ' + n + (n === '1' ? ' second.' : ' seconds.'));

        return cause.replace(/^Returned (\d{3})(?=[.,])/, (_m, code: string) => 'Returned ' + code + (STATUS_TEXTS[Number(code)] !== undefined ? ' ' + STATUS_TEXTS[Number(code)] : ''));
    }

    private static label(check: MonitorCheck): string {
        const code = check.status_code;
        const status = code === null ? null : (code + ' ' + (STATUS_TEXTS[code] ?? '')).trim();

        if (check.ok) return status ?? __('Connected');
        if (status !== null && String(check.error ?? '').startsWith('Returned')) return status;

        return check.error ?? __('Check failed.');
    }
}
