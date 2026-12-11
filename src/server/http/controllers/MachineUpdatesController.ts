/**
 * App\Http\Controllers\MachineUpdatesController (app/Http/Controllers/MachineUpdatesController.php):
 * operating system updates on a machine.
 *
 *   check     POST {workspace}/machines/{machine}/updates/check  workspace.machines.updates.check     #[NotAudited]
 *   install   POST {workspace}/machines/{machine}/updates        workspace.machines.updates.install   #[Audited]
 *   restart   POST {workspace}/machines/{machine}/updates/restart workspace.machines.updates.restart  #[Audited]
 *   protect   PUT  {workspace}/machines/{machine}/updates/protected workspace.machines.updates.protect #[Audited]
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
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { PackageUpdates, type Package } from '@/server/support/Machines/PackageUpdates';
import { StaleServices, type MachineRestarts } from '@/server/support/Machines/StaleServices';
import { UpdateRestarts } from '@/server/support/Machines/UpdateRestarts';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Request } from '../Request';
import { abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    check: NotAudited('A check for updates; installing them is recorded'),
    install: Audited,
    restart: Audited,
    protect: Audited,
    reboot: Audited,
};

const INSTALL_TIMEOUT = 1800;
const REBOOT_QUIET_MINUTES = 10;

export interface UpdatesReport {
    manager: unknown;
    packages: Package[];
    rebootRequired: boolean;
    restarts: MachineRestarts | null;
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
const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
/** PHP's (bool) of a validated `boolean` field. */
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

/** MachineUpdatesController::report(). */
export function report(result: Bag): UpdatesReport {
    const [rows, complete] = PackageUpdates.rows(result);
    const restarts = StaleServices.fromResult(result);

    return {
        manager: result.manager ?? null,
        packages: PackageUpdates.merge(rows),
        rebootRequired: restarts !== null ? restarts.reboot.length > 0 : phpBool(result.reboot_required ?? false),
        restarts,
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

/** What a restart_stale job reports: the units that didn't come back, and what's still stale after it. */
function restartsReport(result: Bag): { failed: { unit: string; message: string | null }[]; after: MachineRestarts | null } {
    const restarted = Array.isArray(result.restarted) || (result.restarted !== null && typeof result.restarted === 'object') ? values(result.restarted) : [];

    return {
        failed: restarted
            .filter((r): r is Bag => r !== null && typeof r === 'object' && !Array.isArray(r) && typeof (r as Bag).unit === 'string' && !phpBool((r as Bag).ok ?? false))
            .map((r) => ({ unit: String(r.unit), message: typeof r.message === 'string' ? Array.from(r.message).slice(0, 300).join('') : null })),
        after: StaleServices.fromResult(result),
    };
}

export const MachineUpdatesController = { report, package: packageLine, canPick };

async function authorizeFor(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

/** MachineUpdatesController::busy(). */
async function busy(machine: Machine): Promise<boolean> {
    return (await PackageUpdates.installing(machine)) !== null;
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
            at: ['sometimes', 'nullable', 'date', 'after:now', 'before:' + now().addDays(60).toIso8601String()],
            confirm_protected: ['sometimes', 'boolean'],
        },
        {
            'packages.*.not_regex': 'A package name can’t end with a dash.',
            'at.after': 'Pick a time in the future.',
            'at.before': 'Pick a time within the next 60 days.',
        },
    );

    if (data.packages !== undefined && !canPick(machine)) {
        return json({ error: 'This machine’s daemon can only install every update. Update it with “sudo serverosd update” to pick which ones.' }, 409);
    }
    const packages = data.packages !== undefined ? [...new Set(values(data.packages).map(String))] : null;
    const stored = await PackageUpdates.stored(machine);

    if (filled(data.at ?? null)) {
        return schedule(req, workspace, machine, data, packages, stored);
    }

    if (await busy(machine)) {
        return json({ error: 'Updates are already being installed on this machine.' }, 409);
    }

    // By hand, an update that may restart a protected service still
    // installs, once the person has said yes to that service by name.
    const securityOnly = bool(data.security_only);
    const installing = stored.filter((p) => (packages !== null ? packages.includes(p.name) : !securityOnly || p.security));
    const held = UpdateRestarts.heldBack(installing, await UpdateRestarts.protected(machine));
    const units = [...new Set(held.flatMap((h) => h.units))];
    if (held.length > 0 && !bool(data.confirm_protected ?? false)) {
        return json(
            {
                error: 'This may restart ' + units.join(' and ') + ', which this machine protects. Confirm to install it anyway.',
                heldBack: held,
            },
            409,
        );
    }

    const [kind, job]: [string, Bag] =
        packages !== null ? ['package_install', { type: 'package_install', packages }] : ['package_updates', { type: 'package_updates', apply: true, security_only: data.security_only }];

    const response = await queueJob(machine, req, kind, job, INSTALL_TIMEOUT);
    if (response.status === 202) {
        const meta: Bag = {
            security_only: data.security_only,
            packages: packages !== null ? packages.length : null,
            protected: held.length > 0 ? units : null,
        };
        await Activity.record(workspace, 'machine.update', machine.name, machine, null, Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null)));
    }

    return response;
};

