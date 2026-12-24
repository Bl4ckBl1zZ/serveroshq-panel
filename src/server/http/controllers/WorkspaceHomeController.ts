/**
 * App\Http\Controllers\WorkspaceHomeController (app/Http/Controllers/WorkspaceHomeController.php).
 *
 *   __invoke  GET   {workspace}                 workspace.home            (workspace/Home)
 *   dismiss   POST  {workspace}/issues/dismiss  workspace.issues.dismiss  #[Audited]
 *
 * PHP's closure props (overview, issues, busiest, infra, security, backups) are function
 * props here; issues, security, the monitors and the recent backups are read once and shared, as PHP's `??=` does.
 * `railway` (the services imported from Railway, and what they cost) is new in the port.
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { parseUrlHost } from '@/server/laravel/php';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import type { Monitor } from '@/server/models/Monitor';
import type { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import { ExternalServices, type ExternalStatus } from '@/server/support/ExternalServices/ExternalServices';
import { WorkspaceHealth, type Issue } from '@/server/support/Health/WorkspaceHealth';
import { finite } from '@/server/support/Integrations/Railway/read';
import { RailwayPrices } from '@/server/support/Integrations/Railway/RailwayPrices';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';
import { SupportAsk } from '@/server/support/Licensing/SupportAsk';
import { compareStrings } from '@/server/support/Machines/PackageUpdates';
import { Placement } from '@/server/support/Projects/Placement';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { inertia } from '../inertia';
import { MachineResource } from '../resources/MachineResource';
import { back, toRoute } from '../redirect';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = { dismiss: Audited };

const BUSIEST = 5;
const GRAPH_MACHINES = 3;
const GRAPH_SOURCES = 2;
const GRAPH_DESTINATIONS = 3;
const BACKUP_LOOKBACK_DAYS = 14;
const RAILWAY_TOP = 5;
/** Machines and services the new dashboard's Home draws; past these they're counted. */
const INFRA_MACHINES = 48;
const INFRA_SERVICES = 6;

export interface HomeIssue {
    id: string;
    severity: string;
    title: string;
    detail: string;
    brief: string;
    href: string;
    action: string;
    since: string | null;
    machineId: number | null;
    ask: string | null;
    dismissible: boolean;
    linked?: { key: string; url: string } | null;
}

interface InfraMachine {
    id: number;
    name: string;
    provider: string | null;
    region: string | null;
    environment: string;
    connection: string;
    cpu: number | null;
    memory: number | null;
    disk: number | null;
    services: { key: string; name: string; logo: string; icon: string | null }[];
    total: number;
    running: number;
    failing: number;
    securityUpdates: number;
    lastBackupAt: string | null;
}

interface Security {
    package: string | null;
    severity: string | null;
    cves: number;
    exploited: number;
    machines: { id: number; name: string }[];
    affected: number;
    critical: number;
    high: number;
    updates: number;
    checkedAt: string | null;
}

/** The Railway card: the workspace's services imported from Railway, and every Railway account's costs. */
interface HomeRailway {
    services: number;
    up: number;
    down: number;
    pending: number;
    paused: number;
    /**
     * Dollars this billing period, summed over every Railway workspace the imported services
     * are in: `current` is the bill so far (only admin tokens can read it), `usage` the usage
     * so far at Railway's list prices, `estimate` what Railway expects by the end of the
     * period. Each is null when no Railway workspace has one, and `current` also when one
     * Railway workspace that was read has no bill: a sum of some bills would read as all of
     * them, so the card shows `usage` then. `period` is the first one a Railway workspace
     * reported.
     */
    cost: {
        current: number | null;
        estimate: number | null;
        usage: number | null;
        currency: 'USD';
        period: { start: string; end: string } | null;
    };
    accounts: { id: number; label: string; href: string; failing: boolean }[];
    /** The services that cost the most, then use the most memory. */
    top: { name: string; href: string; status: ExternalStatus; cost: number | null; cpu: number | null; memoryBytes: number | null }[];
    /** When a sync last went all the way through, for the account that synced last. */
    syncedAt: string | null;
}

type Sortable = number | string;

