/**
 * App\Support\Integrations\Incidents\IncidentRouter: tells the workspace's incident tools
 * (PagerDuty, Linear) when something goes wrong and when it's fine again. The watchers
 * call it as things change; sweep() runs every minute to open what waits for a delay,
 * close what recovered while nobody was looking, and try failed sends again.
 *
 *   await IncidentRouter.make().monitorDown(monitor, incident);
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import type { Machine } from '@/server/models/Machine';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import type { Monitor } from '@/server/models/Monitor';
import { MonitorIncident } from '@/server/models/MonitorIncident';
import type { Vulnerability } from '@/server/models/Vulnerability';
import { Workspace } from '@/server/models/Workspace';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { MonitorAlerts } from '../../Monitors/MonitorAlerts';
import { IntegrationProviders } from '../IntegrationProviders';
import { mbSubstr } from '../php';
import type { Provider } from '../Provider';
import { IntegrationEvents } from './IntegrationEvents';
import { Problem } from './Problem';
import { type RoutesIncidents, routesIncidents } from './RoutesIncidents';

const OFFLINE_FOR_AT_MOST = 86400;

function isUniqueViolation(e: unknown): boolean {
    const message = e instanceof Error ? e.message : String(e);
    return /unique|duplicate/i.test(message);
}

export class IncidentRouter {
    static readonly KEY = 'App\\Support\\Integrations\\Incidents\\IncidentRouter';

    constructor(private readonly providers: IntegrationProviders = IntegrationProviders.make()) {}

    static make(): IncidentRouter {
        return app.make<IncidentRouter>(IncidentRouter.KEY, () => new IncidentRouter());
    }

    async monitorDown(monitor: Monitor, incident: MonitorIncident): Promise<void> {
        await this.safely(async () => {
            if (!(await IncidentRouter.quietMonitor(monitor))) {
                await this.raise(await Problem.monitor(monitor, incident));
            }
        });
    }

    async monitorUp(monitor: Monitor, incident: MonitorIncident | null): Promise<void> {
        await this.safely(() =>
            this.clear(
                monitor.workspace_id,
                'monitor:' + monitor.id,
                incident !== null ? 'Back up after ' + MonitorAlerts.duration(Math.trunc(incident.started_at.diffInSeconds(incident.resolved_at ?? now()))) + ' down.' : 'Back up.',
            ),
        );
    }

    async machineOffline(machine: Machine): Promise<void> {
        await this.safely(async () => {
            if (!IncidentRouter.quietMachine(machine)) {
                await this.raise(await Problem.machine(machine));
            }
        });
    }

    async machineOnline(machine: Machine, seconds: number): Promise<void> {
        await this.safely(() => this.clear(machine.workspace_id, 'machine:' + machine.id, 'Reporting again after ' + MonitorAlerts.duration(seconds) + '.'));
    }

    async vulnerabilities(workspace: Workspace): Promise<void> {
        await this.safely(async () => {
            if ((await this.accounts(workspace.id)).length > 0) {
                for (const problem of await this.vulnerabilityProblems(workspace)) await this.raise(problem);
            }
        });
    }

    /** Every workspace with an incident tool: open what's due, close what recovered, send what's waiting. */
    async sweep(): Promise<void> {
        const ids = await Integration.query().whereIn('provider', Object.keys(this.routing())).where('status', Integration.CONNECTED).distinct().pluck<number>('workspace_id');

        for (const id of [...new Set(ids.map(Number))]) {
            const workspace = await Workspace.query().find(id);
            if (workspace instanceof Workspace) {
                await this.safely(() => this.reconcile(workspace));
            }
        }

        await IntegrationEvents.make().retryDue();
    }

    async reconcile(workspace: Workspace): Promise<void> {
        const ongoing = new Set<string>();

        const monitors = await workspace.monitors().where('status', 'down').with('openIncident', 'machine', 'workspace').get();
        for (const monitor of monitors) {
            const open = await monitor.related<MonitorIncident | null>('openIncident');
            if (open instanceof MonitorIncident) {
                ongoing.add('monitor:' + monitor.id);
                if (!(await IncidentRouter.quietMonitor(monitor))) {
                    await this.raise(await Problem.monitor(monitor, open));
                }
            }
        }

        const machines = await workspace.machines().whereNotNull('alert_state').with('workspace').get();
        for (const machine of machines) {
            const offline = machine.alert_state?.offline;
            if (offline !== undefined && offline !== null && !machine.isOnline()) {
                ongoing.add('machine:' + machine.id);
                if (!IncidentRouter.quietMachine(machine) && now().getTimestamp() - Math.trunc(Number(offline)) < OFFLINE_FOR_AT_MOST) {
                    await this.raise(await Problem.machine(machine));
                }
            }
        }

        for (const problem of await this.vulnerabilityProblems(workspace)) {
            ongoing.add(problem.key);
            await this.raise(problem);
        }

        const open = await IntegrationIncident.query()
            .whereNotNull('open_key')
            .whereHas('integration', (q) => q.where('workspace_id', workspace.id))
            .get();
        for (const incident of open) {
            const key = String(incident.open_key);
            if (ongoing.has(key) || (incident.kind === Problem.CVE && (await this.stillVulnerable(workspace, key)))) continue;
            await this.clear(workspace.id, key, incident.kind === Problem.CVE ? 'Fixed: no machine has it any more.' : incident.kind === Problem.MACHINE ? 'Reporting again.' : 'Back up.');
        }
    }

    /** Opens the problem with every account that wants it and hasn't got it open. Returns how many. */
    async raise(problem: Problem): Promise<number> {
        let opened = 0;
        for (const [integration, provider] of await this.accounts(problem.workspace.id)) {
            if (!provider.wants(integration, problem)) continue;
            const open = await integration.incidents().where('open_key', problem.key).first();
            if (open instanceof IntegrationIncident) {
                if (problem.kind === Problem.CVE && open.title !== problem.title) {
                    await open.update({ title: mbSubstr(problem.title, 0, 200) });
                    await IntegrationEvents.queue(integration, 'update', problem.title, IncidentRouter.payload(problem), open);
                }
                continue;
            }

            let incident: IntegrationIncident;
            try {
                incident = await integration.incidents().create({
                    key: problem.key,
                    open_key: problem.key,
                    kind: problem.kind,
                    monitor_incident_id: problem.monitorIncidentId,
                    machine_id: problem.machineId,
                    title: mbSubstr(problem.title, 0, 200),
                    opened_at: now(),
                });
            } catch (e) {
                if (isUniqueViolation(e)) continue;
                throw e;
            }
            await IntegrationEvents.queue(integration, 'open', problem.title, IncidentRouter.payload(problem), incident);
            await Activity.system(integration.workspace_id, 'integration.incident_open', problem.title, null, {
                provider: integration.integrationProvider().name(),
                account: integration.label,
            });
            opened++;
        }

        return opened;
    }

    /** Closes the problem everywhere it's open. */
    async clear(workspaceId: number, key: string, note: string): Promise<number> {
        const open = await IntegrationIncident.query()
            .where('open_key', key)
            .whereHas('integration', (q) => q.where('workspace_id', workspaceId))
            .with('integration')
            .get();

        for (const incident of open) {
            await incident.update({ open_key: null, resolved_at: now() });
            const integration = await incident.related<Integration>('integration');
            await IntegrationEvents.queue(integration, 'resolve', incident.title, { note }, incident);
            await Activity.system(workspaceId, 'integration.incident_resolve', incident.title, null, {
                provider: integration.integrationProvider().name(),
                account: integration.label,
            });
        }

        return open.length;
    }

    static payload(problem: Problem): Record<string, unknown> {
        return {
            id: Str.uuid(),
            dedup: 'serveros:' + problem.workspace.id + ':' + problem.key,
            kind: problem.kind,
            title: problem.title,
            lines: problem.lines,
            url: problem.url,
            source: problem.source,
            workspace: problem.workspace.name,
            since: problem.since.toIso8601String(),
            critical: problem.critical,
            exploited: problem.exploited,
        };
    }

    private static async quietMonitor(monitor: Monitor): Promise<boolean> {
        if (!monitor.alerts || monitor.paused || (await monitor.muted())) return true;
        const machine = monitor.machine_id === null ? null : await monitor.related<Machine | null>('machine');
        return machine?.inMaintenance() ?? false;
    }

    private static quietMachine(machine: Machine): boolean {
        return machine.environment === MachineEnvironment.Development || machine.inMaintenance();
    }

    /** The critical and exploited vulnerabilities still open on the workspace's machines. */
    private async vulnerabilityProblems(workspace: Workspace): Promise<Problem[]> {
        const findings = await MachineVulnerability.query()
            .scope('open')
            .whereHas('machine', (q) => q.where('workspace_id', workspace.id))
            .whereHas('vulnerability', (q) => q.where((q) => q.where('severity', 'critical').orWhere('exploited', true)))
            .with('vulnerability', 'machine')
            .get();

        const groups = new Map<number, MachineVulnerability[]>();
        for (const finding of findings) {
            const list = groups.get(finding.vulnerability_id) ?? [];
            list.push(finding);
            groups.set(finding.vulnerability_id, list);
        }
        const problems: Problem[] = [];
        for (const group of groups.values()) {
            problems.push(await Problem.vulnerability(workspace, await group[0].related<Vulnerability>('vulnerability'), group));
        }
        return problems;
    }

    private async stillVulnerable(workspace: Workspace, key: string): Promise<boolean> {
        return MachineVulnerability.query()
            .scope('open')
            .whereHas('machine', (q) => q.where('workspace_id', workspace.id))
            .whereHas('vulnerability', (q) => q.where('cve', Str.after(key, 'cve:')))
            .exists();
    }

    private routing(): Record<string, Provider & RoutesIncidents> {
        const out: Record<string, Provider & RoutesIncidents> = {};
        for (const [key, provider] of Object.entries(this.providers.all())) {
            if (routesIncidents(provider)) out[key] = provider;
        }
        return out;
    }

    private async accounts(workspaceId: number): Promise<[Integration, Provider & RoutesIncidents][]> {
        const routing = this.routing();
        if (Object.keys(routing).length === 0) return [];
        const accounts = await Integration.query().where('workspace_id', workspaceId).whereIn('provider', Object.keys(routing)).where('status', Integration.CONNECTED).orderBy('id').get();
        return accounts.map((integration) => [integration, routing[integration.provider]]);
    }

    private async safely(work: () => Promise<unknown>): Promise<void> {
        try {
            await work();
        } catch (e) {
            report(e);
        }
    }
}
