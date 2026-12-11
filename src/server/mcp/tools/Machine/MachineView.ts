/**
 * App\Mcp\Tools\Machine\MachineView (app/Mcp/Tools/Machine/MachineView.php): how the machine
 * tools show a machine (a row in list_machines, all of it in get_machine) and an updates job.
 */
import { config } from '@/server/laravel/config';
import { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { Backup } from '@/server/models/Backup';
import type { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { StatusPage } from '@/server/models/StatusPage';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { report as updatesReport, canPick } from '@/server/http/controllers/MachineUpdatesController';
import { route } from '@/server/http/router';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { MachineDisks } from '@/server/support/Machines/MachineDisks';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { ScheduledTasks } from '@/server/support/ScheduledTasks';
import { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { MachinePolicyRefs } from './MachinePolicyRefs';

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);
/** PHP's (bool) of a decoded JSON value. */
const phpBool = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isBag(v) ? Object.keys(v).length > 0 : Boolean(v) && v !== '0');

function megabytes(bytes: unknown): number | null {
    const n = typeof bytes === 'number' ? bytes : typeof bytes === 'string' && bytes.trim() !== '' ? Number(bytes) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.round(n / 1048576) : null;
}

/** PHP round($x, 1). */
const round1 = (n: number): number => Math.round(n * 10) / 10;

function statusUrl(slug: string): string {
    return String(config('app.url') ?? '').replace(/\/+$/, '') + route('status.show', slug, false);
}

export const MachineView = {
    phpClass: 'App\\Mcp\\Tools\\Machine\\MachineView',

    UPDATE_KINDS: ['package_updates', 'package_install', 'package_install_versions', 'package_hold', 'package_add', 'reboot'],

    async row(machine: Machine, context: McpContext): Promise<Bag> {
        return {
            ...(await Present.machine(machine, context)),
            region: machine.region ?? null,
            tier: machine.tier ?? null,
            osUpdates: MachineView.updateSummary(machine),
        };
    },

    updateSummary(machine: Machine): Bag {
        const checked = machine.updates_checked_at ?? null;
        return {
            checkedAt: checked?.toIso8601String() ?? null,
            waiting: checked === null ? null : machine.updates_count,
            security: checked === null ? null : machine.security_updates_count,
            rebootRequired: machine.needsReboot(),
            servicesToRestart: (machine.restarts?.services ?? []).map((s) => s.unit),
            held: machine.held_packages ?? [],
            complete: machine.updates_complete,
        };
    },

    async detail(machine: Machine, context: McpContext): Promise<Bag> {
        const facts = isBag(machine.facts) ? (machine.facts as Bag) : {};
        const windows = await MaintenanceWindow.query().where('machine_id', machine.id).whereIn('state', ['scheduled', 'active']).with('creator').orderBy('starts_at').limit(10).get();
        const planned: Bag[] = [];
        for (const window of windows) planned.push(await window.toCard());
        const groups = ServiceGroup.onMachine(await machine.serviceGroups().orderBy('name').get(), machine.id);
        const tasks = (await ScheduledTasks.for(machine)).map((task) => {
            const t = { ...(task as unknown as Bag), service: isBag((task as unknown as Bag).service) ? (((task as unknown as Bag).service as Bag).key ?? null) : null };
            return Object.fromEntries(Object.entries(t).filter(([, value]) => value !== null && value !== undefined));
        });

        return {
            ...(await MachineView.row(machine, context)),
            maintenance: machine.inMaintenance()
                ? { until: machine.maintenance_until!.toIso8601String(), reason: machine.maintenance_reason ?? null, public: machine.maintenance_public }
                : null,
            plannedMaintenance: planned,
            connectedAt: machine.created_at?.toIso8601String() ?? null,
            policy: await MachineView.policy(machine),
            facts: MachineView.facts(machine, facts),
            usage: MachineView.usage(machine, facts),
            services: await MachineView.services(machine, context),
            serviceGroups: groups.map((g: ServiceGroup) => ({ id: g.id, name: g.name, services: g.servicesOn(machine.id).length })),
            backups: await MachineView.backups(machine),
            statusPage: await MachineView.statusPage(machine, context),
            updates: await MachineView.lastUpdates(machine),
            recentJobs: await MachineView.recentJobs(machine),
            scheduledTasks: tasks,
            settingsUrl: context.url(`/machines/${machine.id}/settings`),
        };
    },

    async policy(machine: Machine): Promise<Bag> {
        const { policy, from } = await MachinePolicies.resolve(machine);

        return {
            ...(await MachinePolicyRefs.present(policy)),
            from,
            waitingToReachMachine: machine.policy_pending,
            daemonCanFollowAll: DaemonJobQueue.canFollowPolicy(machine),
        };
    },

    updatesJob(machine: Machine, job: DaemonJob, logLines = 60): Bag {
        const result = isBag(job.result) ? (job.result as Bag) : Array.isArray(job.result) ? {} : {};
        let report: Bag | null = null;
        if (['package_updates', 'package_install', 'package_install_versions'].includes(job.kind) && Object.keys(result).length > 0) {
            const normal = updatesReport(result);
            const packages = normal.packages;
            report = {
                manager: result.manager ?? null,
                total: packages.length,
                securityCount: packages.filter((p) => p.security).length,
                packages: packages.slice(0, 500),
                rebootRequired: normal.rebootRequired,
                applied: phpBool(result.applied ?? false),
                held: list(Array.isArray(result.held) || isBag(result.held) ? result.held : []).filter((h): h is string => typeof h === 'string'),
            };
        }
        const log = list(job.log ?? []);
        const command = isBag(job.command) ? (job.command as Bag) : {};
        const inner = isBag(command.job) ? command.job : {};

        return {
            jobId: job.id,
            kind: job.kind,
            check: job.kind === 'package_updates' && !phpBool(inner.apply ?? false),
            state: job.isStale() ? 'stale' : job.state,
            finished: McpContext.FINISHED.includes(job.state),
            phase: job.phase ?? null,
            log: logLines > 0 ? log.slice(-logLines) : [],
            logLines: log.length,
            error: job.error ?? null,
            canPick: canPick(machine),
            report,
            createdAt: job.created_at?.toIso8601String() ?? null,
            finishedAt: job.finished_at?.toIso8601String() ?? null,
        };
    },

    facts(machine: Machine, facts: Bag): Bag {
        const hosting = isBag(facts.hosting) ? facts.hosting : {};
        const boot = facts.boot_ts ?? null;

        return {
            hostname: facts.hostname ?? null,
            os: facts.os_name ?? facts.os ?? null,
            osVersion: facts.os_version ?? null,
            kernel: facts.kernel ?? null,
            arch: facts.arch ?? null,
            cpuCores: facts.cpu_cores ?? null,
            cpuModel: facts.cpu_model ?? null,
            memoryTotalMb: megabytes(facts.memory_bytes ?? null),
            docker: machine.hasDocker(),
            dockerVersion: facts.docker_version ?? null,
            initSystem: facts.init_system ?? null,
            timezone: facts.timezone ?? null,
            bootedAt: typeof boot === 'number' && Number.isInteger(boot) && boot > 0 ? Carbon.createFromTimestamp(boot).toIso8601String() : null,
            hosting: {
                provider: hosting.provider ?? machine.provider ?? null,
                region: hosting.region ?? null,
                zone: hosting.zone ?? null,
                instanceType: hosting.instance_type ?? null,
            },
            interfaces: list(facts.interfaces ?? [])
                .filter((i): i is Bag => isBag(i) && typeof i.name === 'string')
                .slice(0, 16)
                .map((i) => ({ name: i.name, addresses: (Array.isArray(i.addresses) ? i.addresses : i.addresses === undefined || i.addresses === null ? [] : [i.addresses]).filter((a): a is string => typeof a === 'string') })),
        };
    },

    usage(machine: Machine, facts: Bag): Bag {
        const reporting = machine.isReporting();
        const memoryTotal = megabytes(facts.memory_bytes ?? null);
        const devices = new Map<string, Bag>();
        for (const disk of list(facts.disks ?? [])) {
            if (isBag(disk) && typeof disk.mount === 'string') devices.set(disk.mount, disk);
        }
        const volumes = machine.volumes();
        const known: { mount: string; used: number | null; total: number; device: unknown; fsType: unknown }[] =
            volumes.length > 0
                ? volumes.map((d) => ({ ...d, device: devices.get(d.mount)?.device ?? null, fsType: devices.get(d.mount)?.fs_type ?? null }))
                : MachineDisks.facts(facts).map((d) => ({ mount: d.mount, used: null, total: d.total_bytes, device: d.device || null, fsType: d.fs_type || null }));

        const disks = known.slice(0, 16).map((disk) => ({
            mount: disk.mount,
            device: disk.device,
            fsType: disk.fsType,
            totalGb: disk.total > 0 ? round1(disk.total / 1024 ** 3) : null,
            usedGb: disk.used === null ? null : round1(disk.used / 1024 ** 3),
            percent: disk.used !== null && disk.total > 0 ? Math.min(100, Math.floor((disk.used / disk.total) * 100)) : null,
        }));
        const used = machine.memory_used_mb ?? null;

        return {
            readingAt: machine.readingAt()?.toIso8601String() ?? null,
            cpuPercent: reporting ? (machine.cpu_percent ?? null) : null,
            memoryUsedMb: reporting ? used : null,
            memoryTotalMb: memoryTotal,
            memoryPercent: reporting && memoryTotal !== null && used !== null ? Math.min(100, Math.floor((used / memoryTotal) * 100)) : null,
            diskPercent: reporting ? machine.fullestDisk() : null,
            disks,
        };
    },

    async services(machine: Machine, context: McpContext): Promise<Bag> {
        const services = await context.services(machine);
        const inventory = isBag(machine.inventory) ? (machine.inventory as Bag) : {};
        const scanned = inventory.scanned_at ?? null;
        const notRunning = services.filter((s) => (s.status ?? 'unknown') !== 'running');
        const byStatus = new Map<string, number>();
        for (const s of services) {
            const status = typeof s.status === 'string' ? s.status : 'unknown';
            byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
        }
        // countBy()->sortDesc(): by count, most first (a stable sort keeps ties in first-seen order).
        const sorted = [...byStatus.entries()].sort((a, b) => b[1] - a[1]);

        return {
            total: services.length,
            byStatus: Object.fromEntries(sorted),
            containers: services.filter((s) => String(s.key).startsWith('docker:')).length,
            managed: services.filter((s) => isBag(s.details) && s.details.managed === 'true').length,
            notRunning: notRunning.slice(0, 15).map((s) => ({ key: s.key, name: ServiceLabels.display(machine, s), status: s.status ?? 'unknown' })),
            lastScannedAt: typeof scanned === 'number' && Number.isInteger(scanned) ? Carbon.createFromTimestamp(scanned).toIso8601String() : null,
            hint: 'list_services shows each service.',
        };
    },

    async backups(machine: Machine): Promise<Bag> {
        const destination = await machine.related<BackupDestination | null>('backupDestination');
        const last = await Backup.query().where('machine_id', machine.id).orderByDesc('id').first();

        return {
            schedule: machine.backup_schedule ?? 'off',
            keep: BackupRunner.keeps(machine),
            destination:
                destination === null
                    ? null
                    : { id: destination.id, name: destination.name, type: destination.type, where: await destination.describe(), status: destination.status },
            lastBackupAt: machine.last_backup_at?.toIso8601String() ?? null,
            lastRun:
                last === null
                    ? null
                    : {
                          service: last.service_name,
                          state: last.state,
                          trigger: last.trigger,
                          finishedAt: last.finished_at?.toIso8601String() ?? null,
                          error: last.error === null || last.error === undefined ? null : Str.limit(String(last.error), 300),
                      },
            backupableServices: machine.backupableServices().length,
        };
    },

    async statusPage(machine: Machine, context: McpContext): Promise<Bag> {
        const page = await machine.related<StatusPage | null>('statusPage');
        page?.setRelation('machine', machine);
        const fleet = await context.workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');

        return {
            planAllows: context.workspace.hasStatusPages(),
            own: page === null ? null : { slug: page.slug, title: page.title ?? null, enabled: page.enabled, public: page.public, live: await page.live(), url: statusUrl(page.slug) },
            fleet:
                fleet === null
                    ? null
                    : {
                          slug: fleet.slug,
                          live: await fleet.live(),
                          showsThisMachine: machine.uid !== null && machine.uid !== undefined && (await fleet.covers(machine)),
                          url: statusUrl(fleet.slug),
                      },
        };
    },

    async lastUpdates(machine: Machine): Promise<Bag | null> {
        const job = await DaemonJob.query()
            .where('machine_id', machine.id)
            .whereIn('kind', ['package_updates', 'package_install'])
            .where('state', 'succeeded')
            .orderByDesc('created_at')
            .first();
        if (job === null) return null;

        const report = MachineView.updatesJob(machine, job, 0).report as Bag | null;

        return {
            jobId: job.id,
            checkedAt: (job.finished_at ?? job.updated_at)?.toIso8601String() ?? null,
            waiting: report === null || report.applied ? null : report.total,
            security: report === null || report.applied ? null : report.securityCount,
            applied: report?.applied ?? false,
            rebootRequired: report?.rebootRequired ?? false,
            hint: 'get_updates_result with this jobId lists the packages.',
        };
    },

    async recentJobs(machine: Machine): Promise<Bag[]> {
        const jobs = await DaemonJob.query().where('machine_id', machine.id).whereNotIn('kind', ['discover', 'database_query']).orderByDesc('created_at').limit(10).get();

        return jobs.map((job) => ({
            id: job.id,
            kind: job.kind,
            service: job.service ?? null,
            state: job.isStale() ? 'stale' : job.state,
            phase: job.phase ?? null,
            error: isBag(job.error) || Array.isArray(job.error) ? Str.limit(String((job.error as Bag).message ?? ''), 300) : null,
            createdAt: job.created_at?.toIso8601String() ?? null,
            finishedAt: job.finished_at?.toIso8601String() ?? null,
        }));
    },
};