/** PHP's `<=>` on two values of the tuples sortBy() compares (numbers, or strings as PHP 8 compares them). */
function spaceship(a: Sortable, b: Sortable): number {
    if (typeof a === 'string' && typeof b === 'string') return compareStrings(a, b);
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Collection::sortBy(fn => [..]) (arrays compared element by element), stable like PHP 8's sort. */
function sortByTuple<T>(items: T[], key: (item: T) => Sortable[]): T[] {
    const keyed = items.map((item) => ({ item, key: key(item) }));
    keyed.sort((a, b) => {
        for (let i = 0; i < a.key.length; i++) {
            const order = spaceship(a.key[i], b.key[i]);
            if (order !== 0) return order;
        }
        return 0;
    });
    return keyed.map((k) => k.item);
}

/** PHP round($value, $places): half away from zero, on the number's decimal form. */
function phpRound(value: number, places = 0): number {
    if (!Number.isFinite(value) || value === 0) return value;
    const sign = value < 0 ? -1 : 1;
    const abs = Math.abs(value);
    const repr = abs.toPrecision(15);
    if (repr.includes('e')) return (sign * Math.round(abs * 10 ** places)) / 10 ** places;
    return sign * Number(`${Math.round(Number(`${Number(repr)}e${places}`))}e-${places}`);
}

/** array_unique + sort + values over integer ids. */
function uniqueSorted(ids: number[]): number[] {
    return [...new Set(ids)].sort((a, b) => a - b);
}

function servicesOf(machine: Machine): unknown[] {
    const services = machine.inventory?.services ?? null;
    if (Array.isArray(services)) return services;
    return services !== null && typeof services === 'object' ? Object.values(services) : [];
}

function t(text: string, replace: Record<string, string | number> = {}): string {
    const line = __(text, replace) as unknown;
    return typeof line === 'string' ? line : text;
}

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    // The route is behind auth.
    const user = req.user<User>() as User;
    if (workspace.onboarded_at == null && workspace.owner_id === user.id) {
        return toRoute('workspace.welcome.show', { workspace: workspace.slug });
    }

    // ServerOS's agent machines live on the Agents side.
    const machines = await workspace.countedMachines().orderBy('name').get();
    const health = new WorkspaceHealth();

    let security: Promise<Security> | null = null;
    const securityOf = () => (security ??= securityFor(machines));
    let issues: Promise<HomeIssue[]> | null = null;
    let monitors: Promise<Monitor[]> | null = null;
    const monitorsOf = () => (monitors ??= monitorsFor(workspace, machines));
    let recent: Promise<Backup[]> | null = null;
    const recentBackupsOf = () => (recent ??= recentBackups(machines));
    const issuesOf = () => (issues ??= (async () => issuesFor(workspace, machines, health, await securityOf(), await monitorsOf(), await recentBackupsOf()))());

    return inertia('workspace/Home', {
        workspace: await workspace.toPageProps(machines.length),
        overview: async () => overview(machines, await monitorsOf(), await issuesOf()),
        issues: issuesOf,
        recentDeploys: () => recentDeploys(machines),
        busiest: () => busiest(machines),
        // The new dashboard opens on everything you run: each machine and the services on it.
        infra: () => (user.dashboard_design === 'new' ? infra(machines) : null),
        security: securityOf,
        backups: async () => backups(machines, await recentBackupsOf()),
        railway: () => railwayFor(workspace),
        panelUpdate: (await Edition.installAdmin(user, workspace)) ? await PanelUpdates.notice() : null,
        supportAsk: await SupportAsk.for(workspace, user, machines.length),
        ...(await extensions().pagePropsFor('workspace/Home', req, workspace)),
    });
};

/** The workspace's monitors, each with its machine: from the ones the page has, and one query for any others (hosted ones). */
async function monitorsFor(workspace: Workspace, machines: Machine[]): Promise<Monitor[]> {
    const monitors = await workspace.monitors().get();
    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    const missing = [...new Set(monitors.map((monitor) => monitor.machine_id))].filter((id): id is number => id != null && !byId.has(id));
    if (missing.length > 0) {
        for (const machine of await Machine.query().whereIn('id', missing).get()) byId.set(machine.id, machine);
    }
    for (const monitor of monitors) monitor.setRelation('machine', monitor.machine_id == null ? null : (byId.get(monitor.machine_id) ?? null));

    return monitors;
}

/** The backups that ended in the last two weeks, newest first. */
async function recentBackups(machines: Machine[]): Promise<Backup[]> {
    if (machines.length === 0) return [];

    return Backup.query()
        .whereIn('machine_id', machines.map((machine) => machine.id))
        .whereIn('state', ['succeeded', 'failed'])
        .where('created_at', '>=', now().subDays(BACKUP_LOOKBACK_DAYS))
        .orderByDesc('id')
        .select('id', 'machine_id', 'state', 'error', 'finished_at', 'created_at')
        .get();
}

