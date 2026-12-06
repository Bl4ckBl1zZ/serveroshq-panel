/**
 * App\Mcp\Tools\StatusPage\StatusPages: what the status page tools share. The machine's page
 * (or the draft it starts from), the fleet page, their settings as the tools show them, the
 * rows for services, monitors and sections, the visitor preview, finding a service or monitor
 * by reference, and checking and saving a machine's page as its settings tab does.
 *
 * Async where PHP reads relations or the database.
 */
import { sql } from 'kysely';
import { route } from '@/server/http/router';
import { config as appConfig } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Rule, Validator } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { ServiceGroup } from '@/server/models/ServiceGroup';
import { StatusPage } from '@/server/models/StatusPage';
import type { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Storage } from '@/server/storage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { type Report, StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';

type Row = Record<string, unknown>;
type Fail = (message: string) => unknown;

export interface Entry {
    shown: boolean;
    label: string | null;
    quiet?: boolean;
    section?: string;
}

export type Config = Record<string, Entry>;

const RANK: Record<string, number> = {
    [StatusReport.OPERATIONAL]: 0,
    [StatusReport.UNKNOWN]: 1,
    [StatusReport.DEGRADED]: 2,
    [StatusReport.DOWN]: 3,
};

/** PHP trim(). */
export const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** Laravel's filled() for what a tool is given. */
export const filled = (value: unknown): boolean => {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return phpTrim(value) !== '';
    if (Array.isArray(value)) return value.length > 0;

    return true;
};

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The values of a PHP array that came back as a JSON list or object. */
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);

/** PHP's strict `!==` on what a snapshot holds (scalars, lists and string-keyed arrays). */
export const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

