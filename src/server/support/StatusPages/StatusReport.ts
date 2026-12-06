/**
 * App\Support\StatusPages\StatusReport (app/Support/StatusPages/StatusReport.php): what a
 * machine's status page shows, and the friendly names of its services.
 *
 *   await new StatusReport(page).toArray();             // the page's report
 *   StatusReport.friendlyName('serveros-shop-api-1');   // 'Shop Api'
 *
 * Async where PHP reads relations: allMonitors, monitors, services, toArray, overall,
 * notices, upcoming, incidents. Sections keep PHP's insertion order (a Map); a group named
 * like an integer would be renumbered by PHP's array spread, which isn't mirrored.
 */
import { sql } from 'kysely';
import type { Builder } from '@/server/orm/Builder';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { rtrim, trim } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { Monitor } from '@/server/models/Monitor';
import { MonitorIncident } from '@/server/models/MonitorIncident';
import type { ServiceGroup } from '@/server/models/ServiceGroup';
import { StatusIncident } from '@/server/models/StatusIncident';
import { StatusPage } from '@/server/models/StatusPage';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { strnatcmp } from '@/server/support/Firewall';
import { compareStrings } from '@/server/support/Machines/PackageUpdates';

export interface Uptime {
    percent: number | null;
    days: (number | null)[];
}

export interface Component {
    key: string;
    label: string;
    status: string;
    group: string | null;
    uptime: Uptime | null;
    responseMs?: number | null;
}

export interface Incident {
    label: string;
    startedAt: string;
    resolvedAt: string | null;
    seconds: number;
}

export interface Upcoming {
    startsAt: string;
    endsAt: string;
    reason: string | null;
    machine: string | null;
}

export type Notice = Awaited<ReturnType<StatusIncident['toReport']>>;

export interface Report {
    title: string;
    description: string | null;
    notice: { text: string; kind: string; reason?: string | null; until?: string } | null;
    overall: Overall;
    server: string;
    sections: { name: string | null; components: Component[] }[];
    uptimePercent: number | null;
    days: string[];
    updatedAt: string | null;
    checkedAt: string | null;
    incidents: Incident[] | null;
    upcoming: Upcoming[];
    notices: Notice[];
}

export interface MonitorRow {
    key: string;
    monitor: Monitor;
    label: string;
    status: string;
    section: string | null;
}

export interface ServiceRow {
    key: string;
    name: string;
    label: string;
    status: string;
    group: string | null;
}

type ServiceConfig = Record<string, { shown?: boolean | null; label?: string | null; quiet?: boolean | null; section?: string | null }>;

/** PHP round(): half away from zero, after pre-rounding to 15 significant digits. */
function phpRound(value: number, precision = 0): number {
    const f = 10 ** precision;
    const scaled = Number((value * f).toPrecision(15));
    return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / f;
}

/** PHP is_numeric() for what JSON can hold. */
function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    return typeof value === 'string' && /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value);
}

/** strnatcasecmp(), what ksort(SORT_NATURAL | SORT_FLAG_CASE) orders by. */
function strnatcasecmp(a: string, b: string): number {
    return strnatcmp(a.toLowerCase(), b.toLowerCase());
}

export interface Overall {
    status: string;
    label: string;
}

/** ucwords(): upper-case the first letter of each space-separated word (ASCII, like PHP). */
function ucwords(s: string): string {
    return s.replace(/(^|[ \t\r\n\f\v])([a-z])/g, (_m, gap: string, ch: string) => gap + ch.toUpperCase());
}

export class StatusReport {
    private monitorList: Monitor[] | null = null;

    constructor(private readonly page: StatusPage) {}

    private machine(): Promise<Machine> {
        return this.page.related<Machine>('machine');
    }

    private config(): ServiceConfig {
        return (this.page.services ?? {}) as ServiceConfig;
    }

