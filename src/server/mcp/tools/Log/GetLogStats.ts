/** App\Mcp\Tools\Log\GetLogStats (get_log_stats): log lines counted by level, machine, service and time. */
import { sql } from 'kysely';
import { Carbon } from '@/server/laravel/carbon';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { isoMs, LogQuery } from './LogQuery';

interface ServiceRow {
    machine: { id: number; name: string | null };
    service: string;
    label: string;
    lines: number;
    [level: string]: unknown;
    lastAt: number | null;
    lastErrorAt: number | null;
}

const iso = (ms: number | null): string | null => (ms === null || ms === 0 ? null : isoMs(ms));

export class GetLogStats extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Log\\GetLogStats';

    static readonly DEFAULT_TOP = 25;

    name(): string {
        return 'get_log_stats';
    }

    title(): string {
        return 'Count log lines';
    }

    description(): string {
        return (
            'Counts the log lines the workspace’s services wrote over a window (default the last 24 hours), to see which services are noisy or failing before reading lines with search_logs. ' +
            `Returns the total, counts by level (error, warn, info, debug), each machine’s counts, the busiest services (most errors first, then warnings, then lines; up to top, default ${GetLogStats.DEFAULT_TOP}) with their machine, service name, label, counts by level and when they last wrote a line and an error, and a timeline of lines, warnings and errors per bucket (5 minutes to a day, by the window’s length). ` +
            'Takes the same filters as search_logs: machine, service, level, q, since and until.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            ...LogQuery.schema(' Default: a day before until (or now).'),
            top: Schema.integer(`How many services to list (1–100, default ${GetLogStats.DEFAULT_TOP}).`, 1, 100),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        return LogQuery.reachable(context.workspace, () => this.stats(context, args));
    }

    private async stats(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { ...LogQuery.rules(), top: ['nullable', 'integer', 'min:1', 'max:100'] } as never);

        if (data.since === undefined || data.since === null) {
            const end = data.until !== undefined && data.until !== null ? LogQuery.time('until', String(data.until), true) : Carbon.now().utc();
            data.since = end.subDay().toIso8601String();
        }

        const filters = await LogQuery.from(context, data);
        const since = filters.since!;
        const until = filters.until ?? Carbon.now().utc();
        const names: Record<number, string> = Object.fromEntries(filters.machines.map((m) => [m.id, m.name]));
        const top = Math.trunc(Number(data.top ?? GetLogStats.DEFAULT_TOP));

        const groups = (await filters
            .query()
            .toKysely(true)
            .select(['machine_id', 'service', 'level', sql`count(*)`.as('n'), sql`max(logged_at)`.as('last_at')])
            .groupBy(['machine_id', 'service', 'level'])
            .execute()) as { machine_id: unknown; service: string; level: string; n: unknown; last_at: unknown }[];

        const byLevel: Record<string, number> = Object.fromEntries(LogQuery.LEVELS.map((l) => [l, 0]));
        const services = new Map<string, ServiceRow>();
        const machines = new Map<number, { id: number; name: string | null; lines: number; error: number; warn: number }>();
        for (const row of groups) {
            const count = Math.trunc(Number(row.n));
            const machineId = Math.trunc(Number(row.machine_id));
            const level = LogQuery.LEVELS.includes(row.level) ? row.level : 'info';
            byLevel[level] += count;

            const key = `${machineId}|${row.service}`;
            let service = services.get(key);
            if (!service) {
                service = {
                    machine: { id: machineId, name: names[machineId] ?? null },
                    service: row.service,
                    label: StatusReport.friendlyName(row.service),
                    lines: 0,
                    ...Object.fromEntries(LogQuery.LEVELS.map((l) => [l, 0])),
                    lastAt: null,
                    lastErrorAt: null,
                };
                services.set(key, service);
            }
            service.lines += count;
            service[level] = (service[level] as number) + count;
            service.lastAt = Math.max(service.lastAt ?? 0, Math.trunc(Number(row.last_at)));
            if (level === 'error') service.lastErrorAt = Math.trunc(Number(row.last_at));

            let machine = machines.get(machineId);
            if (!machine) {
                machine = { id: machineId, name: names[machineId] ?? null, lines: 0, error: 0, warn: 0 };
                machines.set(machineId, machine);
            }
            machine.lines += count;
            if (level === 'error' || level === 'warn') machine[level] += count;
        }

        const ranked = [...services.values()]
            .sort(
                (a, b) =>
                    (b.error as number) - (a.error as number) ||
                    (b.warn as number) - (a.warn as number) ||
                    b.lines - a.lines ||
                    Math.sign(Buffer.compare(Buffer.from(a.service), Buffer.from(b.service))),
            )
            .map((s) => ({ ...s, lastAt: iso(s.lastAt), lastErrorAt: iso(s.lastErrorAt) }));

        return {
            window: { since: since.toIso8601String(), until: until.toIso8601String() },
            filters: filters.describe(),
            total: Object.values(byLevel).reduce((t, n) => t + n, 0),
            byLevel,
            machines: [...machines.values()].sort((a, b) => b.lines - a.lines),
            services: ranked.slice(0, top),
            servicesTotal: ranked.length,
            timeline: await this.timeline(filters, since, until),
            retentionDays: context.workspace.logRetentionDays(),
            url: filters.url(context),
        };
    }

    private async timeline(filters: LogQuery, since: Carbon, until: Carbon): Promise<{ bucketMinutes: number; buckets: { from: string | null; lines: number; warn: number; error: number }[] }> {
        const minutes = since.diffInMinutes(until, true);
        const bucketMinutes =
            minutes <= 120 ? 5 : minutes <= 720 ? 30 : minutes <= 2880 ? 60 : minutes <= 10080 ? 360 : 1440 * Math.max(1, Math.trunc(Math.ceil(minutes / 1440 / 400)));
        const size = bucketMinutes * 60_000;

        const rows = (await filters
            .query()
            .toKysely(true)
            .select([sql`logged_at - (logged_at % ${sql.raw(String(size))})`.as('bucket'), 'level', sql`count(*)`.as('n')])
            .groupBy([sql`logged_at - (logged_at % ${sql.raw(String(size))})`, 'level'])
            .execute()) as { bucket: unknown; level: string; n: unknown }[];

        const counts = new Map<number, { lines: number; warn: number; error: number }>();
        for (const row of rows) {
            const bucket = Math.trunc(Number(row.bucket));
            const entry = counts.get(bucket) ?? { lines: 0, warn: 0, error: 0 };
            entry.lines += Math.trunc(Number(row.n));
            if (row.level === 'error' || row.level === 'warn') entry[row.level] += Math.trunc(Number(row.n));
            counts.set(bucket, entry);
        }

        const buckets: { from: string | null; lines: number; warn: number; error: number }[] = [];
        const start = since.getTimestampMs() - (since.getTimestampMs() % size);
        for (let at = start; at <= until.getTimestampMs(); at += size) {
            buckets.push({ from: iso(at), ...(counts.get(at) ?? { lines: 0, warn: 0, error: 0 }) });
        }

        return { bucketMinutes, buckets };
    }
}
