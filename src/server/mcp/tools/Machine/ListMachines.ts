/** App\Mcp\Tools\Machine\ListMachines (app/Mcp/Tools/Machine/ListMachines.php). */
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Rule } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import type { Tag } from '@/server/models/Tag';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { Tags } from '@/server/support/Tags/Tags';
import { Present } from '../../Present';
import { TagRefs } from '../Tag/TagRefs';
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

const STATUSES = ['online', 'offline', 'connecting', 'demo', 'maintenance'];
const SORTS = ['name', 'cpu', 'memory', 'disk'];
const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
/** strnatcmp of lowercased names (sortBy(..., SORT_NATURAL)). */
const natural = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'variant' });

export class ListMachines extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListMachines';

    name(): string {
        return "list_machines";
    }

    title(): string {
        return "List machines";
    }

    description(): string {
        return "Lists the workspace’s machines (Linux servers running the ServerOS daemon). Each has its id and name (use either in other tools), environment (production, staging, development), status (online; offline: hasn’t reported for a minute; connecting: installed but not reported yet; demo: a sample machine with no daemon), IP, provider, OS, CPU %, memory used and fullest disk % (null unless it’s reporting now; lastReading has what it last reported and when), service count, tags, any maintenance window, and its panel URL. Filter with environment, status (\"maintenance\" means in a maintenance window now), tags (machines with any of them, or all of them with match \"all\"; \"none\" for machines with no tag), provider, region, tier and query (part of a name, IP or provider). Sorted by name, or by cpu, memory or disk (busiest first). Up to limit machines (default 50) from offset; \"more\" says whether there are others. get_machine gives one machine in full.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"environment": {"type": "string", "description": "Only machines in this environment.", "enum": ["production", "staging", "development"]}, "status": {"type": "string", "description": "Only machines with this status; \"maintenance\" for those in a maintenance window now.", "enum": ["online", "offline", "connecting", "demo", "maintenance"]}, "tags": {"type": "array", "items": {"type": "string", "description": "A tag: its id or name, or \"none\".", "maxLength": 100}, "description": "Only machines with these tags.", "maxItems": 30}, "match": {"type": "string", "description": "With tags: any (the default) or all of them.", "enum": ["any", "all"]}, "group": {"type": "string", "description": "Deprecated, use tags: machines with this tag, or \"none\" for machines with no tag.", "maxLength": 120}, "provider": {"type": "string", "description": "Only machines at this provider, like Hetzner (any case), as the page’s provider filter.", "maxLength": 120}, "region": {"type": "string", "description": "Only machines in this region (any case).", "maxLength": 60}, "tier": {"type": "string", "description": "Only machines in this tier (any case).", "maxLength": 60}, "label": {"type": "string", "description": "Deprecated, use tags: \"key=value\" is the tag key:value; \"key\" is any key: tag.", "maxLength": 150}, "query": {"type": "string", "description": "Only machines whose name, IP or provider contains this.", "maxLength": 120}, "sort": {"type": "string", "description": "Order: name (default), or cpu, memory or disk, busiest first.", "enum": ["name", "cpu", "memory", "disk"]}, "limit": {"type": "integer", "description": "How many to return (1–200, default 50).", "minimum": 1, "maximum": 200}, "offset": {"type": "integer", "description": "How many to skip, for the next page (default 0).", "minimum": 0}}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, {
            environment: ['sometimes', 'nullable', Rule.enum(MachineEnvironment)],
            status: ['sometimes', 'nullable', Rule.in(STATUSES)],
            tags: ['sometimes', 'array', 'list', 'max:30'],
            match: ['sometimes', 'nullable', Rule.in(['any', 'all'])],
            group: ['sometimes', 'nullable', ServerWork.reference()],
            provider: ['sometimes', 'nullable', 'string', 'max:120'],
            region: ['sometimes', 'nullable', 'string', 'max:60'],
            tier: ['sometimes', 'nullable', 'string', 'max:60'],
            label: ['sometimes', 'nullable', 'string', 'max:150'],
            query: ['sometimes', 'nullable', 'string', 'max:120'],
            sort: ['sometimes', 'nullable', Rule.in(SORTS)],
            limit: ['sometimes', 'integer', 'min:1', 'max:200'],
            offset: ['sometimes', 'integer', 'min:0'],
        });

        const query = context.workspace.machines().with('tags').orderBy('name');
        if (filled(data.environment)) query.where('environment', data.environment);
        const given = [...((data.tags as unknown[] | undefined) ?? []), ...(filled(data.group) ? [data.group] : [])].map((tag) => String(tag ?? '').trim()).filter((tag) => tag !== '');
        if (given.map((tag) => tag.toLowerCase()).includes('none')) {
            query.whereDoesntHave('tags');
        } else if (given.length > 0) {
            const ids: number[] = [];
            for (const tag of given) ids.push((await TagRefs.find(context, tag)).id);
            if ((data.match ?? 'any') === 'all') {
                for (const id of ids) query.whereHas('tags', (q) => q.where('tags.id', id));
            } else {
                query.whereHas('tags', (q) => q.whereIn('tags.id', ids));
            }
        }

        const status = (data.status ?? null) as string | null;
        const provider = String(data.provider ?? '').trim().toLowerCase();
        const search = String(data.query ?? '').trim().toLowerCase();
        const machines: Machine[] = [];
        for (const m of await query.get()) {
            if (status !== null && (status === 'maintenance' ? !m.inMaintenance() : Present.connection(m) !== status)) continue;
            if (provider !== '' && String(m.provider ?? '').trim().toLowerCase() !== provider) continue;
            if (filled(data.region) && !(await MachineMetadata.matches(m, 'region', String(data.region)))) continue;
            if (filled(data.tier) && !(await MachineMetadata.matches(m, 'tier', String(data.tier)))) continue;
            if (filled(data.label)) {
                const label = String(data.label);
                const at = label.indexOf('=');
                const key = (at === -1 ? label : label.slice(0, at)).trim().toLowerCase();
                const value = at === -1 ? null : label.slice(at + 1);
                const tags = await m.related<Tag[]>('tags');
                const hit = tags.some((tag) => (value === null ? String(tag.scope() ?? '').toLowerCase() === key : tag.key === Tags.key(key + ':' + value.trim())));
                if (!hit) continue;
            }
            if (search !== '' && ![m.name, m.ip_address, m.provider].some((v) => String(v ?? '').toLowerCase().includes(search))) continue;
            machines.push(m);
        }

        const by = (value: (m: Machine) => number) => (a: Machine, b: Machine) => value(b) - value(a);
        const sort = (data.sort ?? 'name') as string;
        if (sort === 'cpu') machines.sort(by((m) => (m.isReporting() ? (m.cpu_percent ?? -1) : -1)));
        else if (sort === 'memory') machines.sort(by((m) => (m.isReporting() ? (m.memory_used_mb ?? -1) : -1)));
        else if (sort === 'disk') machines.sort(by((m) => (m.isReporting() ? (m.fullestDisk() ?? -1) : -1)));
        else machines.sort((a, b) => natural(a.name.toLowerCase(), b.name.toLowerCase()));

        const total = machines.length;
        const offset = Math.trunc(Number(data.offset ?? 0));
        const page = machines.slice(offset, offset + Math.trunc(Number(data.limit ?? 50)));
        const rows: Record<string, unknown>[] = [];
        for (const m of page) rows.push(await MachineView.row(m, context));

        return { total, count: page.length, offset, more: offset + page.length < total, machines: rows, url: context.url('/machines') };
    }
}