    async allMonitors(): Promise<Monitor[]> {
        this.monitorList ??= await Monitor.query().where('machine_id', (await this.machine()).id).where('paused', false).orderBy('name').get();

        return this.monitorList;
    }

    async monitors(): Promise<MonitorRow[]> {
        const config = this.config();
        const rows: MonitorRow[] = [];

        for (const monitor of await this.allMonitors()) {
            const key = 'monitor:' + monitor.id;
            if (!(config[key]?.shown ?? this.page.include_new)) continue;
            const status = StatusReport.monitorStatus(monitor);
            if ((config[key]?.quiet ?? false) && status === StatusReport.OPERATIONAL) continue;
            const label = trim(String(config[key]?.label ?? ''));
            const section = trim(String(config[key]?.section ?? ''));
            rows.push({ key, monitor, label: label !== '' ? label : monitor.name, status, section: section !== '' ? section : null });
        }

        return rows;
    }

    async services(): Promise<ServiceRow[]> {
        const machine = await this.machine();
        const config = this.config();
        const groups: Record<string, string> = {};
        for (const group of await machine.related<ServiceGroup[]>('serviceGroups')) {
            for (const key of group.servicesOn(machine.id)) {
                groups[key] ??= group.name;
            }
        }

        const listed = ((machine.inventory as { services?: unknown } | null)?.services ?? []) as unknown;
        const inventory = (Array.isArray(listed) ? listed : Object.values(listed as Record<string, unknown>)).filter(
            (s): s is Record<string, unknown> & { key: string } =>
                s !== null && typeof s === 'object' && typeof (s as { key?: unknown }).key === 'string' && !ServiceLabels.isHidden(machine, s as never),
        );
        const names: Record<string, string> = {};
        for (const s of inventory) names[s.key] = String(s.name ?? s.key);
        const friendly = StatusReport.friendlyNames(names);

        const rows: ServiceRow[] = [];
        for (const service of inventory) {
            const key = service.key;
            const picked = config[key]?.shown ?? null;
            if (!(picked ?? this.page.include_new)) continue;
            if (picked === null && ['stopped', 'paused'].includes(service.status as string) && !this.everRan(key)) continue;

            const status = await this.statusOf(String(service.status ?? ''), key);
            if ((config[key]?.quiet ?? false) && status === StatusReport.OPERATIONAL) continue;
            const label = trim(String(config[key]?.label ?? ''));
            rows.push({ key, name: String(service.name ?? key), label: label !== '' ? label : friendly[key], status, group: groups[key] ?? null });
        }

        return rows;
    }

