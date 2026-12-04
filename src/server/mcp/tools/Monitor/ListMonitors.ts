/** App\Mcp\Tools\Monitor\ListMonitors (list_monitors). */
import { Rule } from '@/server/laravel/validation';
import { Monitor } from '@/server/models/Monitor';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

const truthy = (value: unknown) => value === true || value === 1 || value === '1' || value === 'true';

export class ListMonitors extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\ListMonitors';

    static readonly MAX = 200;

    name(): string {
        return 'list_monitors';
    }

    title(): string {
        return 'List uptime monitors';
    }

    description(): string {
        return (
            'Lists the workspace’s uptime monitors (URLs and ports ServerOS checks from outside your machines), sorted by name like the Monitors page. Each has its id, name, type (http or tcp), target (the URL, or host:port), status (up; down; pending = no result yet or one failed check not yet confirmed, see error; paused), since when, the last check’s time, response time and error, uptime over the last 7 and 30 days (percent, null before any check), check interval, the machine it’s linked to, the HTTPS certificate’s expiry, and alerts: enabled, muted (by mute_monitor or because its machine is in maintenance) and until when. ' +
            'Filter by status, type, machine, or query (matches name, URL or host); muted true lists only monitors whose alerts are held. Paged with limit (default 50) and offset. `plan` says how many monitors the plan allows and the shortest interval. Use get_monitor for one monitor’s history and incidents.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            status: Schema.string('Only monitors with this status.', Monitors.STATUSES),
            type: Schema.string('Only http (a URL) or tcp (a port) monitors.', [...Monitor.TYPES]),
            machine: Schema.machine('Only monitors linked to this machine: its id or name.'),
            query: Schema.string('Text to look for in the name, URL or host (any case).', null, 200),
            muted: Schema.boolean('true: only monitors whose alerts are held (muted, or their machine is in maintenance). false: only those that would alert.'),
            limit: Schema.integer('How many to return (default 50).', 1, ListMonitors.MAX),
            offset: Schema.integer('How many to skip, for the next page.', 0),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            status: ['nullable', Rule.in(Monitors.STATUSES)],
            type: ['nullable', Rule.in([...Monitor.TYPES])],
            machine: ['nullable', Monitors.reference()],
            query: ['nullable', 'string', 'max:200'],
            muted: ['nullable', 'boolean'],
            limit: ['nullable', 'integer', 'between:1,' + ListMonitors.MAX],
            offset: ['nullable', 'integer', 'min:0'],
        } as never);
        const machine = data.machine !== undefined && data.machine !== null ? await context.machine(data.machine) : null;
        const limit = Math.trunc(Number(data.limit ?? 50));
        const offset = Math.trunc(Number(data.offset ?? 0));
        const query = String(data.query ?? '').trim().toLowerCase();
        const status = data.status ?? null;

        const builder = Monitors.query(context).orderBy('name');
        if (machine) builder.where('machine_id', machine.id);
        if (data.type !== undefined && data.type !== null) builder.where('type', data.type);
        if (status === 'paused') builder.where('paused', true);
        if (status !== null && status !== 'paused') builder.where('paused', false).where('status', status);

        const all = (await builder.get()) as Monitor[];
        const monitors: Monitor[] = [];
        for (const m of all) {
            if (query !== '' && ![m.name, m.url, m.host].some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(query))) continue;
            if (data.muted !== undefined && data.muted !== null && (await m.muted()) !== truthy(data.muted)) continue;
            monitors.push(m);
        }

        const page = monitors.slice(offset, offset + limit);
        const workspace = context.workspace;
        const rows = [];
        for (const m of page) rows.push(await Monitors.row(m, context));

        return {
            total: monitors.length,
            count: page.length,
            offset,
            more: offset + page.length < monitors.length,
            monitors: rows,
            plan: {
                monitors: await workspace.monitors().count(),
                monitorLimit: workspace.monitorLimit(),
                minIntervalSeconds: workspace.minMonitorInterval(),
            },
            url: context.url('/monitors'),
        };
    }
}
