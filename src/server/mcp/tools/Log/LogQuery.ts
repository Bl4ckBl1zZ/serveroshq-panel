/**
 * App\Mcp\Tools\Log\LogQuery (app/Mcp/Tools/Log/LogQuery.php): the filters search_logs and
 * get_log_stats share (machine, service, level, q, since, until), read from the workspace's
 * log store.
 */
import { Carbon } from '@/server/laravel/carbon';
import { httpBuildQuery } from '@/server/httpClient/php';
import { Rule } from '@/server/laravel/validation';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { isDatabaseError } from '@/server/http/controllers/LogController';
import { escapeLike } from '@/server/support/Logs/LogDeletion';
import { LogStore } from '@/server/support/Logs/LogStore';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

const QUIET_KEYS = ['level', 'lvl', 'severity', 'ts', 'time', 'timestamp', '@timestamp', 'msg', 'message', 'logger', 'name'];
const SERVICE_SCAN = 1000;

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const isSet = (value: unknown): boolean => value !== undefined && value !== null;

export interface ServiceMatch {
    names: string[];
    keys: string[];
}

/** 'Y-m-d\TH:i:s.v\Z' of a millisecond timestamp. */
export function isoMs(ms: number): string {
    return Carbon.createFromTimestampMsUTC(ms).format('Y-m-d\\TH:i:s.v\\Z');
}

export class LogQuery {
    static readonly LEVELS = [...LogEntry.LEVELS] as string[];

    constructor(
        readonly machines: Machine[],
        readonly machine: Machine | null = null,
        readonly service: ServiceMatch | null = null,
        readonly level: string | null = null,
        readonly levels: string[] | null = null,
        readonly text: string | null = null,
        readonly since: Carbon | null = null,
        readonly until: Carbon | null = null,
        readonly serviceAsked: string | null = null,
        readonly connection: string | null = null,
    ) {}

    static async reachable<T>(workspace: Workspace, read: () => Promise<T>): Promise<T> {
        try {
            return await read();
        } catch (e) {
            if (e instanceof ToolError || !isDatabaseError(e)) throw e;
            if (!(await LogStore.isExternal(workspace))) throw e;
            await LogStore.markUnreachable(workspace, e);

            throw new ToolError(
                `Can’t reach ${workspace.name}’s log database, where its lines are kept: ${LogStore.reason(e)} New lines are held for a while and stored once it answers. Try again later.`,
            );
        }
    }

    static schema(sinceDefault = ''): Record<string, JsonSchema> {
        return {
            machine: Schema.machine('Only this machine’s lines: its id or name.'),
            service: Schema.string(
                'Only this service’s lines: its container or unit name as the logs show it (like umami-umami-1 or nginx.service), its key, its label (like “Umami”), or, with machine, anything list_services knows it by.',
                null,
                300,
            ),
            level: Schema.string(
                'This level and anything worse: error (errors only), warn (warnings and errors, like the page’s Warnings), info (all but debug), or debug (everything, the default).',
                LogQuery.LEVELS,
            ),
            q: Schema.string('Only lines containing this text (any case), like the page’s search.', null, 200),
            since: Schema.string(`Only lines written at or after this: an ISO 8601 time (like 2026-05-01T09:00:00Z), or how long ago, like 15m, 1h, 6h, 24h or 7d.${sinceDefault}`, null, 40),
            until: Schema.string('Only lines written at or before this: an ISO 8601 time (a date alone means the end of that day), or how long ago, like 1h.', null, 40),
        };
    }

    static rules(): Record<string, unknown[]> {
        return {
            machine: ['nullable', 'max:120', LogQuery.reference()],
            service: ['nullable', 'string', 'max:300'],
            level: ['nullable', 'string', Rule.in(LogQuery.LEVELS)],
            q: ['nullable', 'string', 'max:200'],
            since: ['nullable', 'string', 'max:40'],
            until: ['nullable', 'string', 'max:40'],
        };
    }