    async toArray(): Promise<Report> {
        const page = this.page;
        const machine = await this.machine();
        const services = await this.services();
        const days = StatusReport.days();

        let components: Component[] = services.map((service) => ({
            key: service.key,
            label: service.label,
            status: service.status,
            group: service.group,
            uptime: page.show_uptime ? this.uptimeOf(service.key, days) : null,
        }));

        let sections = new Map<string, Component[]>();
        for (const component of components) {
            const name = component.group ?? '';
            sections.set(name, [...(sections.get(name) ?? []), component]);
        }
        sections = new Map(
            [...sections.entries()].sort(([a], [b]) => (a === '') !== (b === '') ? (a === '' ? 1 : -1) : compareStrings(a, b)),
        );

        const monitors = await this.monitors();
        const component = (row: MonitorRow): Component => ({
            key: row.key,
            label: row.label,
            status: row.status,
            group: null,
            responseMs: row.status === StatusReport.OPERATIONAL ? (row.monitor.last_response_ms ?? null) : null,
            uptime: page.show_uptime ? StatusReport.monitorUptime(row.monitor, days) : null,
        });
        const main = monitors.filter((row) => row.section === null);
        let own = new Map<string, Component[]>();
        for (const row of monitors) {
            if (row.section !== null) own.set(row.section, [...(own.get(row.section) ?? []), component(row)]);
        }
        own = new Map([...own.entries()].sort(([a], [b]) => strnatcasecmp(a, b)));
        const monitorComponents = main.map(component);
        if (monitors.length > 0) {
            const lead = new Map<string, Component[]>();
            if (monitorComponents.length > 0) {
                const named = sections.size === 0 && own.size === 0 ? null : main.every((r) => r.monitor.type === 'http') ? 'Websites' : 'Endpoints';
                lead.set(named ?? '', monitorComponents);
            }
            if (sections.has('') && (lead.size > 0 || own.size > 0) && sections.size === 1) {
                sections = new Map([['Services', sections.get('')!]]);
            }
            for (const [name, items] of own) {
                sections.set(name, [...items, ...(sections.get(name) ?? [])]);
            }
            const merged = new Map(lead);
            for (const [name, items] of sections) if (own.has(name)) merged.set(name, items);
            for (const [name, items] of sections) if (!own.has(name)) merged.set(name, items);
            sections = merged;
            components = [...monitorComponents, ...[...own.values()].flat(), ...components];
        }

        const percents = components.map((c) => c.uptime?.percent ?? null).filter((p): p is number => p !== null);

        let notice: Report['notice'] = null;
        if (page.notice !== null && page.notice !== '' && page.notice !== '0') {
            notice = { text: page.notice, kind: page.notice_kind ?? 'info' };
        } else if (machine.inMaintenance() && machine.maintenance_public) {
            const until = machine.maintenance_until as Carbon;
            notice = {
                text: (machine.maintenance_reason ? rtrim(machine.maintenance_reason, '.') + '. ' : 'Planned maintenance. ') + 'Expected to finish by ' + until.format('H:i') + ' UTC.',
                kind: 'maintenance',
                reason: machine.maintenance_reason,
                until: until.toIso8601String(),
            };
        }

        const notices = await StatusReport.notices(StatusIncident.query().where('machine_id', machine.id));
        const overall = StatusReport.withNotices(
            await this.overall(
                services.map((s) => s.status),
                monitors.map((m) => m.status),
            ),
            notices,
        );
        const labels = new Map<number, string>();
        for (const row of monitors) labels.set(row.monitor.id, row.label);

        return {
            title: page.title || machine.name,
            description: page.description,
            notice,
            overall,
            server: machine.isOnline() ? StatusReport.OPERATIONAL : StatusReport.UNKNOWN,
            sections: [...sections.entries()].map(([name, items]) => ({ name: name === '' ? null : name, components: items })),
            uptimePercent: percents.length === 0 ? null : phpRound(percents.reduce((a, b) => a + b, 0) / percents.length, 2),
            days: page.show_uptime ? days : [],
            updatedAt: (machine.inventory_scanned_at ?? machine.last_seen_at)?.toIso8601String() ?? null,
            checkedAt: machine.last_seen_at?.toIso8601String() ?? null,
            incidents: monitors.length === 0 ? null : await StatusReport.incidents(labels),
            upcoming: await StatusReport.upcoming([machine]),
            notices,
        };
    }

    static async notices(query: Builder<StatusIncident>, withMachine = false): Promise<Notice[]> {
        const incidents = await query
            .scope('shown')
            .with('updates', 'machine')
            // orderByRaw() here always appends asc, so the direction goes through orderBy().
            .orderBy(sql`resolved_at is null`, 'desc')
            .latest('started_at')
            .limit(10)
            .get();

        return Promise.all(incidents.map((incident) => incident.toReport(withMachine)));
    }

    static async upcoming(machines: Machine[]): Promise<Upcoming[]> {
        const names = new Map<number, string>(machines.map((m) => [m.id, m.name]));
        const windows = await MaintenanceWindow.query()
            .whereIn('machine_id', [...names.keys()])
            .where('public', true)
            .scope('upcoming')
            .limit(10)
            .get();

        return windows.map((w) => ({
            startsAt: w.starts_at.toIso8601String(),
            endsAt: w.ends_at.toIso8601String(),
            reason: w.reason,
            machine: machines.length > 1 ? (names.get(w.machine_id) ?? null) : null,
        }));
    }

