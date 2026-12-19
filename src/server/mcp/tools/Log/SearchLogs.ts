/** App\Mcp\Tools\Log\SearchLogs (search_logs): the workspace's log lines, as the Logs page reads them. */
import { CONTEXT, FOLLOW_LIMIT } from '@/server/http/controllers/LogController';
import { httpBuildQuery } from '@/server/httpClient/php';
import type { LogEntry } from '@/server/models/LogEntry';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { LogStore } from '@/server/support/Logs/LogStore';
import { LogTextSearch } from '@/server/support/Logs/LogTextSearch';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { LogQuery } from './LogQuery';

const isSet = (value: unknown): boolean => value !== undefined && value !== null;

export class SearchLogs extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Log\\SearchLogs';

    static readonly DEFAULT_LIMIT = 100;

    static readonly MAX_LIMIT = FOLLOW_LIMIT;

    static readonly DEFAULT_CHARS = 2000;

    name(): string {
        return 'search_logs';
    }

    title(): string {
        return 'Search logs';
    }

    description(): string {
        return (
            'Searches the lines the workspace’s services (containers and systemd units) wrote, as the dashboard’s Logs page does; secrets are taken out on the machine before lines are sent. Lines are kept as long as the plan allows (retentionDays). ' +
            `Returns entries in the order they were written, oldest first: the newest \`limit\` lines that match (default ${SearchLogs.DEFAULT_LIMIT}, at most ${SearchLogs.MAX_LIMIT}). Each has its id, time (ISO 8601, UTC, to the millisecond), machine, service (its container or unit name), serviceLabel, serviceKey, level (error, warn, info or debug, read from the line or from journald), stream (stdout, stderr or journal) and message. A JSON line reads as the dashboard shows it: message is its msg/message, with structured: true, its logger, and the rest of its fields; the line as written is in the dashboard. Messages over maxChars are cut (truncated: true). ` +
            `Filters: machine, service, level (that level and worse), q (text, any case), since and until. Paging: for earlier lines pass before = olderCursor; for lines written after these (or to follow a log as it runs) pass after = newerCursor, which returns the next lines in order. \`more\` says whether there are more in the direction you asked. around = a line’s id returns the ${CONTEXT} lines either side of it from the same service, ignoring the filters, to see what led up to an error.`
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            ...LogQuery.schema(),
            limit: Schema.integer(`How many lines to return (1–${SearchLogs.MAX_LIMIT}, default ${SearchLogs.DEFAULT_LIMIT}).`, 1, SearchLogs.MAX_LIMIT),
            before: Schema.integer('Earlier lines: those before this line id (olderCursor of the previous answer).', 1),
            after: Schema.integer('Later lines: those after this line id (newerCursor of the previous answer), oldest first.', 0),
            around: Schema.integer('A line’s id: return it with the lines either side from the same service and machine, ignoring the filters.', 1),
            maxChars: Schema.integer(`Longest message to return in full; longer ones are cut (200–${LogIngest.MAX_MESSAGE}, default ${SearchLogs.DEFAULT_CHARS}).`, 200, LogIngest.MAX_MESSAGE),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        return LogQuery.reachable(context.workspace, () => this.search(context, args));
    }

    private async search(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            ...LogQuery.rules(),
            limit: ['nullable', 'integer', 'min:1', `max:${SearchLogs.MAX_LIMIT}`],
            before: ['nullable', 'integer', 'min:1'],
            after: ['nullable', 'integer', 'min:0'],
            around: ['nullable', 'integer', 'min:1'],
            maxChars: ['nullable', 'integer', 'min:200', `max:${LogIngest.MAX_MESSAGE}`],
        } as never);
        if ([isSet(data.before), isSet(data.after), isSet(data.around)].filter(Boolean).length > 1) {
            throw new ToolError('Use one of before, after and around at a time.');
        }

        const limit = Math.trunc(Number(data.limit ?? SearchLogs.DEFAULT_LIMIT));
        const chars = Math.trunc(Number(data.maxChars ?? SearchLogs.DEFAULT_CHARS));
        const machines = await context.workspace.machines().orderBy('name').get();
        const names: Record<number, string> = Object.fromEntries(machines.map((m) => [m.id, m.name]));
        const ids = machines.map((m) => m.id);
        const retention = context.workspace.logRetentionDays();

        if (isSet(data.around)) return this.around(context, ids, names, Math.trunc(Number(data.around)), chars, retention);

        const filters = await LogQuery.from(context, data, machines);
        const query = filters.query();

        let lines: LogEntry[];
        let page: LogEntry[];
        let searchedTo: number | null = null;
        if (isSet(data.after)) {
            lines = await query.where('id', '>', Math.trunc(Number(data.after))).orderBy('id').limit(limit + 1).get();
            page = lines.slice(0, limit);
        } else if (filters.text || filters.levels) {
            const connection = filters.connection ?? LogStore.ours();
            const floor = filters.since ? await LogTextSearch.floor(connection, filters.since.getTimestampMs()) : 0;
            [lines, searchedTo] = floor === null ? [[], null] : await LogTextSearch.newest(
                connection,
                (lower, upper, need) => filters.query().where('id', '>=', lower).where('id', '<', upper).orderByDesc('id').limit(need).get(),
                limit + 1, isSet(data.before) ? Number(data.before) : null, floor,
            );
            page = lines.slice(0, limit).reverse();
        } else {
            if (isSet(data.before)) query.where('id', '<', Math.trunc(Number(data.before)));
            lines = await query.orderByDesc('id').limit(limit + 1).get();
            page = lines.slice(0, limit).reverse();
        }
        const more = lines.length > limit || searchedTo !== null;

        const shipping = page.length > 0 || (await (await LogStore.entries(context.workspace)).whereIn('machine_id', ids).exists());

        let newerCursor: number;
        if (page.length > 0) newerCursor = page[page.length - 1].id;
        else if (isSet(data.after)) newerCursor = Math.trunc(Number(data.after));
        else if (isSet(data.before)) newerCursor = Math.trunc(Number(data.before)) - 1;
        else newerCursor = await this.newest(context, ids);

        return {
            entries: page.map((line) => LogQuery.line(line, names, chars)),
            count: page.length,
            more,
            olderCursor: searchedTo ?? page[0]?.id ?? null,
            newerCursor,
            filters: filters.describe(),
            retentionDays: retention,
            note: page.length > 0 ? null : searchedTo !== null
                ? 'No matches in the newest lines yet. Pass before = olderCursor to search older lines.'
                : this.quiet(machines.length === 0, shipping, isSet(data.after)),
            url: filters.url(context),
        };
    }

    private async around(context: McpContext, machineIds: number[], names: Record<number, string>, id: number, chars: number, retention: number): Promise<Record<string, unknown>> {
        const line = await (await LogStore.entries(context.workspace)).whereIn('machine_id', machineIds).find(id);
        if (line === null) {
            throw new ToolError(`No log line #${id} in ${context.workspace.name}. It may be older than the ${retention} ${retention === 1 ? 'day' : 'days'} lines are kept.`);
        }

        const same = async () => (await LogStore.entries(context.workspace)).where('machine_id', line.machine_id).where('service', line.service);

        const before = (await (await same()).where('id', '<', line.id).orderByDesc('id').limit(CONTEXT).get()).reverse();
        const after = await (await same()).where('id', '>', line.id).orderBy('id').limit(CONTEXT).get();
        const lines = [...before, line, ...after];

        return {
            anchor: line.id,
            entries: lines.map((l) => LogQuery.line(l, names, chars)),
            count: lines.length,
            more: false,
            olderCursor: lines[0]?.id ?? null,
            newerCursor: lines[lines.length - 1]?.id ?? null,
            filters: {
                machine: { id: line.machine_id, name: names[line.machine_id] ?? null },
                service: { asked: line.service, matches: [line.service] },
            },
            retentionDays: retention,
            note: `Lines around #${line.id} from ${line.service}. For more of this service, use search_logs with machine and service and before/after these cursors.`,
            url: context.url(`/logs?${httpBuildQuery({ machine: line.machine_id, service: line.service })}`),
        };
    }

    private async newest(context: McpContext, machineIds: number[]): Promise<number> {
        return Math.trunc(Number((await (await LogStore.entries(context.workspace)).whereIn('machine_id', machineIds).max('id')) ?? 0));
    }

    private quiet(noMachines: boolean, shipping: boolean, following: boolean): string {
        if (noMachines) return 'No logs yet: connect a machine and every service on it sends its logs here.';
        if (!shipping) return 'Waiting for lines: containers and systemd services send what they write as they write it, within a few seconds of the daemon updating.';
        if (following) return 'Nothing new since that line yet. Call again later with the same after to keep following.';

        return 'No lines match. Nothing kept matches these filters; widen them (since, level, q) or check the service name.';
    }
}
