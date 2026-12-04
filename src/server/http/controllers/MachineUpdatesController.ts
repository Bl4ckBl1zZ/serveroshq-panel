/**
 * App\Http\Controllers\MachineUpdatesController (app/Http/Controllers/MachineUpdatesController.php):
 * operating system updates on a machine.
 *
 *   check     POST {workspace}/machines/{machine}/updates/check  workspace.machines.updates.check     #[NotAudited]
 *   install   POST {workspace}/machines/{machine}/updates        workspace.machines.updates.install   #[Audited]
 *   reboot    POST {workspace}/machines/{machine}/reboot         workspace.machines.reboot            #[Audited]
 *   snapshot  GET  {workspace}/machines/{machine}/updates        workspace.machines.updates.snapshot
 *   show      GET  {workspace}/machines/{machine}/updates/{job}  workspace.machines.updates.show
 *
 * The statics report(), packageLine() (PHP `package`) and canPick() are used by
 * PackageUpdates, the MCP tools and SecurityScan.
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { PackageUpdates, type Package } from '@/server/support/Machines/PackageUpdates';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Request } from '../Request';
import { abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    check: NotAudited('A check for updates; installing them is recorded'),
    install: Audited,
    reboot: Audited,
};

const INSTALL_TIMEOUT = 1800;
const REBOOT_QUIET_MINUTES = 10;

export interface UpdatesReport {
    manager: unknown;
    packages: Package[];
    rebootRequired: boolean;
    applied: boolean;
    held: string[];
    complete: boolean;
}

/** PHP's (bool) cast of a decoded JSON value. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value) && value !== '0';
}

const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);

/** MachineUpdatesController::report(). */
export function report(result: Bag): UpdatesReport {
    const [rows, complete] = PackageUpdates.rows(result);

    return {
        manager: result.manager ?? null,
        packages: PackageUpdates.merge(rows),
        rebootRequired: phpBool(result.reboot_required ?? false),
        applied: phpBool(result.applied ?? false),
        held: Array.isArray(result.held) || (result.held !== null && typeof result.held === 'object') ? values(result.held).filter((h): h is string => typeof h === 'string') : [],
        complete,
    };
}

/** MachineUpdatesController::package(): one line of apt's or dnf's list. */
export function packageLine(line: string, security: string[]): { name: string; from: string | null; to: string | null; security: boolean } {
    return PackageUpdates.packageLine(line, security);
}

/** MachineUpdatesController::canPick(): the daemon can install a list of packages. */
export function canPick(machine: Machine): boolean {
    const version = String(machine.daemon_version ?? '').replace(/^v+/, '');

    return /^\d+\.\d+\.\d+/.test(version) && DaemonRelease.compare(version, String(config('daemon.package_install_since') ?? '')) >= 0;
}

export const MachineUpdatesController = { report, package: packageLine, canPick };

async function authorizeFor(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

async function queueJob(machine: Machine, req: Request, kind: string, job: Bag, timeout: number): Promise<JsonResponse> {
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    let record: DaemonJob;
    try {
        record = await queue.queue(machine, req.user<User>() as User, kind, job, null, timeout);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    return json({ jobId: record.id }, 202);
}

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);

    return queueJob(machine, req, 'package_updates', { type: 'package_updates', apply: false, security_only: false }, 300);
};

export const install: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const data = await req.validate(
        {
            security_only: ['required', 'boolean'],
            packages: ['sometimes', 'array', 'min:1', 'max:500'],
            'packages.*': ['string', 'max:200', 'not_regex:/-$/', `regex:${PackageUpdates.NAME_PATTERN_PCRE}`],
        },
        { 'packages.*.not_regex': 'A package name can’t end with a dash.' },
    );

    if ((await PackageUpdates.installing(machine)) !== null) {
        return json({ error: 'Updates are already being installed on this machine.' }, 409);
    }
    if (data.packages !== undefined && !canPick(machine)) {
        return json({ error: 'This machine’s daemon can only install every update. Update it with “sudo serverosd update” to pick which ones.' }, 409);
    }

    const packages = data.packages !== undefined ? [...new Set(values(data.packages).map(String))] : null;
    const [kind, job]: [string, Bag] =
        packages !== null ? ['package_install', { type: 'package_install', packages }] : ['package_updates', { type: 'package_updates', apply: true, security_only: data.security_only }];

    const response = await queueJob(machine, req, kind, job, INSTALL_TIMEOUT);
    if (response.status === 202) {
        await Activity.record(workspace, 'machine.update', machine.name, machine, null, {
            security_only: data.security_only,
            packages: packages !== null ? packages.length : null,
        });
    }

    return response;
};

export const reboot: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);

    const response = await queueJob(machine, req, 'reboot', { type: 'reboot' }, 60);
    if (response.status === 202) {
        if (!machine.inMaintenance()) {
            await machine
                .forceFill({
                    maintenance_until: now().addMinutes(REBOOT_QUIET_MINUTES),
                    maintenance_reason: 'Restarting after updates',
                    maintenance_public: false,
                })
                .save();
        }
        await Activity.record(workspace, 'machine.reboot', machine.name, machine);
    }

    return response;
};

export const snapshot: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);

    return json({ ...(await PackageUpdates.snapshot(machine)), canPick: canPick(machine) });
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id, 404);
    abortUnless([...PackageUpdates.KINDS, 'reboot'].includes(job.kind), 404);

    const result = (job.result ?? []) as Bag | unknown[];
    const empty = Array.isArray(result) ? result.length === 0 : Object.keys(result).length === 0;
    const log = values(job.log ?? []);

    return json({
        state: job.isStale() ? 'stale' : job.state,
        phase: job.phase ?? null,
        log: log.slice(-300),
        error: job.error ?? null,
        canPick: canPick(machine),
        report: ['package_updates', ...PackageUpdates.INSTALL_KINDS].includes(job.kind) && !empty ? report(result as Bag) : null,
    });
};