    /** `labels`: monitor id to the label it shows under. */
    static async incidents(labels: Map<number, string>): Promise<Incident[]> {
        const incidents = await MonitorIncident.query()
            .whereIn('monitor_id', [...labels.keys()])
            .where((q: Builder<MonitorIncident>) => q.whereNull('resolved_at').orWhere('started_at', '>=', now().subDays(StatusReport.INCIDENT_DAYS)))
            .latest('started_at')
            .limit(20)
            .get();

        return incidents.map((incident) => ({
            label: labels.get(incident.monitor_id) as string,
            startedAt: incident.started_at.toIso8601String(),
            resolvedAt: incident.resolved_at?.toIso8601String() ?? null,
            seconds: Math.trunc(incident.started_at.diffInSeconds(incident.resolved_at ?? now())),
        }));
    }

    static monitorUptime(monitor: Monitor, days: string[]): Uptime {
        const byDay = new Map(monitor.days(StatusPage.UPTIME_DAYS).map((d) => [d.day, d.percent]));

        return {
            percent: monitor.uptime(StatusPage.UPTIME_DAYS),
            days: days.map((day) => byDay.get(day) ?? null),
        };
    }

    async overall(statuses: string[], monitors: string[] = []): Promise<Overall> {
        monitors = monitors.filter((s) => s !== StatusReport.UNKNOWN);

        const machine = await this.machine();
        if (machine.inMaintenance() && machine.maintenance_public) {
            const troubled = !machine.isOnline() || [...statuses, ...monitors].some((s) => s !== StatusReport.OPERATIONAL);
            if (troubled) {
                return { status: StatusReport.DEGRADED, label: 'Under maintenance' };
            }
        }

        if (!machine.isOnline()) {
            if (monitors.length === 0) {
                return { status: StatusReport.UNKNOWN, label: 'Status unknown: the server isn’t reporting' };
            }
            statuses = [];
        }
        statuses = [...statuses, ...monitors];

        const down = statuses.filter((s) => s === StatusReport.DOWN).length;
        const degraded = statuses.filter((s) => s === StatusReport.DEGRADED).length;

        if (statuses.length === 0) return { status: StatusReport.OPERATIONAL, label: 'All systems operational' };
        if (down === statuses.length) return { status: StatusReport.DOWN, label: 'Major outage' };
        if (down > 0) return { status: StatusReport.DOWN, label: 'Partial outage' };
        if (degraded > 0) return { status: StatusReport.DEGRADED, label: 'Degraded performance' };

        return { status: StatusReport.OPERATIONAL, label: 'All systems operational' };
    }

    private everRan(key: string): boolean {
        for (const day of Object.values(this.page.uptime ?? {})) {
            const services = (day?.services ?? {}) as Record<string, [number, number] | undefined>;
            if ((services[key]?.[0] ?? 0) > 0) return true;
        }

        return false;
    }

    private async statusOf(status: string, key: string | null = null): Promise<string> {
        const machine = await this.machine();
        if (!machine.isOnline()) {
            return StatusReport.UNKNOWN;
        }

        const alertState = (machine.alert_state ?? {}) as { services?: { looping?: Record<string, unknown> } };
        const looping = key !== null && alertState.services?.looping?.[key] != null;
        const reported = key === null ? null : (machine.service_stats?.[key]?.at ?? null);
        if (looping) {
            return StatusReport.DEGRADED;
        }
        if (isNumeric(reported) && Math.trunc(Number(reported)) >= now().getTimestamp() - StatusReport.FRESH_SECONDS) {
            return StatusReport.OPERATIONAL;
        }

        switch (status) {
            case 'running':
                return StatusReport.OPERATIONAL;
            case 'restarting':
            case 'degraded':
                return StatusReport.DEGRADED;
            default:
                return StatusReport.DOWN;
        }
    }