    static async from(context: McpContext, data: Record<string, unknown>, machines: Machine[] | null = null): Promise<LogQuery> {
        machines ??= await context.workspace.machines().orderBy('name').get();
        const machine = isSet(data.machine) ? await context.machine(data.machine) : null;
        const connection = await LogStore.connection(context.workspace);
        const level = (data.level as string | null | undefined) ?? null;

        const since = isSet(data.since) ? LogQuery.time('since', String(data.since), false) : null;
        const until = isSet(data.until) ? LogQuery.time('until', String(data.until), true) : null;
        if (since !== null && until !== null && since.gt(until)) throw new ToolError('since is after until: nothing can match. Swap them?');

        const text = isSet(data.q) && phpTrim(String(data.q)) !== '' ? phpTrim(String(data.q)) : null;
        const asked = isSet(data.service) && phpTrim(String(data.service)) !== '' ? phpTrim(String(data.service)) : null;

        return new LogQuery(
            machines,
            machine,
            asked !== null ? await LogQuery.serviceMatch(context, connection, machines, machine, asked) : null,
            level,
            level === null || level === 'debug' ? null : LogQuery.LEVELS.slice(0, LogQuery.LEVELS.indexOf(level) + 1),
            text,
            since,
            until,
            asked,
            connection,
        );
    }

    query(): Builder<LogEntry> {
        const query = LogEntry.query()
            .onConnection(this.connection ?? LogStore.ours())
            .whereIn('machine_id', this.machine !== null ? [this.machine.id] : this.machines.map((m) => m.id));
        const service = this.service;
        if (service) {
            query.where((w: Builder<LogEntry>) => {
                w.whereIn('service', service.names);
                if (service.keys.length > 0) w.orWhereIn('service_key', service.keys);
            });
        }
        if (this.levels && this.levels.length > 0) query.whereIn('level', this.levels);
        if (this.since) query.where('logged_at', '>=', this.since.getTimestampMs());
        if (this.until) query.where('logged_at', '<=', this.until.getTimestampMs());
        if (this.text) query.whereLike('message', `%${escapeLike(this.text)}%`);

        return query;
    }

    describe(): Record<string, unknown> {
        return {
            machine: this.machine === null ? null : { id: this.machine.id, name: this.machine.name },
            service: this.serviceAsked === null ? null : { asked: this.serviceAsked, matches: this.service?.names ?? [] },
            level: this.level,
            q: this.text,
            since: this.since?.toIso8601String() ?? null,
            until: this.until?.toIso8601String() ?? null,
        };
    }

    url(context: McpContext): string {
        const names = this.service?.names ?? [];
        const query = Object.fromEntries(
            Object.entries({
                machine: this.machine?.id ?? null,
                service: names.length === 1 ? names[0] : null,
                level: this.level === 'error' || this.level === 'warn' ? this.level : null,
                q: this.text,
            }).filter(([, v]) => v !== null),
        );

        return context.url('/logs' + (Object.keys(query).length > 0 ? `?${httpBuildQuery(query)}` : ''));
    }

    static line(line: LogEntry, machineNames: Record<number, string>, maxChars: number): Record<string, unknown> {
        let entry: Record<string, unknown> = {
            id: line.id,
            time: isoMs(line.logged_at),
            machine: { id: line.machine_id, name: machineNames[line.machine_id] ?? null },
            service: line.service,
            serviceLabel: StatusReport.friendlyName(line.service),
            serviceKey: line.service_key,
            level: line.level,
            stream: line.stream,
            message: line.message,
        };

        const structured = LogQuery.structured(line.message);
        if (structured !== null) entry = { ...entry, ...structured };

        const chars = Array.from(String(entry.message));
        if (chars.length > maxChars) {
            entry.message = `${chars.slice(0, maxChars).join('')}…`;
            entry.truncated = true;
        }

        return entry;
    }