async function recentDeploys(machines: Machine[]) {
    if (!machines.length) return [];
    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    const jobs = await DaemonJob.query()
        .whereIn('machine_id', [...byId.keys()]).whereIn('kind', DaemonJob.LONG_KINDS).whereNotNull('service')
        .with({ user: (query) => query.select('id', 'name') })
        .latest().orderByDesc('id').limit(5)
        .select('id', 'machine_id', 'user_id', 'impersonation_session_id', 'kind', 'service', 'state', 'held', 'phase', 'progress', 'trigger', 'command', 'created_at', 'updated_at')
        .get();
    if (!jobs.length) return [];

    // Each app has its own removal cutoff and candidate limit. Check all five in one query.
    const key = (job: DaemonJob) => `${job.machine_id}|${job.service}`;
    const unique = new Map(jobs.map((job) => [key(job), job]));
    const queries = [...unique.values()].map((job) => {
        const query = AppDeploys.currentCandidates(byId.get(job.machine_id)!, job.service!).select('machine_id', 'service', 'command');
        return sql`select * from (${query.toKysely()}) as candidates`;
    });
    const candidates = await sql<Record<string, unknown>>`${sql.join(queries, sql` union all `)}`.execute(db());
    const apps = new Set(DaemonJob.hydrate(candidates.rows).filter((job) => AppDeploys.isApp(job.command?.job)).map(key));
    await AppReleases.preload([...new Set(jobs.filter((job) => apps.has(key(job))).map((job) => byId.get(job.machine_id)!))]);
    return Promise.all(jobs.map(async (job) => {
        const machine = byId.get(job.machine_id)!;
        const app = job.service!;
        let serviceKey: string | null = null;
        if (apps.has(key(job))) {
            const container = await AppReleases.find(machine, app) ?? Placement.containers(machine, app)[0];
            serviceKey = container ? await AppReleases.routeKey(machine, container) : `app:${app}`;
        }
        return {
            id: job.id, name: machine.service_labels?.['app:' + app] ?? app, machine: machine.name, machineId: machine.id, serviceKey,
            kind: job.kind, state: job.isStale() ? 'stale' : job.state, phase: job.phase, progress: job.progress,
            trigger: AppDeploys.trigger(job), by: await job.startedByName(), createdAt: job.created_at?.toIso8601String() ?? null,
        };
    }));
}

function overview(machines: Machine[], monitors: Monitor[], issues: HomeIssue[]) {
    const connections = new Map(machines.map((machine) => [machine.id, MachineResource.connection(machine)]));
    const offline = machines.filter((machine) => connections.get(machine.id) === 'offline');
    const reporting = machines.filter((machine) => machine.cpu_percent != null && machine.isReporting());
    const watched = monitors.filter((monitor) => !monitor.paused);

    return {
        machines: machines.length,
        online: [...connections.values()].filter((connection) => ['online', 'degraded', 'demo'].includes(connection)).length,
        offline: offline.map((machine) => machine.name),
        connecting: [...connections.values()].filter((connection) => connection === 'connecting').length,
        services: Math.trunc(machines.reduce((sum, machine) => sum + Number(machine.services_count ?? 0), 0)),
        running: machines.reduce(
            (sum, machine) =>
                sum +
                servicesOf(machine).filter(
                    (service) =>
                        typeof service === 'object' &&
                        service !== null &&
                        ((service as Record<string, unknown>).status ?? null) === 'running' &&
                        !ServiceLabels.isHidden(machine, service as Record<string, unknown>),
                ).length,
            0,
        ),
        serviceProblems: issues.filter((issue) => /^service-\d+-.+-(loop|down|repair)$/.test(issue.id)).length,
        monitors: monitors.length,
        monitorsDown: watched.filter((monitor) => monitor.status === 'down').length,
        uptime: uptime(watched),
        averageCpu: reporting.length === 0 ? null : Math.trunc(phpRound(reporting.reduce((sum, machine) => sum + Number(machine.cpu_percent), 0) / reporting.length)),
        reporting: reporting.length,
    };
}

function uptime(monitors: Monitor[]): number | null {
    const cutoff = now().subDays(29).toDateString();
    let checks = 0;
    let ok = 0;
    for (const monitor of monitors) {
        for (const [day, counts] of Object.entries(monitor.daily ?? {})) {
            if (day >= cutoff) {
                checks += Number(counts[0]);
                ok += Number(counts[1]);
            }
        }
    }

    return checks === 0 ? null : phpRound((ok / checks) * 100, 3);
}

