/** App\Mcp\Tools\Service\ListServices (list_services): the Services page, as data. */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { ServiceGroup } from '@/server/models/ServiceGroup';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;
type Row = { machine: Machine; service: Bag; group: ServiceGroup | null };

const SORTS = ['cpu', 'memory', 'uptime', 'name'];

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

export class ListServices extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\ListServices';
    protected readonly toolName = 'list_services';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            machine: ['sometimes', ServiceWork.reference()],
            status: ['sometimes', 'string', 'max:40'],
            kind: ['sometimes', 'string', 'max:60'],
            managed: ['sometimes', 'boolean'],
            container: ['sometimes', 'boolean'],
            hidden: ['sometimes', 'boolean'],
            group: ['sometimes', ServiceWork.reference()],
            query: ['sometimes', 'string', 'max:200'],
            sort: ['sometimes', 'string', `in:${SORTS.join(',')}`],
            limit: ['sometimes', 'integer', 'min:1', 'max:200'],
            offset: ['sometimes', 'integer', 'min:0'],
        } as never);
        const machines = data.machine !== undefined ? [await context.machine(data.machine)] : await context.workspace.machines().orderBy('name').get();
        const groups = new Map<number, ServiceGroup[]>();
        for (const m of machines) groups.set(m.id, await ServiceGroups.of(m));
        const wantedGroups = data.group !== undefined ? await this.groups(machines, groups, String(data.group)) : null;

        const all: Row[] = [];
        for (const machine of machines) {
            for (const raw of await context.services(machine)) {
                const service = await context.describeService(machine, raw);
                all.push({ machine, service, group: ServiceGroups.containing(groups.get(machine.id) ?? [], service) });
            }
        }

        const needle = phpTrim(String(data.query ?? '')).toLowerCase();
        let matching = all.filter((row) => {
            const service = row.service;
            if (data.kind !== undefined && String(service.kind ?? '').toLowerCase() !== phpTrim(String(data.kind)).toLowerCase()) return false;
            if (data.managed !== undefined && service.managed !== bool(data.managed)) return false;
            if (data.container !== undefined && service.container !== bool(data.container)) return false;
            if (wantedGroups !== null && (row.group === null || !wantedGroups.includes(row.group.id))) return false;
            if (needle !== '') {
                const details = (service.details ?? {}) as Bag;
                const ports = Array.isArray(service.ports) ? service.ports : Object.values((service.ports ?? {}) as Bag);
                const haystack = [
                    service.display, service.name ?? '', service.label ?? '', service.key, service.kind ?? '', service.manager ?? '',
                    details.image ?? '', ports.map((p) => String(p)).join(' '), row.machine.name,
                ].map((v) => (v === null ? '' : String(v))).join(' ').toLowerCase();
                if (!haystack.includes(needle)) return false;
            }

            return true;
        });

        const wantHidden = bool(data.hidden ?? false);
        const hidden = matching.filter((row) => Boolean(row.service.hidden ?? false)).length;
        matching = matching.filter((row) => Boolean(row.service.hidden ?? false) === wantHidden);
        const counts: Record<string, number> = { running: 0, stopped: 0, problems: 0 };
        for (const row of matching) counts[ListServices.statusGroup(row.service)]++;

        if (data.status !== undefined && phpTrim(String(data.status)) !== '') {
            const status = phpTrim(String(data.status)).toLowerCase();
            matching = matching.filter((row) => (['running', 'stopped', 'problems'].includes(status)
                ? ListServices.statusGroup(row.service) === status
                : String(row.service.status ?? '').toLowerCase() === status));
        }

        const sorted = this.sort(matching, String(data.sort ?? 'cpu'));
        const offset = data.offset === undefined ? 0 : Math.trunc(Number(data.offset));
        const limit = data.limit === undefined ? 50 : Math.trunc(Number(data.limit));
        const page = sorted.slice(offset, offset + limit);

        return {
            total: sorted.length,
            offset,
            limit,
            counts,
            hidden,
            services: page.map((row) => ServiceView.row(context, row.machine, row.service, row.group)),
            stale: machines.filter((m) => m.inventory === null || m.inventory === undefined || Present.connection(m) !== 'online').map((m) => {
                const scanned = (m.inventory as Bag | null)?.scanned_at;
                return {
                    machine: { id: m.id, name: m.name },
                    status: Present.connection(m),
                    lastScannedAt: typeof scanned === 'number' && Number.isInteger(scanned) ? Carbon.createFromTimestamp(scanned).toIso8601String() : null,
                };
            }),
            url: context.url('/services'),
        };
    }

    static statusGroup(service: Bag): string {
        const status = service.status ?? null;
        if (status === 'running') return 'running';
        if (status === 'failed' || status === 'restarting') return 'problems';
        return 'stopped';
    }

    private async groups(machines: Machine[], groups: Map<number, ServiceGroup[]>, reference: string): Promise<number[]> {
        if (machines.length === 1) return [(await ServiceGroups.find(machines[0], reference)).id];
        const ref = phpTrim(reference);
        const ids = [...groups.values()].flat()
            .filter((g) => (/^\d+$/.test(ref) && g.id === Number(ref)) || g.name.toLowerCase() === ref.toLowerCase())
            .map((g) => g.id);
        if (ids.length === 0) throw new ToolError(`No service group “${ref}” on any machine. list_service_groups shows a machine’s groups.`);

        return ids;
    }

    /** Collection::sortBy / sortByDesc: stable, PHP's <=> on the keys. */
    private sort(rows: Row[], sort: string): Row[] {
        if (sort === 'name') {
            const key = (row: Row) => `${String(row.service.display).toLowerCase()} ${row.machine.name}`;
            return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
        }
        const at = now().getTimestamp();
        const value = (row: Row): number => {
            const stat = row.machine.serviceStatsNow()[String(row.service.key)] ?? null;
            if (sort === 'memory') return Number(stat?.memUsed ?? -1);
            if (sort === 'uptime') return stat !== null && stat.startedAt !== undefined && stat.startedAt !== null && stat.startedAt !== 0 ? at - Number(stat.startedAt) : -1;
            return Number(stat?.cpu ?? -1);
        };

        return [...rows].sort((a, b) => value(b) - value(a));
    }
}