export const StatusPages = {
    MESSAGES: {
        'slug.regex': 'Use lowercase letters, numbers and single dashes.',
        'slug.unique': 'That address is taken.',
    } as Record<string, string>,

    reference(): (attribute: string, value: unknown, fail: Fail) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && value.trim() !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    },

    async machinePage(context: McpContext, machine: Machine): Promise<StatusPage> {
        machine.setRelation('workspace', context.workspace);
        await machine.load('statusPage', 'serviceGroups');

        const page = (await machine.related<StatusPage | null>('statusPage')) ?? (await StatusPage.draftFor(machine));
        page.setRelation('machine', machine);

        return page;
    },

    async fleetPage(context: McpContext): Promise<WorkspaceStatusPage> {
        const workspace = context.workspace;
        let page = await WorkspaceStatusPage.query().where('workspace_id', workspace.id).first();

        if (page === null) {
            const base = Str.slug(workspace.name) || 'status';
            let slug = base;
            while ((await WorkspaceStatusPage.query().where('slug', slug).exists()) || (await StatusPage.query().where('slug', slug).exists())) {
                slug = base + '-' + Str.lower(Str.random(4));
            }
            page = new WorkspaceStatusPage({ slug, enabled: false, public: true, show_uptime: true });
        }
        page.setRelation('workspace', workspace);

        return page;
    },

    addresses(slug: string): { url: string; badgeUrl: string; jsonUrl: string; feedUrl: string } {
        const main = String(appConfig('app.url') ?? '').replace(/\/+$/, '');

        return {
            url: main + route('status.show', slug, false),
            badgeUrl: main + route('status.badge', slug, false),
            jsonUrl: main + route('status.json', slug, false),
            feedUrl: main + route('status.feed', slug, false),
        };
    },

    async subscribers(page: StatusPage | WorkspaceStatusPage): Promise<number> {
        return page.exists ? await page.subscribers().whereNotNull('confirmed_at').count() : 0;
    },

    async settings(page: StatusPage): Promise<Row> {
        return {
            exists: page.exists,
            enabled: Boolean(page.enabled),
            live: page.exists && (await page.live()),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            notice: page.notice ?? null,
            noticeKind: page.notice ? (page.notice_kind ?? 'info') : null,
            includeNew: Boolean(page.include_new),
            showUptime: Boolean(page.show_uptime),
            subscribers: await StatusPages.subscribers(page),
            ...StatusPages.addresses(page.slug),
        };
    },

    async fleetSettings(page: WorkspaceStatusPage): Promise<Row> {
        const tags = page.tags as number[] | null | undefined;
        const workspace = await page.related<Workspace>('workspace');

        return {
            exists: page.exists,
            enabled: Boolean(page.enabled),
            live: page.exists && (await page.live()),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            notice: page.notice ?? null,
            noticeKind: page.notice ? (page.notice_kind ?? 'info') : null,
            showUptime: Boolean(page.show_uptime),
            subscribers: await StatusPages.subscribers(page),
            everyMachine: page.machines === null || page.machines === undefined,
            machines: page.machines ?? null,
            tags: tags === null || tags === undefined ? [] : ((await workspace.tags().whereIn('id', tags).pluck('name')) as string[]),
            newMachines: page.new_machines ?? 'machine',
            layout: page.layout ?? null,
            monitors: page.monitors ?? [],
            ...StatusPages.addresses(page.slug),
        };
    },

    inventory(machine: Machine): (Row & { key: string })[] {
        return valuesOf((machine.inventory as Row | null)?.services).filter((s): s is Row & { key: string } => isRow(s) && typeof s.key === 'string');
    },

    async sectionOf(machine: Machine): Promise<Record<string, { id: number; name: string }>> {
        const sections: Record<string, { id: number; name: string }> = {};
        for (const group of await machine.related<ServiceGroup[]>('serviceGroups')) {
            for (const key of group.servicesOn(machine.id)) {
                sections[key] ??= { id: group.id, name: group.name };
            }
        }

        return sections;
    },

    async serviceRows(page: StatusPage): Promise<Row[]> {
        const machine = await page.related<Machine>('machine');
        const config = (page.services ?? {}) as Record<string, Row>;
        const sections = await StatusPages.sectionOf(machine);
        const live = await AppReleases.live(machine);

        const rows: Row[] = [];
        for (const service of StatusPages.inventory(machine)) {
            const key = service.key;
            const name = String(service.name ?? key);
            const release = AppReleases.parse(name);
            const details = isRow(service.details) ? service.details : {};

            rows.push({
                key,
                name,
                panelName: ServiceLabels.display(machine, service),
                app: release !== null && release.app in live ? release.app : null,
                retired: await AppReleases.retired(machine, service),
                kind: service.kind ?? 'other',
                image: details.image ?? null,
                status: service.status ?? 'unknown',
                shown: Boolean(config[key]?.shown ?? page.include_new),
                label: config[key]?.label ?? null,
                suggested: StatusReport.friendlyName(name),
                section: sections[key]?.name ?? null,
            });
        }

        return rows;
    },

    async monitorRows(page: StatusPage, report: StatusReport): Promise<Row[]> {
        const config = (page.services ?? {}) as Record<string, Row>;

        return (await report.allMonitors()).map((monitor) => {
            const key = 'monitor:' + monitor.id;

            return {
                key,
                id: monitor.id,
                name: monitor.name,
                type: monitor.type,
                target: monitor.target(),
                status: monitor.status,
                shown: Boolean(config[key]?.shown ?? page.include_new),
                label: config[key]?.label ?? null,
                section: config[key]?.section ?? null,
            };
        });
    },

    async groups(machine: Machine, report: StatusReport): Promise<Row[]> {
        const sections = await StatusPages.sectionOf(machine);
        const shown = (await report.services()).map((s) => s.key);
        // The workspace's groups that hold services on this machine, each with only those.
        const groups = [...(await machine.related<ServiceGroup[]>('serviceGroups'))]
            .filter((group) => group.servicesOn(machine.id).length > 0)
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

        return groups.map((group) => ({
            id: group.id,
            name: group.name,
            services: group.servicesOn(machine.id),
            onPage: shown.filter((key) => (sections[key]?.id ?? null) === group.id),
            iconUrl: group.icon_path === null || group.icon_path === undefined ? null : Storage.disk('public').url(group.icon_path),
        }));
    },

    preview(report: Report, days = false): Row {
        const sections = report.sections ?? [];
        const folds = sections.length > 2 && sections.reduce((sum, s) => sum + s.components.length, 0) > 8;

        const preview: Row = {
            title: report.title,
            description: report.description,
            notice: report.notice,
            overall: report.overall,
            server: report.server,
            uptimePercent: report.uptimePercent,
            sectionsFold: folds,
            sections: sections.map((section) => {
                const worst = StatusPages.worst(section.components.map((c) => c.status));

                return {
                    name: section.name,
                    status: worst,
                    startsFolded: folds && worst === StatusReport.OPERATIONAL,
                    components: section.components.map((c) =>
                        Object.fromEntries(
                            Object.entries({
                                key: c.key,
                                label: c.label,
                                status: c.status,
                                uptimePercent: c.uptime?.percent ?? null,
                                responseMs: c.responseMs ?? null,
                                uptimeDays: days ? (c.uptime?.days ?? null) : null,
                            }).filter(([, v]) => v !== null),
                        ),
                    ),
                };
            }),
            incidents: report.incidents,
            updatedAt: report.updatedAt,
            checkedAt: report.checkedAt,
        };
        if (days) {
            preview.days = report.days;
        }

        return preview;
    },

    worst(statuses: string[]): string {
        return statuses.reduce((acc, s) => ((RANK[s] ?? 0) > RANK[acc] ? s : acc), StatusReport.OPERATIONAL);
    },

    async resolve(context: McpContext, machine: Machine, reference: string): Promise<{ key: string; monitor: boolean; name: string; aliases: string[] }> {
        reference = phpTrim(reference);

        if (reference.toLowerCase().startsWith('monitor:')) {
            const which = phpTrim(reference.slice(8));
            const monitors = () => Monitor.query().where('machine_id', machine.id).where('workspace_id', context.workspace.id);
            let monitor = /^\d+$/.test(which) ? ((await monitors().find(Number(which))) as Monitor | null) : null;
            if (monitor === null && which !== '') {
                const named = (await monitors()
                    .whereRaw(sql`lower(name) = ${which.toLowerCase()}`)
                    .get()) as Monitor[];
                if (named.length > 1) {
                    throw new ToolError(`Several monitors on ${machine.name} are called “${which}”: ` + named.map((m) => 'monitor:' + m.id).join(', ') + '. Use the id.');
                }
                monitor = named[0] ?? null;
            }
            if (monitor === null) {
                throw new ToolError(`No monitor “${reference}” on ${machine.name}. get_status_page lists its monitors (keys like monitor:12).`);
            }

            return { key: 'monitor:' + monitor.id, monitor: true, name: monitor.name, aliases: [] };
        }

        const service: Row = StatusPages.inventory(machine).find((s) => s.key === reference) ?? (await context.service(machine, reference));
        const key = String(service.key);
        const release = AppReleases.parse((service.name as string | null | undefined) ?? null);
        const app = release !== null && release.app in (await AppReleases.live(machine)) && !(await AppReleases.retired(machine, service)) ? release.app : null;

        return {
            key,
            monitor: false,
            name: String(service.name ?? key),
            aliases: app !== null ? ['app:' + app] : [],
        };
    },

    async config(page: StatusPage, includeNew: boolean | null = null): Promise<Config> {
        const machine = await page.related<Machine>('machine');
        const monitorIds = (await Monitor.query().where('machine_id', machine.id).pluck('id')) as number[];
        const current = [...StatusPages.inventory(machine).map((s) => s.key), ...monitorIds.map((id) => 'monitor:' + id)];

        let config: Config = {};
        for (const [key, entry] of Object.entries((page.services ?? {}) as Record<string, Row>)) {
            if (isRow(entry) && entry.shown !== undefined && entry.shown !== null) {
                config[key] = { shown: Boolean(entry.shown), label: (entry.label as string | null | undefined) ?? null };
                if (entry.quiet ?? false) {
                    config[key].quiet = true;
                }
                if (filled(entry.section ?? null)) {
                    config[key].section = String(entry.section);
                }
            }
        }
        if (((machine.inventory as Row | null)?.complete ?? false) === true) {
            config = Object.fromEntries(Object.entries(config).filter(([key]) => current.includes(key)));
        }
        if (includeNew !== null && includeNew !== Boolean(page.include_new)) {
            for (const key of current) {
                config[key] ??= { shown: Boolean(page.include_new), label: null };
            }
        }

        return config;
    },

    async validateMachinePage(workspace: Workspace, page: StatusPage, payload: Row): Promise<Row> {
        const unique = Rule.unique('status_pages', 'slug');
        if (page.exists) unique.ignore(page.id);
        const validator = Validator.make(
            payload,
            {
                enabled: ['required', 'boolean'],
                public: ['required', 'boolean'],
                slug: ['required', 'string', 'min:3', 'max:60', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', unique, Rule.unique('workspace_status_pages', 'slug')],
                title: ['nullable', 'string', 'max:80'],
                description: ['nullable', 'string', 'max:280'],
                include_new: ['required', 'boolean'],
                show_uptime: ['required', 'boolean'],
                notice: ['nullable', 'string', 'max:500'],
                notice_kind: ['nullable', Rule.in([...StatusPage.NOTICE_KINDS])],
                services: ['present', 'array', 'list', 'max:500'],
                'services.*.key': ['required', 'string', 'max:300'],
                'services.*.shown': ['required', 'boolean'],
                'services.*.label': ['nullable', 'string', 'max:60'],
                'services.*.quiet': ['sometimes', 'boolean'],
                'services.*.section': ['sometimes', 'nullable', 'string', 'max:60'],
            } as never,
            StatusPages.MESSAGES,
        );
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }
        const data = (await validator.validated()) as Row;

        if (data.enabled && !workspace.hasStatusPages()) {
            throw new ToolError(
                'Status pages aren’t included in this workspace’s plan. Choose a plan that includes them to turn one on.' + (page.enabled ? ' (This page is still switched on from before: set enabled to false to switch it off.)' : ''),
            );
        }

        return data;
    },

    async saveMachinePage(context: McpContext, machine: Machine, page: StatusPage, data: Row): Promise<{ created: boolean; changed: string[] }> {
        const stored = (page.services ?? {}) as Record<string, Row>;
        const services: Record<string, Row> = {};
        for (const raw of valuesOf(data.services)) {
            const service = raw as Row;
            const key = String(service.key);
            const label = phpTrim(String(service.label ?? ''));
            services[key] = { shown: Boolean(service.shown), label: label === '' ? null : label };
            if (service.shown && (service.quiet ?? false)) {
                services[key].quiet = true;
            }
            const section = phpTrim(String((Object.hasOwn(service, 'section') ? service.section : isRow(stored[key]) ? stored[key].section : null) ?? ''));
            if (section !== '' && key.startsWith('monitor:')) {
                services[key].section = section;
            }
        }

        const before = StatusPages.snapshot(page);
        page.fill({
            enabled: Boolean(data.enabled),
            public: Boolean(data.public),
            slug: data.slug,
            title: filled(data.title ?? null) ? phpTrim(String(data.title)) : null,
            description: filled(data.description ?? null) ? phpTrim(String(data.description)) : null,
            include_new: Boolean(data.include_new),
            show_uptime: Boolean(data.show_uptime),
            notice: filled(data.notice ?? null) ? phpTrim(String(data.notice)) : null,
            notice_kind: filled(data.notice ?? null) ? (data.notice_kind ?? 'info') : null,
            services,
        });
        page.machine_id = machine.id;

        const after = StatusPages.snapshot(page);
        const changed = Object.keys(after).filter((field) => differs(after[field], before[field]));
        const created = !page.exists;
        if (!created && changed.length === 0) {
            AuditContext.nothingChanged();

            return { created: false, changed: [] };
        }

        const wasLive = Boolean(page.getOriginal('enabled'));
        await page.save();
        const action = page.enabled && !wasLive ? 'status_page.publish' : !page.enabled && wasLive ? 'status_page.unpublish' : 'status_page.update';
        await context.record(action, page.title || machine.name, machine);

        return { created, changed };
    },

    snapshot(page: StatusPage): Row {
        const entries = (page.services ?? {}) as Record<string, Row>;
        const services: Record<string, Row> = {};
        for (const key of Object.keys(entries).sort()) {
            const entry = entries[key];
            services[key] = { shown: Boolean(entry?.shown ?? false), label: entry?.label ?? null, quiet: Boolean(entry?.quiet ?? false), section: entry?.section ?? null };
        }

        return {
            enabled: Boolean(page.enabled),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            include_new: Boolean(page.include_new),
            show_uptime: Boolean(page.show_uptime),
            notice: page.notice ?? null,
            notice_kind: page.notice ? (page.notice_kind ?? null) : null,
            services,
        };
    },

    payload(page: StatusPage, changes: Row, config: Config): Row {
        return {
            enabled: Boolean(page.enabled),
            public: Boolean(page.public),
            slug: page.slug,
            title: page.title ?? null,
            description: page.description ?? null,
            include_new: Boolean(page.include_new),
            show_uptime: Boolean(page.show_uptime),
            notice: page.notice ?? null,
            notice_kind: page.notice_kind ?? null,
            ...changes,
            services: Object.entries(config).map(([key, entry]) => ({ key, shown: entry.shown, label: entry.label, quiet: entry.quiet ?? false, section: entry.section ?? null })),
        };
    },

    /** Tags::find, as the fleet tool names a tag. */
    async tag(context: McpContext, reference: string): Promise<number> {
        const { Tags } = await import('@/server/support/Tags/Tags');
        const tag = (await Tags.find(context.workspace, reference)) as Tag | null;
        if (tag === null) {
            throw new ToolError(`No tag “${reference}” here. list_tags shows them.`);
        }

        return tag.id;
    },
};