/** Every machine with how it's doing and what runs on it, problems first on each. */
async function infra(machines: Machine[]): Promise<{ machines: InfraMachine[]; more: number }> {
    const drawn = machines.slice(0, INFRA_MACHINES);
    const waiting = new Map<number, number>();
    if (drawn.length > 0) {
        const rows = await MachinePackageUpdate.query()
            .whereIn('machine_id', drawn.map((machine) => machine.id))
            .where('security', true)
            .toKysely(true)
            .select(['machine_id', sql<number>`count(*)`.as('waiting')] as never)
            .groupBy('machine_id' as never)
            .execute();
        for (const row of rows as unknown as { machine_id: number; waiting: number }[]) waiting.set(Number(row.machine_id), Number(row.waiting));
    }
    await AppReleases.preload(drawn);
    const rank: Record<string, number> = { failed: 0, restarting: 0, running: 1 };

    const shown = await Promise.all(
        drawn.map(async (machine): Promise<InfraMachine> => {
            const reporting = machine.isReporting();
            const facts = Number(machine.facts?.memory_bytes ?? NaN);
            const memoryBytes = Number.isFinite(facts) ? Math.trunc(facts) : 0;
            const services = sortByTuple(
                (await AppReleases.visible(machine)).filter((service) => typeof service.key === 'string' && !service.hidden),
                (service) => [rank[String(service.status ?? '')] ?? 2, infraName(service)],
            );
            const statuses = (...of: string[]) => services.filter((service) => of.includes(String(service.status ?? ''))).length;

            return {
                id: machine.id,
                name: machine.name,
                provider: machine.provider,
                region: machine.region,
                environment: machine.environment,
                connection: MachineResource.connection(machine),
                cpu: reporting && machine.cpu_percent != null ? Math.trunc(phpRound(Number(machine.cpu_percent))) : null,
                memory:
                    reporting && machine.memory_used_mb != null && memoryBytes > 0
                        ? Math.trunc(Math.min(100, phpRound(((Number(machine.memory_used_mb) * 1048576) / memoryBytes) * 100)))
                        : null,
                disk: machine.fullestDisk(),
                services: services.slice(0, INFRA_SERVICES).map((service) => {
                    const image = (service.details as Record<string, unknown> | null | undefined)?.image;

                    return {
                        key: String(service.key),
                        name: infraName(service),
                        logo: typeof image === 'string' ? image : String(service.name ?? service.key),
                        icon: typeof service.icon === 'string' ? service.icon : null,
                    };
                }),
                total: services.length,
                running: statuses('running'),
                failing: statuses('failed', 'restarting'),
                securityUpdates: waiting.get(machine.id) ?? 0,
                lastBackupAt: machine.last_backup_at?.toIso8601String() ?? null,
            };
        }),
    );

    return { machines: shown, more: Math.max(0, machines.length - INFRA_MACHINES) };
}

/** A service's name as the Services page shows it: its label, its app, or the compose project ServerOS deployed it as, before the container's own name. */
function infraName(service: Record<string, unknown>): string {
    for (const field of ['label', 'app', 'found']) {
        const value = service[field];
        if (typeof value === 'string' && value !== '') return value;
    }
    const project = (service.details as Record<string, unknown> | null | undefined)?.compose_project;
    if (typeof project === 'string' && project.startsWith('serveros-') && project.length > 9) return project.slice(9);

    return String(service.name ?? service.key ?? '').replace(/^\/+/, '');
}

function busiest(machines: Machine[]): { id: number; name: string; cpu: number }[] {
    const reporting = machines.filter((machine) => machine.cpu_percent != null && machine.isReporting());
    return sortByTuple(reporting, (machine) => [-Number(machine.cpu_percent), machine.name])
        .slice(0, BUSIEST)
        .map((machine) => ({ id: machine.id, name: machine.name, cpu: Math.trunc(phpRound(Number(machine.cpu_percent))) }));
}

