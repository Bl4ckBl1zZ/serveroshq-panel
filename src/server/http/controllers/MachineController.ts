/**
 * App\Http\Controllers\MachineController (app/Http/Controllers/MachineController.php).
 *
 *   index    GET    {workspace}/machines            workspace.machines.index   (workspace/Machines)
 *   show     GET    {workspace}/machines/{machine}  workspace.machines.show    (workspace/MachineShow)
 *   destroy  DELETE {workspace}/machines/{machine}  workspace.machines.destroy  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Tags } from '@/server/support/Tags/Tags';
// show()
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { blank } from '@/server/config/helpers';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { MachineSample } from '@/server/models/MachineSample';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { ProjectNode } from '@/server/models/ProjectNode';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { User } from '@/server/models/User';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { FileJobs } from '@/server/support/Files/FileJobs';
import { Firewall } from '@/server/support/Firewall';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { Installs } from '@/server/support/Imports/Installs';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { TailscaleDevices } from '@/server/support/Integrations/Tailscale/TailscaleDevices';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { MachineReadmes } from '@/server/support/Machines/Readme/MachineReadmes';
import { SshAccess } from '@/server/support/Machines/SshAccess';
import { ScheduledTasks } from '@/server/support/ScheduledTasks';
import { SavedViews } from '@/server/support/SavedViews/SavedViews';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { Impersonation } from '../impersonation';
import { Inertia, inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import { MachineResource } from '../resources/MachineResource';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { destroy: Audited };

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    let views: ReturnType<typeof SavedViews.props> | undefined;
    const saved = () => views ??= SavedViews.props(req, workspace, 'machines');

    let counted: number | null = null;

    // Props are built in this order, so the machines come first and the workspace can count them.
    return inertia('workspace/Machines', {
        machines: async () => {
            // ServerOS's agent machines live on the Agents side.
            const machines = await workspace.countedMachines().with('tags').orderBy('name').get();
            counted = machines.length;

            return (await MachineResource.collection(machines).resolve()).map((machine) => ({
                ...machine,
                inventory: MachineResource.listInventory(machine.inventory as Record<string, unknown> | null),
            }));
        },
        workspace: () => workspace.toPageProps(counted),
        tags: () => Tags.forPage(workspace),
        savedViews: async () => (await saved()).savedViews,
        activeView: async () => (await saved()).activeView,
        fleetStatus: async () => ({ live: Boolean(await (await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage'))?.live()) }),
    });
};

const RANGES: Record<string, number> = { '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800, '30d': 2592000 };

/** GET {workspace}/machines/{machine} and {workspace}/machines/{machine}/{tab}. */
export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);

    const tab = req.routeParameter<string | null>('tab', null) ?? null;
    // The route is behind auth.
    const user = req.user<User>() as User;
    const defaultTab = tab === null && (await MachineReadmes.opensFirst(machine, user)) ? 'readme' : 'overview';
    const onReadme = tab === 'readme' || defaultTab === 'readme';
    if (onReadme && !Impersonation.active(req)) {
        await MachineReadmes.seen(machine, user);
    }
    const readme = () => new MachineReadmes().page(machine, user);

    const asked = req.queryParam<unknown>('range');
    const rangeKey = Array.isArray(asked) || (asked !== null && typeof asked === 'object') ? 'Array' : String(asked ?? '');
    const range = Object.hasOwn(RANGES, rangeKey) ? rangeKey : '24h';
    const seesConsole = await Gate.allows('manageMachines', workspace);
    const consoleLock = new ConsoleLock(req.session());

    const plannedMaintenance = await MaintenanceWindow.query()
        .where('machine_id', machine.id)
        .whereIn('state', ['scheduled', 'active'])
        .with({ creator: (query) => query.select('id', 'name') }) // creator:id,name
        .orderBy('starts_at')
        .limit(10)
        .get();

    return inertia('workspace/MachineShow', {
        workspace: await workspace.toPageProps(),
        machine: {
            ...(await new MachineResource(machine).resolve()),
            firewall: Firewall.view(machine),
            serviceStats: { ...machine.serviceStatsNow() },
            otherProcesses: machine.otherProcessesNow(),
            plannedMaintenance: await Promise.all(plannedMaintenance.map((w) => w.toCard())),
        },
        recent: () => MachineSample.history(machine, 3600),
        day: () => MachineSample.history(machine, RANGES['24h']),
        live: () => live(machine),
        traffic: () => MachineSample.monthTraffic(machine),
        overview: () => overview(machine),
        range,
        history: Inertia.optional(() => MachineSample.history(machine, RANGES[range])),
        scheduled: () => ScheduledTasks.for(machine),
        issues: () => new WorkspaceHealth().forMachine(machine),
        defaultTab,
        readme: onReadme ? readme : Inertia.optional(readme),
        access: () => SshAccess.view(workspace, machine, req.user<User>()),
        cloudServer: () => (seesConsole ? CloudServers.machineProps(machine) : null),
        dockerCleanup: async () => (await MachinePolicies.for(machine)).docker_cleanup,
        tailnet: () => (seesConsole ? TailscaleDevices.machineProps(machine) : null),
        importPlatform: async () => ((await Gate.allows('manageSettings', workspace)) ? Installs.on(machine) : null),
        // The workspace's groups that hold something here, each with only what is on this machine.
        serviceGroups: async () => {
            const shown = ServiceGroup.onMachine(await ServiceGroup.of(workspace), machine.id);

            return shown.map((group) => group.toMachineProps(machine.id, shown));
        },
        // The external services this machine's services use, and what the readme's Link dialog offers.
        externalServices: async () => ({
            linked: await ExternalServices.forMachine(machine),
            options: await ExternalServices.options(workspace),
            services: await ExternalServices.linkable(machine),
        }),
        templates: Inertia.defer(() => new ServiceTemplateCatalog().toPageProps(machine)),
        deployEnabled: Boolean(config('daemon.commands_enabled')) && !blank(config('daemon.gateway_internal_url')),
        deployWorkflows: async () => ({
            available: workspace.hasAutomations(),
            count: await workspace.workflows().whereIn('trigger', ['webhook', 'deploy.finished']).count(),
        }),
        jobs: () => recentJobs(machine, seesConsole),
        files: async () => ({
            places: await FileJobs.places(machine),
            maxWrite: FileJobs.MAX_WRITE_BYTES,
            maxRead: FileJobs.MAX_READ_BYTES,
        }),
        consoleLock: async () => ({
            twoFactorEnabled: !(await consoleLock.requiresSetup(user)),
            authenticator: user.hasEnabledTwoFactorAuthentication(),
            passkey: await consoleLock.passkeyWorks(user),
            unlockedUntil: consoleLock.unlockedUntil()?.toIso8601String() ?? null,
            minutes: ConsoleLock.MINUTES,
        }),
    });
};

