/**
 * App\Support\StatusPages\FleetStatusReport (app/Support/StatusPages/FleetStatusReport.php):
 * the workspace's fleet status page, built from each covered machine's StatusReport plus
 * the monitors that belong to no machine.
 *
 *   await new FleetStatusReport(page).toArray();
 */
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { StatusIncident } from '@/server/models/StatusIncident';
import { StatusPage } from '@/server/models/StatusPage';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { phpRound } from '@/server/support/Integrations/cloud';
import { type Component, type Incident, type Overall, type Report, StatusReport } from './StatusReport';

export interface Section {
    name: string | null;
    components: Component[];
    machine?: number;
}

export interface Layout {
    sections?: { name: string; components: string[] }[];
    headings?: Record<string, string>;
    order?: (number | string)[];
}

/** PHP max() of two nullable ISO strings: null loses. */
function maxIso(a: string | null, b: string | null): string | null {
    if (a === null) return b;
    if (b === null) return a;
    return b > a ? b : a;
}

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class FleetStatusReport {
    static readonly phpClass = 'App\\Support\\StatusPages\\FleetStatusReport';

    constructor(private readonly page: WorkspaceStatusPage) {}

    async toArray(): Promise<Report> {
        const page = this.page;
        let sections: Section[] = [];
        const overalls: (Overall & { components: string[] })[] = [];
        const percents: number[] = [];
        let incidents: Incident[] = [];
        let days: string[] = [];
        const maintenance: string[] = [];
        let updated: string | null = null;
        let checked: string | null = null;
        let online = false;

        const machines = await page.coveredMachines();
        const single = machines.length === 1;

        for (const machine of machines) {
            const report = await new StatusReport(await FleetStatusReport.pageFor(machine, page.show_uptime, page.new_machines === 'services')).toArray();

            if (single) {
                for (const section of report.sections) {
                    sections.push({ ...section, components: section.components.map((c) => ({ ...c, key: `${machine.id}:${c.key}` })) });
                }
            }

            if (report.sections.every((s) => s.components.length === 0)) {
                report.sections = [
                    {
                        name: null,
                        components: [{ key: 'machine', label: single ? machine.name : 'Server', status: report.server, group: null, uptime: null }],
                    },
                ];
                if (single) {
                    sections.push({ name: null, components: [{ ...report.sections[0].components[0], key: `${machine.id}:machine` }] });
                }
            }

            const components: Component[] = [];
            for (const section of report.sections) {
                for (const component of section.components) {
                    components.push({
                        ...component,
                        key: `${machine.id}:${component.key}`,
                        label: section.name !== null && section.name !== 'Services' ? `${component.label} (${section.name})` : component.label,
                        group: machine.name,
                    });
                }
            }
            if (components.length > 0 && !single) {
                sections.push({ name: machine.name, components, machine: machine.id });
            }

            overalls.push({ ...report.overall, components: components.map((c) => c.status) });
            if (report.uptimePercent !== null) percents.push(report.uptimePercent);
            incidents.push(...(report.incidents ?? []).map((i) => (single ? i : { ...i, label: `${i.label} (${machine.name})` })));
            days = days.length > 0 ? days : report.days;
            updated = maxIso(updated, report.updatedAt);
            checked = maxIso(checked, report.checkedAt);
            online = online || machine.isOnline();
            if (machine.inMaintenance() && machine.maintenance_public) maintenance.push(machine.name);
        }

        sections = FleetStatusReport.arrange(sections, (page.layout ?? {}) as Layout);

        const monitors = await page.standaloneMonitors();
        if (monitors.length > 0) {
            days = days.length > 0 ? days : StatusReport.days();
            const components: Component[] = monitors.map((monitor) => {
                const status = StatusReport.monitorStatus(monitor);
                return {
                    key: 'monitor:' + monitor.id,
                    label: monitor.name,
                    status,
                    group: null,
                    responseMs: status === StatusReport.OPERATIONAL ? monitor.last_response_ms : null,
                    uptime: page.show_uptime ? StatusReport.monitorUptime(monitor, days) : null,
                };
            });
            const named = monitors.every((m) => m.type === 'http') ? 'Websites' : 'Endpoints';
            sections.unshift({ name: sections.length === 0 ? null : named, components });
            overalls.push({ status: StatusReport.OPERATIONAL, label: '', components: components.map((c) => c.status) });
            percents.push(...components.map((c) => c.uptime?.percent ?? null).filter((p): p is number => p !== null));
            incidents.push(...(await StatusReport.incidents(new Map(monitors.map((m: Monitor) => [m.id, m.name])))));
            const latest = monitors.map((m) => m.last_checked_at?.toIso8601String() ?? null).reduce<string | null>((carry, value) => (value === null ? carry : maxIso(carry, value)), null);
            checked = maxIso(checked, latest);
            updated ??= checked;
            online = true;
        }

        incidents = [...incidents].sort((a, b) => (b.startedAt < a.startedAt ? -1 : b.startedAt > a.startedAt ? 1 : 0));

        const machineIds = machines.map((m) => m.id);
        const notices = await StatusReport.notices(
            StatusIncident.query()
                .where('workspace_id', page.workspace_id)
                .where((q) => q.whereNull('machine_id').orWhereIn('machine_id', machineIds)),
            machines.length > 1,
        );

        const workspace = await page.related<Workspace>('workspace');
        let notice: Report['notice'] = null;
        if (page.notice) notice = { text: page.notice, kind: page.notice_kind ?? 'info' };
        else if (maintenance.length > 0) notice = { text: 'Planned maintenance on ' + maintenance.join(', ') + '.', kind: 'maintenance' };

        return {
            title: page.title || workspace.name,
            description: page.description,
            notice,
            overall: StatusReport.withNotices(FleetStatusReport.overall(overalls), notices),
            server: online ? StatusReport.OPERATIONAL : StatusReport.UNKNOWN,
            sections: sections.map((s) => ('machine' in s ? { name: s.name, components: s.components } : s)),
            uptimePercent: percents.length === 0 ? null : phpRound(percents.reduce((a, b) => a + b, 0) / percents.length, 2),
            days: page.show_uptime ? days : [],
            updatedAt: updated,
            checkedAt: checked,
            incidents: incidents.length === 0 ? null : incidents.slice(0, 20),
            upcoming: await StatusReport.upcoming(machines),
            notices,
        };
    }

    /** Async: reads the machine's statusPage. */
    static async pageFor(machine: Machine, showUptime: boolean, newServices = false): Promise<StatusPage> {
        const own = await machine.related<StatusPage | null>('statusPage');
        const page = own !== null ? own.replicate() : new StatusPage({ include_new: newServices, services: [] });
        page.show_uptime = showUptime;
        page.uptime = own?.uptime ?? null;
        page.setRelation('machine', machine);

        return page;
    }

    /** The components a fleet page can arrange, machine by machine. */
    static async components(page: WorkspaceStatusPage): Promise<{ key: string; label: string; machine: string; machineId: number }[]> {
        const rows: { key: string; label: string; machine: string; machineId: number }[] = [];
        for (const machine of await page.coveredMachines()) {
            const report = await new StatusReport(await FleetStatusReport.pageFor(machine, false, page.new_machines === 'services')).toArray();
            let components: { key: string; label: string }[] = report.sections.flatMap((s) => s.components);
            if (components.length === 0) components = [{ key: 'machine', label: 'Server' }];
            for (const component of components) {
                rows.push({ key: `${machine.id}:${component.key}`, label: component.label, machine: machine.name, machineId: machine.id });
            }
        }

        return rows;
    }

    static arrange(sections: Section[], layout: Layout): { name: string | null; components: Component[] }[] {
        const own: { name: string | null; components: Component[] }[] = [];
        const taken = new Set<string>();
        const all = new Map<string, Component>();
        for (const section of sections) {
            for (const component of section.components) all.set(component.key, component);
        }

        for (const custom of layout.sections ?? []) {
            const name = phpTrim(String(custom.name ?? ''));
            const components: Component[] = [];
            for (const key of custom.components ?? []) {
                const found = all.get(String(key));
                if (found !== undefined && !taken.has(String(key))) {
                    taken.add(String(key));
                    components.push({ ...found, group: name !== '' ? name : null });
                }
            }
            const counts = new Map<string, number>();
            for (const c of components) counts.set(c.label, (counts.get(c.label) ?? 0) + 1);
            components.forEach((component, i) => {
                const original = all.get(component.key);
                if ((counts.get(component.label) ?? 0) > 1 && original?.group !== null && original?.group !== undefined) {
                    components[i] = { ...component, label: `${component.label} (${original.group})` };
                }
            });
            if (components.length > 0) own.push({ name: name !== '' ? name : null, components });
        }

        const headings = layout.headings ?? {};
        const order = new Map<number, number>();
        (layout.order ?? []).forEach((id, i) => order.set(Math.trunc(Number(id)) || 0, i));
        const rest: { name: string | null; components: Component[]; rank: number }[] = [];
        sections.forEach((section, index) => {
            let components = section.components.filter((c) => !taken.has(c.key));
            if (components.length === 0) return;
            const machine = section.machine ?? null;
            const heading = machine !== null ? phpTrim(String(headings[String(machine)] ?? '')) : '';
            if (heading !== '') components = components.map((c) => ({ ...c, group: heading }));
            rest.push({
                name: heading !== '' ? heading : section.name,
                components,
                rank: machine !== null && order.has(machine) ? order.get(machine)! : order.size + index,
            });
        });
        rest.sort((a, b) => a.rank - b.rank);

        return [...own, ...rest.map((s) => ({ name: s.name, components: s.components }))];
    }

    static overall(machines: (Overall & { components: string[] })[]): Overall {
        const reporting = machines.filter((m) => m.status !== StatusReport.UNKNOWN);
        const statuses = reporting.flatMap((m) => m.components).filter((s) => s !== StatusReport.UNKNOWN);
        const down = statuses.filter((s) => s === StatusReport.DOWN).length;
        const maintenance = machines.some((m) => m.label === 'Under maintenance');

        if (machines.length === 0) return { status: StatusReport.OPERATIONAL, label: 'All systems operational' };
        if (reporting.length === 0) return { status: StatusReport.UNKNOWN, label: 'Status unknown: the servers aren’t reporting' };
        if (statuses.length > 0 && down === statuses.length) return { status: StatusReport.DOWN, label: 'Major outage' };
        if (down > 0) return { status: StatusReport.DOWN, label: 'Partial outage' };
        if (maintenance) return { status: StatusReport.DEGRADED, label: 'Under maintenance' };
        if (statuses.includes(StatusReport.DEGRADED)) return { status: StatusReport.DEGRADED, label: 'Degraded performance' };
        if (reporting.length < machines.length) return { status: StatusReport.DEGRADED, label: 'Some servers aren’t reporting' };

        return { status: StatusReport.OPERATIONAL, label: 'All systems operational' };
    }
}