async function securityFor(machines: Machine[]): Promise<Security> {
    const ids = machines.map((machine) => machine.id);
    if (ids.length === 0) {
        return { package: null, severity: null, cves: 0, exploited: 0, machines: [], affected: 0, critical: 0, high: 0, updates: 0, checkedAt: null };
    }

    const findings = await MachineVulnerability.query().whereIn('machine_id', ids).whereNull('resolved_at').with('vulnerability').get();
    const updates = await MachinePackageUpdate.query().whereIn('machine_id', ids).where('security', true).select('machine_id', 'name').get();
    const vulnerabilityOf = (finding: MachineVulnerability) => finding.getRelation('vulnerability') as Vulnerability;
    const vulnerabilities = uniqueVulnerabilities(findings.map(vulnerabilityOf));
    const order = new Map<string, number>((Vulnerability.SEVERITIES as readonly string[]).map((severity, i) => [severity, i]));
    const levelOf = (v: Vulnerability) => order.get(v.severity) ?? 9;

    let pkg: string | null = null;
    let severity: string | null = null;
    let cves = 0;
    let exploited = 0;
    let affected: number[] = [];
    if (findings.length > 0) {
        const groups = new Map<string, MachineVulnerability[]>();
        for (const finding of findings) {
            const source = String(finding.source);
            groups.set(source, [...(groups.get(source) ?? []), finding]);
        }
        const packages = [...groups.entries()].map(([source, group]) => {
            const found = uniqueVulnerabilities(group.map(vulnerabilityOf));
            const level = Math.min(...found.map(levelOf));

            return {
                package: source,
                rank: Math.min(...found.map((v) => v.rank())),
                severity: (Vulnerability.SEVERITIES as readonly string[])[level] ?? 'unknown',
                cves: found.filter((v) => levelOf(v) === level).length,
                exploited: found.filter((v) => v.exploited === true).length,
                machines: uniqueSorted(group.map((finding) => finding.machine_id)),
            };
        });
        const worst = sortByTuple(packages, (p) => [p.rank, -p.cves, -p.machines.length, p.package])[0];
        ({ package: pkg, severity, cves, exploited, machines: affected } = worst);
    } else if (updates.length > 0) {
        const groups = new Map<string, number[]>();
        for (const update of updates) {
            groups.set(String(update.name), [...(groups.get(String(update.name)) ?? []), update.machine_id]);
        }
        const most = sortByTuple([...groups.entries()], ([name, rows]) => [-new Set(rows).size, name])[0][0];
        pkg = most;
        affected = uniqueSorted(updates.filter((update) => String(update.name) === pkg).map((update) => update.machine_id));
    }

    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    const shown =
        pkg === null
            ? machines.slice(0, GRAPH_MACHINES)
            : affected
                  .slice(0, GRAPH_MACHINES)
                  .map((id) => byId.get(id))
                  .filter((machine): machine is Machine => machine !== undefined);
    const checked = machines
        .map((machine) => machine.updates_checked_at)
        .filter((at): at is Carbon => at != null)
        .reduce<Carbon | null>((max, at) => (max === null || at.getTime() > max.getTime() ? at : max), null);

    return {
        package: pkg,
        severity,
        cves,
        exploited,
        machines: shown.map((machine) => ({ id: machine.id, name: machine.name })),
        affected: affected.length,
        critical: vulnerabilities.filter((v) => v.severity === 'critical').length,
        high: vulnerabilities.filter((v) => v.severity === 'high').length,
        updates: updates.length,
        checkedAt: checked?.toIso8601String() ?? null,
    };
}

/** Collection::unique('id'): the first of each id, in order. */
function uniqueVulnerabilities(list: Vulnerability[]): Vulnerability[] {
    const seen = new Set<number>();
    return list.filter((v) => {
        if (seen.has(v.id)) return false;
        seen.add(v.id);
        return true;
    });
}