    static structured(message: string): { message: string; structured: true; logger: string | null; fields: Record<string, unknown> | null } | null {
        const text = phpTrim(message);
        if (!text.startsWith('{') || !text.endsWith('}')) return null;

        let data: unknown;
        try {
            data = JSON.parse(text);
        } catch {
            return null;
        }
        if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
        const record = data as Record<string, unknown>;
        const keys = Object.keys(record);
        if (keys.length === 0 || keys.every((k, i) => k === String(i))) return null;

        const said = record.msg ?? record.message ?? null;
        if (typeof said !== 'string') return null;
        const logger = record.logger ?? record.name ?? null;
        const fields = Object.fromEntries(Object.entries(record).filter(([k]) => !QUIET_KEYS.includes(k)));

        return {
            message: said,
            structured: true,
            logger: typeof logger === 'string' ? logger : null,
            fields: Object.keys(fields).length === 0 ? null : fields,
        };
    }

    private static async serviceMatch(context: McpContext, connection: string, machines: Machine[], machine: Machine | null, reference: string): Promise<ServiceMatch> {
        let names = [reference];
        let keys = [reference];
        const lower = reference.toLowerCase();

        if (machine !== null) {
            try {
                const found = await context.service(machine, reference);
                keys.push(String(found.key));
                if (typeof found.name === 'string') {
                    names.push(found.name);
                    names.push(found.name.replace(/^\/+/, ''));
                }
            } catch (e) {
                if (!(e instanceof ToolError)) throw e;
            }
        }

        const ids = machine !== null ? [machine.id] : machines.map((m) => m.id);
        const logged = await LogEntry.query().onConnection(connection).whereIn('machine_id', ids).select('machine_id', 'service').distinct().limit(SERVICE_SCAN).get();

        for (const line of logged) {
            if (line.service.toLowerCase() === lower || StatusReport.friendlyName(line.service).toLowerCase() === lower) names.push(line.service);
        }

        names = [...new Set(names)];
        keys = [...new Set(keys)];

        const any = await LogEntry.query()
            .onConnection(connection)
            .whereIn('machine_id', ids)
            .where((w: Builder<LogEntry>) => w.whereIn('service', names).orWhereIn('service_key', keys))
            .exists();
        if (!any && names.length === 1 && keys.length === 1) {
            const known = [...new Set(logged.map((l) => `${StatusReport.friendlyName(l.service)} (${l.service})`))]
                .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
                .slice(0, 15);

            throw new ToolError(
                `No lines from a service “${reference}”${machine !== null ? ` on ${machine.name}` : ''}.` +
                    (known.length > 0 ? ` Services with lines: ${known.join(', ')}.` : ` Nothing has logged ${machine !== null ? 'there' : 'here'} yet.`),
            );
        }

        return { names, keys };
    }

    static time(name: string, value: string, endOfDay: boolean): Carbon {
        const trimmed = phpTrim(value);
        const m = /^(\d{1,5})\s*(m|min|mins|minutes?|h|hours?|d|days?|w|weeks?)$/i.exec(trimmed);
        if (m) {
            const unit = m[2][0].toLowerCase();
            const minutes = Number.parseInt(m[1], 10) * (unit === 'm' ? 1 : unit === 'h' ? 60 : unit === 'd' ? 1440 : 10080);

            return Carbon.now().utc().subMinutes(minutes);
        }

        let at: Carbon;
        try {
            at = Carbon.parse(trimmed).utc();
            if (Number.isNaN(at.getTime())) throw new Error('invalid');
        } catch {
            throw new ToolError(`${name} isn’t a time: use ISO 8601 (like 2026-05-01T09:00:00Z) or how long ago (like 15m, 6h or 7d).`);
        }

        return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? at.endOfDay() : at;
    }

    static reference(): (attribute: string, value: unknown, fail: (message: string) => void) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && phpTrim(value) !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    }
}
