/**
 * App\Support\Integrations\Incidents\Problem: something wrong that an incident tool can
 * be told about. The key stays the same for as long as the same thing is wrong.
 */
import { Carbon } from '@/server/laravel/carbon';
import type { Machine } from '@/server/models/Machine';
import type { MachineVulnerability } from '@/server/models/MachineVulnerability';
import type { Monitor } from '@/server/models/Monitor';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { asRecord, truthy } from '../php';

export interface ProblemInput {
    workspace: Workspace;
    key: string;
    kind: string;
    title: string;
    lines: string[];
    url: string;
    since: Carbon;
    source: string;
    critical?: boolean;
    exploited?: boolean;
    monitorId?: number | null;
    monitorIncidentId?: number | null;
    machineId?: number | null;
}

export class Problem {
    static readonly MONITOR = 'monitor';
    static readonly MACHINE = 'machine';
    static readonly CVE = 'cve';

    readonly workspace: Workspace;
    readonly key: string;
    readonly kind: string;
    readonly title: string;
    readonly lines: string[];
    readonly url: string;
    readonly since: Carbon;
    readonly source: string;
    readonly critical: boolean;
    readonly exploited: boolean;
    readonly monitorId: number | null;
    readonly monitorIncidentId: number | null;
    readonly machineId: number | null;

    constructor(input: ProblemInput) {
        this.workspace = input.workspace;
        this.key = input.key;
        this.kind = input.kind;
        this.title = input.title;
        this.lines = input.lines;
        this.url = input.url;
        this.since = input.since;
        this.source = input.source;
        this.critical = input.critical ?? true;
        this.exploited = input.exploited ?? false;
        this.monitorId = input.monitorId ?? null;
        this.monitorIncidentId = input.monitorIncidentId ?? null;
        this.machineId = input.machineId ?? null;
    }

    static async monitor(monitor: Monitor, incident: MonitorIncident): Promise<Problem> {
        const workspace = await monitor.related<Workspace>('workspace');
        return new Problem({
            workspace,
            key: 'monitor:' + monitor.id,
            kind: Problem.MONITOR,
            title: `${monitor.name} is down`,
            lines: [monitor.target(), incident.cause].filter((line): line is string => truthy(line)),
            url: workspace.url('/monitors/' + monitor.id),
            since: incident.started_at as Carbon,
            source: monitor.target(),
            monitorId: monitor.id,
            monitorIncidentId: incident.id,
            machineId: monitor.machine_id,
        });
    }

    static async machine(machine: Machine): Promise<Problem> {
        const workspace = await machine.related<Workspace>('workspace');
        const offline = asRecord(machine.alert_state).offline;
        const since = Carbon.createFromTimestamp(Math.trunc(Number(offline ?? machine.last_seen_at?.getTimestamp() ?? Carbon.now().getTimestamp())));

        return new Problem({
            workspace,
            key: 'machine:' + machine.id,
            kind: Problem.MACHINE,
            title: `${machine.name} stopped reporting`,
            lines: ['Nothing from it since ' + since.toDayDateTimeString() + ' UTC.', 'It may be down or unreachable, or the ServerOS daemon stopped.'],
            url: workspace.url('/machines/' + machine.id),
            since,
            source: machine.name,
            machineId: machine.id,
        });
    }

    /** Open findings of one vulnerability in one workspace, their machines loaded. */
    static async vulnerability(workspace: Workspace, vulnerability: Vulnerability, findings: MachineVulnerability[]): Promise<Problem> {
        const names: string[] = [];
        for (const f of findings) names.push((await f.related<Machine>('machine')).name);
        const machines = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const on =
            machines.length === 1 ? machines[0] : machines.length <= 3 ? machines.slice(0, -1).join(', ') + ' and ' + machines[machines.length - 1] : machines[0] + ' and ' + (machines.length - 1) + ' more machines';
        const fix = [...new Set(findings.map((f) => (f.fixed_by === null ? null : `${f.source} ${f.fixed_by}`)).filter((v): v is string => truthy(v)))];
        const detected = findings.map((f) => f.detected_at).filter((d): d is Carbon => d !== null && d !== undefined);
        const since = detected.length === 0 ? Carbon.now() : detected.reduce((a, b) => (b.getTime() < a.getTime() ? b : a));

        return new Problem({
            workspace,
            key: 'cve:' + vulnerability.cve,
            kind: Problem.CVE,
            title: `${vulnerability.cve} on ${on}`,
            lines: [
                vulnerability.title,
                vulnerability.severityLabel() + (vulnerability.exploited ? ', and being exploited' : '') + '.',
                'Affects ' + [...new Set(findings.map((f) => f.source))].join(', ') + ' on ' + machines.join(', ') + '.',
                fix.length === 0 ? 'No fixed version is out yet.' : 'Fixed by ' + fix.join(', ') + '.',
                vulnerability.url(),
            ].filter((line): line is string => truthy(line)),
            url: workspace.url('/updates'),
            since,
            source: machines.join(', '),
            critical: vulnerability.severity === 'critical',
            exploited: Boolean(vulnerability.exploited),
        });
    }
}