/**
 * The twenty newest jobs, without their logs. Succeeded release logs are
 * most of the page, and nothing reads them until a log is opened.
 */
async function recentJobs(machine: Machine, seesConsole: boolean): Promise<Record<string, unknown>[]> {
    const jobs = await DaemonJob.query()
        .where('machine_id', machine.id)
        .whereNotIn('kind', ['discover', 'database_query', ...FileJobs.KINDS])
        .latest()
        .limit(20)
        .select('id', 'machine_id', 'kind', 'service', 'command', 'state', 'phase', 'progress', 'result', 'error', 'held', 'created_at', 'updated_at')
        .get();

    for (const job of jobs) job.setRelation('machine', machine);

    const withLog = jobs.filter((job) => (job.kind === 'service_exec' ? seesConsole : ['failed', 'timed_out', 'refused'].includes(job.state)));

    if (withLog.length > 0) {
        const logs = new Map(
            (
                await DaemonJob.query()
                    .whereKey(withLog.map((job) => job.id))
                    .select('id', 'log')
                    .get()
            ).map((row) => [row.id, row]),
        );
        for (const job of withLog) job.setAttribute('log', logs.get(job.id)?.log ?? []);
    }

    return Promise.all(jobs.map((job) => job.toPageProps(seesConsole, job.kind === 'service_exec')));
}

async function overview(machine: Machine): Promise<Record<string, unknown>> {
    const backups = await Backup.query().where('machine_id', machine.id).with('machine', 'destination').latest('id').limit(20).get();
    const packages = await PackageUpdates.stored(machine);

    return {
        projects: await ProjectNode.query().where('machine_id', machine.id).select('project_id').distinct().count('project_id'),
        updates: {
            count: machine.updates_count ?? null,
            security: machine.security_updates_count ?? null,
            checkedAt: machine.updates_checked_at?.toIso8601String() ?? null,
            rebootRequired: machine.needsReboot(),
            packages: PackageUpdates.sorted(packages).slice(0, 200),
            ...(await PackageUpdates.plan(machine, packages)),
        },
        backup: {
            schedule: machine.backup_schedule ?? null,
            destination: (await machine.related<{ name: string } | null>('backupDestination'))?.name ?? null,
        },
        backups: await Promise.all(backups.map((backup) => backup.toPageProps())),
    };
}

async function live(machine: Machine): Promise<Record<string, unknown>> {
    const reporting = machine.isReporting();
    const readAt = machine.readingAt();

    return {
        cpu: reporting ? (machine.cpu_percent ?? null) : null,
        memoryMb: reporting ? (machine.memory_used_mb ?? null) : null,
        load: !reporting || machine.load_1 == null || machine.load_5 == null || machine.load_15 == null ? null : [machine.load_1, machine.load_5, machine.load_15],
        processes: reporting ? (machine.processes ?? null) : null,
        networkIn: reporting ? (machine.net_rx_rate ?? null) : null,
        networkOut: reporting ? (machine.net_tx_rate ?? null) : null,
        at: machine.telemetry_ts == null ? null : Carbon.createFromTimestamp(machine.telemetry_ts).toIso8601String(),
        last:
            reporting || readAt === null
                ? null
                : {
                      at: readAt.toIso8601String(),
                      cpu: machine.cpu_percent ?? null,
                      memoryMb: machine.memory_used_mb ?? null,
                  },
    };
}

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const moving = await MachineMoves.blocksRemoval(machine);
    if (moving !== null) {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'error', message: moving });

        return back();
    }

    const name = machine.name;
    await Activity.record(workspace, 'machine.remove', name);
    await machine.delete();

    Inertia.flash('toast', { type: 'success', message: `Removed ${name}.` });

    return toRoute('workspace.machines.index', workspace.slug);
};