async function backups(machines: Machine[], recent: Backup[]) {
    const ids = machines.map((machine) => machine.id);
    if (ids.length === 0) return { machines: 0, covered: 0, failed: 0, schedule: null, lastRunAt: null, sources: [], destinations: [] };

    const covered = machines.filter((machine) => machine.backup_destination_id != null && machine.backup_schedule !== 'off');
    const latest = new Map<number, Backup>();
    for (const backup of recent) if (!latest.has(backup.machine_id)) latest.set(backup.machine_id, backup);
    const failed = new Set([...latest.values()].filter((backup) => backup.state === 'failed').map((backup) => backup.machine_id));
    const runs = Backup.query().whereIn('machine_id', ids).whereNotIn('trigger', ['pre-restore', 'pre-deploy']);
    const lastRun = (await runs.clone().where('trigger', 'scheduled').latest().value<Carbon>('created_at')) ?? (await runs.latest().value<Carbon>('created_at'));
    const used = new Map<number, number>();
    for (const machine of covered) used.set(machine.backup_destination_id as number, (used.get(machine.backup_destination_id as number) ?? 0) + 1);

    const schedules = ['daily', 'weekly'].filter((schedule) => covered.some((machine) => machine.backup_schedule === schedule));
    const destinations = used.size === 0 ? [] : await BackupDestination.query().whereIn('id', [...used.keys()]).with('machine').get();

    return {
        machines: machines.length,
        covered: covered.length,
        failed: failed.size,
        schedule: sortByTuple(schedules, (schedule) => [-covered.filter((machine) => machine.backup_schedule === schedule).length])[0] ?? null,
        lastRunAt: lastRun === null ? null : Carbon.parse(lastRun).toIso8601String(),
        sources: sortByTuple(covered, (machine) => [failed.has(machine.id) ? 0 : 1, machine.name])
            .slice(0, GRAPH_SOURCES)
            .map((machine) => ({
                id: machine.id,
                name: machine.name,
                database: onlyDatabases(machine),
                failed: failed.has(machine.id),
            })),
        destinations: sortByTuple(destinations, (destination) => [-(used.get(destination.id) ?? 0), destination.name])
            .slice(0, GRAPH_DESTINATIONS)
            .map((destination) => ({
                id: destination.id,
                name: destination.name,
                logo: destinationLogo(destination),
            })),
    };
}

function onlyDatabases(machine: Machine): boolean {
    const services = machine.backupableServices();
    return services.length > 0 && services.every((service) => (service.kind ?? null) === 'database');
}

function destinationLogo(destination: BackupDestination): string | null {
    if (destination.type !== 's3') {
        const machine = destination.getRelation('machine') as Machine | null;
        return machine?.provider ?? null;
    }
    const endpoint = String(destination.settings?.endpoint ?? '');
    const host = parseUrlHost(endpoint) || endpoint;

    return host === '' ? null : host.split('.').slice(-2).join('.');
}

/**
 * The Railway card, or null when nothing was imported from Railway. Costs and the last sync
 * come only from accounts that still have imported services: another account's last read
 * stays in its settings but is no longer kept fresh.
 */
async function railwayFor(workspace: Workspace): Promise<HomeRailway | null> {
    const services = await ExternalService.query().where('workspace_id', workspace.id).whereHas('railway').with('railway', 'monitor').orderBy('name').get();
    if (services.length === 0) return null;
    const rows = await Promise.all(
        services.map(async (service) => {
            const railway = service.getRelation('railway') as RailwayService;

            return { service, integrationId: railway.integration_id, status: await ExternalServices.status(service), usage: ExternalServices.railwayUsage(railway) };
        }),
    );
    const count = (status: ExternalStatus) => rows.filter((row) => row.status === status).length;

    const imported = new Set(rows.map((row) => row.integrationId));
    const accounts = await Integration.query().where('workspace_id', workspace.id).where('provider', 'railway').orderBy('id').get();
    let syncedAt: string | null = null;
    // Each Railway workspace once: two accounts can see the same one (an account token and a
    // workspace token), and its newest read counts. Kept as JSON: each value is read as saved.
    const costs = new Map<string, Record<string, unknown>>();
    for (const account of accounts) {
        if (!imported.has(account.id)) continue;
        const settings = RailwaySync.settingsOf(account);
        if (settings.syncedAt !== null && Number.isFinite(Date.parse(settings.syncedAt)) && (syncedAt === null || Date.parse(settings.syncedAt) > Date.parse(syncedAt))) {
            syncedAt = settings.syncedAt;
        }
        for (const [id, cost] of Object.entries(settings.costs)) {
            const read: Record<string, unknown> = { ...(cost ?? {}) };
            const had = costs.get(id);
            if (had === undefined || (Date.parse(String(read.at ?? '')) || 0) > (Date.parse(String(had.at ?? '')) || 0)) costs.set(id, read);
        }
    }
    const totals: Record<'current' | 'usage' | 'estimate', number | null> = { current: null, usage: null, estimate: null };
    // Whether every Railway workspace with costs read has its bill too.
    let billed = true;
    let period: HomeRailway['cost']['period'] = null;
    for (const read of costs.values()) {
        const amounts = { current: finite(read.current), usage: finite(read.usage), estimate: finite(read.estimate) };
        if (amounts.current === null && (amounts.usage !== null || amounts.estimate !== null)) billed = false;
        for (const key of ['current', 'usage', 'estimate'] as const) {
            const amount = amounts[key];
            if (amount !== null) totals[key] = RailwayPrices.round((totals[key] ?? 0) + amount);
        }
        period ??= periodOf(read.period);
    }
    if (!billed) totals.current = null;

    return {
        services: rows.length,
        up: count('up'),
        down: count('down'),
        pending: count('pending'),
        paused: count('paused'),
        cost: { ...totals, currency: 'USD', period },
        accounts: accounts.map((account) => ({
            id: account.id,
            label: account.label,
            href: workspace.url(`/integrations/${account.id}`),
            failing: account.status === Integration.FAILING,
        })),
        top: sortByTuple(
            rows.filter((row) => row.usage.cost !== null || row.usage.memoryBytes !== null),
            (row) => [-(row.usage.cost ?? -1), -(row.usage.memoryBytes ?? -1), row.service.name],
        )
            .slice(0, RAILWAY_TOP)
            .map((row) => ({
                name: row.service.name,
                href: workspace.url(`/external-services/${row.service.id}`),
                status: row.status,
                cost: row.usage.cost,
                cpu: row.usage.cpu,
                memoryBytes: row.usage.memoryBytes,
            })),
        syncedAt,
    };
}