/**
 * Install at a later time: a rollout of one machine, so it waits, runs
 * and can be cancelled like any other, and leaves out updates that may
 * restart a protected service.
 */
async function schedule(req: Request, workspace: Workspace, machine: Machine, data: Bag, given: string[] | null, stored: Package[]): Promise<JsonResponse> {
    if (machine.uid === null || machine.uid === undefined) {
        return json({ error: 'This machine isn’t connected yet.' }, 409);
    }
    let packages = given;
    if (packages === null && bool(data.security_only)) {
        packages = stored.filter((p) => p.security).map((p) => p.name);
        if (packages.length === 0) {
            return json({ error: 'No security updates are waiting here.' }, 409);
        }
    }

    const rollouts = PackageRollouts.make();
    const rollout = await rollouts.create(workspace, req.user<User>() as User, {
        all: packages === null,
        packages: packages === null ? [] : packages.map((name) => ({ name })),
        mode: 'latest',
        machines: [machine.id],
        reboot: 'never',
        scheduled_for: data.at,
        name: 'Updates on ' + machine.name,
    });

    return json(
        {
            rollout: await PackageRollouts.summary(rollout),
            mayRestart: await PackageRollouts.upcoming(rollout, machine),
            heldBack: await PackageRollouts.held(rollout, machine, stored),
        },
        201,
    );
}

/** The services an automatic or scheduled install here mustn't restart. */
export const protect: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const data = await req.validate(UpdateRestarts.rules('services'));

    const services = UpdateRestarts.clean(data.services ?? []);
    await machine.forceFill({ protected_services: services.length === 0 ? null : services }).save();
    await Activity.record(workspace, 'machine.protect_services', machine.name, machine, null, {
        services: machine.protected_services ?? [],
    });

    return json(await PackageUpdates.plan(machine));
};

/** Restart the services still running files an update replaced, so it applies without a reboot. */
export const restart: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const data = await req.validate({
        include: ['sometimes', 'array', 'max:20'],
        'include.*': ['string', `regex:${StaleServices.UNIT_PATTERN_PCRE}`],
    });

    if (await busy(machine)) {
        return json({ error: 'Updates are being installed on this machine. Restart once they’re done.' }, 409);
    }
    const job = StaleServices.job(machine, data.include !== undefined ? values(data.include).map(String) : []);
    if (job === null) {
        return json({ error: 'Nothing on this machine is waiting for a restart.' }, 409);
    }

    const response = await queueJob(machine, req, StaleServices.KIND, { ...job }, StaleServices.TIMEOUT);
    if (response.status === 202) {
        await Activity.record(workspace, 'machine.restart_services', machine.name, machine, null, {
            services: job.units.map((u) => u.replace(/\.service$/, '')).slice(0, 20),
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

    return json({ ...(await PackageUpdates.snapshot(machine)), ...(await PackageUpdates.plan(machine)), canPick: canPick(machine) });
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id, 404);
    abortUnless([...PackageUpdates.KINDS, StaleServices.KIND, 'reboot'].includes(job.kind), 404);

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
        restarts: job.kind === StaleServices.KIND && !empty ? restartsReport(result as Bag) : null,
    });
};