    static days(): string[] {
        const today = now().startOfDay();
        const out: string[] = [];
        for (let ago = StatusPage.UPTIME_DAYS - 1; ago >= 0; ago--) out.push(today.copy().subDays(ago).toDateString());

        return out;
    }

    private uptimeOf(key: string, days: string[]): Uptime {
        const uptime = (this.page.uptime ?? {}) as Record<string, { batches?: number; services?: Record<string, [number, number]> } | undefined>;
        const values: (number | null)[] = [];
        let seen = 0;
        let expected = 0;
        let known = false;

        for (const day of days) {
            const record = uptime[day] ?? null;
            const batches = Math.trunc(Number(record?.batches ?? 0));
            const entry = record?.services?.[key] ?? null;

            if (batches === 0 || (!known && entry === null)) {
                values.push(null);
                continue;
            }

            const [hits, first] = entry ?? [0, 1];
            const possible = known ? batches : Math.max(1, batches - first + 1);
            known = true;

            values.push(phpRound(Math.min(1, hits / possible) * 100, 2));
            seen += hits;
            expected += possible;
        }

        return { percent: expected === 0 ? null : phpRound(Math.min(1, seen / expected) * 100, 2), days: values };
    }

    static readonly OPERATIONAL = 'operational';

    static readonly DEGRADED = 'degraded';

    static readonly DOWN = 'down';

    static readonly UNKNOWN = 'unknown';

    static readonly INCIDENT_DAYS = 14;

    static readonly FRESH_SECONDS = 180;

    static monitorStatus(monitor: { status: string | null }): string {
        switch (monitor.status) {
            case 'up':
                return StatusReport.OPERATIONAL;
            case 'down':
                return StatusReport.DOWN;
            default:
                return StatusReport.UNKNOWN;
        }
    }

    static withNotices(overall: Overall, notices: { resolvedAt: string | null; impact: string }[]): Overall {
        const rank: Record<string, number> = { 'All systems operational': 0, 'Degraded performance': 1, 'Partial outage': 2, 'Major outage': 3 };
        for (const notice of notices) {
            if (notice.resolvedAt !== null) continue;
            const said =
                notice.impact === 'major'
                    ? { status: StatusReport.DOWN, label: 'Major outage' }
                    : notice.impact === 'partial'
                      ? { status: StatusReport.DOWN, label: 'Partial outage' }
                      : { status: StatusReport.DEGRADED, label: 'Degraded performance' };
            if (rank[said.label] > (rank[overall.label] ?? 0)) overall = said;
        }

        return overall;
    }

    static friendlyName(name: string): string {
        name = AppReleases.parse(name)?.app ?? name;
        name = name.replace(/^serveros-/, '');
        name = name.replace(/\.service(?=\n?$)/, '');
        name = name.replace(/-\d+(?=\n?$)/, '');

        const parts = name.split('-');
        if (parts.length > 1 && parts.slice(0, -1).includes(parts[parts.length - 1])) {
            parts.pop();
        }

        return ucwords(parts.join('-').replace(/[-_]/g, ' '));
    }

    static friendlyNames(names: Record<string, string>): Record<string, string> {
        const friendly = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, StatusReport.friendlyName(name)]));
        const counts = new Map<string, number>();
        for (const label of Object.values(friendly)) counts.set(label, (counts.get(label) ?? 0) + 1);
        for (const [key, label] of Object.entries(friendly)) {
            const name = names[key].replace(/\.service(?=\n?$)/, '');
            const match = /-(\d+)(?=\n?$)/.exec(name);
            if ((counts.get(label) ?? 0) > 1 && match !== null) {
                friendly[key] = `${label} ${match[1]}`;
            }
        }

        return friendly;
    }
}