/** A Railway workspace's billing period, or null when it didn't say. */
function periodOf(value: unknown): HomeRailway['cost']['period'] {
    if (value === null || typeof value !== 'object') return null;
    const { start, end } = value as Record<string, unknown>;

    return typeof start === 'string' && typeof end === 'string' ? { start, end } : null;
}

async function issuesFor(workspace: Workspace, machines: Machine[], health: WorkspaceHealth, security: Security, monitors: Monitor[], recent: Backup[]): Promise<HomeIssue[]> {
    const issues: HomeIssue[] = [];
    if (security.package !== null && ((Vulnerability.ALERTING as readonly (string | null)[]).includes(security.severity) || security.exploited > 0)) {
        issues.push(securityIssue(workspace, security));
    }

    const fixes = await AgentFix.query().where('workspace_id', workspace.id).where('state', 'needs_approval').latest().limit(20).get();
    if (fixes.length > 0) {
        const title = fixes[0].title;
        issues.push({
            id: 'fixes-waiting',
            severity: WorkspaceHealth.WARNING,
            title: fixes.length === 1 ? t('A fix needs your approval') : t(':count fixes need your approval', { count: fixes.length }),
            detail: title ?? t('An agent found a fix and is waiting for you to approve it.'),
            brief: title ?? t('An agent found a fix and is waiting for you to approve it.'),
            href: route('workspace.fixes.index', { workspace: workspace.slug, fix: fixes[0].id }),
            action: t('Review'),
            since: null,
            machineId: null,
            ask: null,
            dismissible: false,
        });
    }

    const workflowIds = (await workspace.workflows().pluck('id')).map((id) => Number(id));
    const asks = workflowIds.length === 0 ? [] : await WorkflowRun.query().whereIn('workflow_id', workflowIds).where('state', AgentRuns.STATE).with('workflow').latest('id').limit(20).get();
    if (asks.length > 0) {
        const first = asks[0];
        const agentName = AgentRuns.of(first)?.name;
        const detail = t(':agent wants to run :workflow.', { agent: typeof agentName === 'string' ? agentName : t('An agent'), workflow: (await first.related<Workflow>('workflow')).name });
        issues.push({
            id: 'agent-runs-waiting',
            severity: WorkspaceHealth.WARNING,
            title: asks.length === 1 ? t('An agent is waiting for your approval') : t(':count agent runs need your approval', { count: asks.length }),
            detail,
            brief: detail,
            href: route('workspace.workflows.show', { workspace: workspace.slug, workflow: first.workflow_id, run: first.id }),
            action: t('Review'),
            since: null,
            machineId: null,
            ask: null,
            dismissible: false,
        });
    }

    const monitorsById = new Map(monitors.map((monitor) => [monitor.id, monitor]));
    const found = await health.issues(workspace, machines, monitors, recent);
    const linked = new Map<string, { key: string; url: string } | null>();
    const incidents = found.length === 0 ? [] : await IntegrationIncident.query()
        .whereNotNull('open_key')
        .whereNotNull('external_url')
        .whereHas('integration', (q) => q.where('workspace_id', workspace.id))
        .get();
    for (const incident of incidents) linked.set(String(incident.open_key), incident.link());
    for (const issue of found) {
        const m = /^(monitor|machine)-(\d+)-(down|offline)$/.exec(issue.id);
        const source = m === null ? null : `${m[1]}:${m[2]}`;
        issues.push({
            ...issue,
            brief: brief(issue, machines, monitorsById),
            href: workspace.url(issue.href),
            dismissible: true,
            linked: source === null ? null : (linked.get(source) ?? null),
        });
    }

    const rank: Record<string, number> = { [WorkspaceHealth.CRITICAL]: 0, [WorkspaceHealth.WARNING]: 1, [WorkspaceHealth.NOTICE]: 2 };
    issues.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));

    return issues;
}

