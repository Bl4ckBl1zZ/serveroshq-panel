/** App\Mcp\Tools\Workspace\Search (search): find machines, services, monitors and workflows by text. */
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { Workflow } from '@/server/models/Workflow';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { friendlyName, type McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema } from '../../Schema';
import { Tool } from '../../Tool';
import { Rules } from './Rules';

type Service = Record<string, unknown>;

export class Search extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workspace\\Search';
    static readonly KINDS = ['machines', 'services', 'monitors', 'workflows'];
    static readonly DEFAULT_LIMIT = 5;
    static readonly MAX_LIMIT = 25;

    name(): string {
        return 'search';
    }

    title(): string {
        return 'Search the workspace';
    }

    description(): string {
        return (
            'Find machines, services, monitors and workflows by text, like ⌘K search in the dashboard. Matching is a case-insensitive “contains”: machines by name or IP address; services by their container or unit name or the name ⌘K shows for them (`shownAs`: a label someone gave it, otherwise a tidied name like “Umami” for serveros-umami-umami-1); monitors by name, URL or host; workflows by name. ' +
            'Returns up to `limit` of each kind (default 5) with the ids and keys other tools take (machine id, service key and its machine id, monitor id, workflow id), its status, and its dashboard URL; `more` says which kinds had more matches than shown. Use it to turn a name the person mentions into an id or key for the machine, service, monitor and workflow tools.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object(
            {
                query: Schema.string('The text to look for, like “postgres”, “shop” or part of an IP address.', null, 100),
                limit: Schema.integer('How many of each kind to return (default 5).', 1, Search.MAX_LIMIT),
                kinds: Schema.array(Schema.string('A kind of thing.', Search.KINDS), 'Only look for these kinds (default: all of them).', Search.KINDS.length),
            },
            ['query'],
        );
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            Rules.given(args),
            {
                query: ['required', 'string', 'max:100'],
                limit: ['nullable', 'integer', 'min:1', `max:${Search.MAX_LIMIT}`],
                kinds: ['nullable', 'array', `max:${Search.KINDS.length}`],
                'kinds.*': ['string', 'in:' + Search.KINDS.join(',')],
            },
            { 'query.required': 'Say what to look for: query can’t be blank.' },
        );

        const q = String(data.query).trim().toLowerCase();
        const limit = Math.trunc(Number(data.limit ?? Search.DEFAULT_LIMIT));
        const asked = (data.kinds ?? []) as string[];
        const kinds = asked.length > 0 ? asked : Search.KINDS;
        const workspace = context.workspace;

        const machines = kinds.includes('machines') || kinds.includes('services') ? await workspace.machines().orderBy('name').get() : [];

        const found: Record<string, unknown[]> = {};
        const more: string[] = [];
        const take = async <T>(kind: string, items: T[], present: (item: T) => unknown): Promise<void> => {
            const list: unknown[] = [];
            for (const item of items) {
                if (list.length === limit) {
                    more.push(kind);
                    break;
                }
                list.push(await present(item));
            }
            found[kind] = list;
        };

        if (kinds.includes('machines')) {
            await take(
                'machines',
                machines.filter((m) => m.name.toLowerCase().includes(q) || String(m.ip_address ?? '').includes(q)),
                (m: Machine) => ({
                    id: m.id,
                    name: m.name,
                    ip: m.ip_address,
                    environment: m.environment,
                    status: Present.connection(m),
                    url: context.url(`/machines/${m.id}`),
                }),
            );
        }

        if (kinds.includes('services')) {
            await take('services', await this.services(machines, q), async ([machine, service, shownAs]: [Machine, Service, string]) => {
                const presented = Present.service(machine, await context.describeService(machine, service), context);
                const picked = Object.fromEntries(['key', 'machine', 'name', 'foundAs', 'label', 'app', 'kind', 'status'].map((k) => [k, presented[k]]));
                return { ...picked, shownAs, url: presented.url };
            });
        }

        if (kinds.includes('monitors')) {
            const monitors = (await workspace.monitors().with('machine').orderBy('name').get()).filter((m) => this.contains(q, m.name, m.url, m.host));
            await take('monitors', monitors, async (m: Monitor) => ({
                id: m.id,
                name: m.name,
                type: m.type,
                target: m.target(),
                status: m.paused ? 'paused' : m.status,
                muted: !m.paused && (await m.muted()),
                machineId: m.machine_id,
                url: context.url(`/monitors/${m.id}`),
            }));
        }

        if (kinds.includes('workflows')) {
            const workflows = (await workspace.workflows().orderBy('name').get()).filter((w) => this.contains(q, w.name));
            await take('workflows', workflows, (w: Workflow) => ({
                id: w.id,
                name: w.name,
                enabled: w.enabled,
                trigger: w.trigger,
                lastRunAt: w.last_run_at?.toIso8601String() ?? null,
                url: context.url(`/workflows/${w.id}`),
            }));
        }

        return {
            query: q,
            ...found,
            more,
            total: Object.values(found).reduce((sum, list) => sum + list.length, 0),
        };
    }

    private contains(q: string, ...texts: (string | null | undefined)[]): boolean {
        return texts.some((text) => text != null && text.toLowerCase().includes(q));
    }

    private async services(machines: Machine[], q: string): Promise<[Machine, Service, string][]> {
        const out: [Machine, Service, string][] = [];
        for (const machine of machines) {
            for (const service of await AppReleases.visible(machine)) {
                const name = String(service.name ?? '');
                if (name === '' || typeof service.key !== 'string') continue;
                const label = String(service.label ?? friendlyName(String(service.app ?? name)));
                if (name.toLowerCase().includes(q) || label.toLowerCase().includes(q)) out.push([machine, service, label]);
            }
        }
        return out;
    }
}