function securityIssue(workspace: Workspace, security: Security): HomeIssue {
    const cves = security.cves;
    const title =
        cves === 1
            ? t('1 :severity CVE in :package', { severity: String(security.severity), package: String(security.package) })
            : t(':count :severity CVEs in :package', { count: cves, severity: String(security.severity), package: String(security.package) });
    const exploited =
        security.exploited === 1 ? t('One is being exploited.') : security.exploited > 1 ? t(':count are being exploited.', { count: security.exploited }) : null;
    const brief = [exploited, updatesWaiting(security.updates)]
        .filter((part): part is string => part !== null && part !== '')
        .join(' ')
        .trim();

    return {
        id: `security-${security.package}`,
        severity: WorkspaceHealth.WARNING,
        title,
        detail: brief,
        brief,
        href: route('workspace.updates.index', { workspace: workspace.slug }),
        action: t('Review'),
        since: null,
        machineId: null,
        ask: null,
        dismissible: false,
    };
}

function updatesWaiting(updates: number): string | null {
    if (updates === 1) return t('1 security update is waiting.');
    if (updates > 1) return t(':count security updates are waiting.', { count: updates });
    return null;
}

function brief(issue: Issue, machines: Machine[], monitors: Map<number, Monitor>): string {
    const since = issue.since === null ? null : Carbon.parse(issue.since);
    const match = /^(machine|monitor|service)-(\d+)-/.exec(issue.id);
    const kind = match?.[1] ?? null;
    const id = match ? Number(match[2]) : null;

    if (kind === 'machine' && issue.id.endsWith('-offline') && since !== null) {
        return t('Its daemon stopped answering :time.', { time: since.diffForHumans() });
    }
    const machine = kind === 'machine' ? machines.find((m) => m.id === id) : undefined;
    if (kind === 'machine' && issue.id.endsWith('-memory') && machine !== undefined) {
        return t(':used of :total in use.', {
            used: WorkspaceHealth.bytes(Math.trunc(Number(machine.memory_used_mb ?? 0)) * 1048576),
            total: WorkspaceHealth.bytes(Math.trunc(Number(machine.facts?.memory_bytes ?? 0))),
        });
    }
    if (kind === 'monitor') {
        const monitor = id === null ? undefined : monitors.get(id);
        if (monitor !== undefined && issue.id.endsWith('-down')) {
            const error = monitor.last_error ?? t('Checks are failing.');

            return since === null ? error : t(':error Down for :time.', { error, time: since.diffForHumans(null, { syntax: Carbon.DIFF_ABSOLUTE }) });
        }
        if (monitor !== undefined && monitor.ssl_expires_at != null && issue.id.endsWith('-certificate')) {
            return monitor.ssl_expires_at.isPast()
                ? t('It expired on :date.', { date: monitor.ssl_expires_at.format('j M') })
                : t('It expires on :date.', { date: monitor.ssl_expires_at.format('j M') });
        }
    }
    if (kind === 'service' && issue.id.endsWith('-down') && since !== null) {
        return t('It stopped :time.', { time: since.diffForHumans() });
    }

    // preg_split('/(?<=[.!?])\s+/u', ..., 2)[0]: PCRE's \s is ASCII whitespace.
    return issue.detail.split(/(?<=[.!?])[ \t\n\x0B\f\r]+/)[0];
}

export const dismiss: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const { ids } = await req.validate({
        ids: ['required', 'array', 'min:1', 'max:200'],
        'ids.*': ['string', 'max:300'],
    });

    const marked = await new WorkspaceHealth().dismiss(workspace, ids as string[]);
    if (marked > 0) {
        await Activity.record(workspace, 'issues.dismiss', marked === 1 ? '1 item' : `${marked} items`);
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};
