/**
 * App\Http\Controllers\UpdatesController (app/Http/Controllers/UpdatesController.php): the
 * Updates page, waiting OS updates across the workspace's machines, rollouts and holds.
 *
 *   index          GET    {workspace}/updates                      workspace/Updates
 *   check          POST   {workspace}/updates/check                #[Audited]
 *   storeRollout   POST   {workspace}/updates/rollouts             #[Audited]
 *   showRollout    GET    {workspace}/updates/rollouts/{rollout}
 *   cancelRollout  DELETE {workspace}/updates/rollouts/{rollout}   #[Audited]
 *   hold           POST   {workspace}/updates/holds                #[Audited]
 *
 * packages() (the list of waiting updates by package) is also used by list_package_updates.
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { inertia } from '@/server/http/inertia';
import { MachineResource } from '@/server/http/resources/MachineResource';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { PackageRollout } from '@/server/models/PackageRollout';
import type { User } from '@/server/models/User';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';
import { PackageHolds } from '@/server/support/Machines/PackageHolds';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { StaleServices } from '@/server/support/Machines/StaleServices';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { canPick } from './MachineUpdatesController';

export const audit: ControllerAudit = {
    check: Audited,
    storeRollout: Audited,
    cancelRollout: Audited,
    hold: Audited,
};

const RESTART_PATTERN = /^(linux-(image|modules|headers|generic|virtual|kvm|aws|azure|gcp|oracle|lowlatency)|kernel(-core|-modules)?$|libc6$|glibc$|dbus$|dbus-broker$|intel-microcode$|amd64-microcode$|linux-firmware$)/;

const SEVERITY_ORDER: Record<string, number> = Object.fromEntries(Vulnerability.SEVERITIES.map((severity, i) => [severity, i]));

export interface Fixes {
    severity: string;
    count: number;
    exploited: number;
    epss: number | null;
    cves: Record<string, unknown>[];
}

export interface UpdatePackage {
    name: string;
    security: boolean;
    machineIds: number[];
    versions: { version: string | null; release: string; os: string | null; machineIds: number[] }[];
    installed: string[];
    heldOn: number[];
    on: { id: number; installed: string | null; candidate: string | null }[];
    restartAfterInstall: boolean;
    fixes: Fixes | null;
}

/** PHP's <=> on [rank, -cvss, cve] lists. */
function compareVulnerabilities(a: Vulnerability, b: Vulnerability): number {
    return a.rank() - b.rank() || -(a.cvss ?? 0) - -(b.cvss ?? 0) || (a.cve < b.cve ? -1 : a.cve > b.cve ? 1 : 0);
}

/** Each known vulnerability under every package name it covers. */
async function fixesByPackage(findings: MachineVulnerability[]): Promise<Map<string, Map<number, Vulnerability>>> {
    const by = new Map<string, Map<number, Vulnerability>>();
    for (const finding of findings) {
        const vulnerability = (await finding.related<Vulnerability>('vulnerability'))!;
        for (const name of new Set([finding.source, ...((finding.packages ?? []) as string[])])) {
            if (!by.has(name)) by.set(name, new Map());
            by.get(name)!.set(finding.vulnerability_id, vulnerability);
        }
    }
    return by;
}

function fixes(given: Vulnerability[]): Fixes | null {
    if (given.length === 0) return null;
    const vulnerabilities = [...given].sort(compareVulnerabilities);
    const worst = Math.min(...vulnerabilities.map((v) => SEVERITY_ORDER[v.severity] ?? 9));
    const epss = vulnerabilities.map((v) => v.epss).filter((e): e is number => e !== null && e !== undefined);

    return {
        severity: Vulnerability.SEVERITIES[worst] ?? 'unknown',
        count: vulnerabilities.length,
        exploited: vulnerabilities.filter((v) => v.exploited).length,
        epss: epss.length === 0 ? null : Math.max(...epss),
        cves: vulnerabilities.slice(0, 12).map((v) => ({ cve: v.cve, title: v.title, severity: v.severity, cvss: v.cvss, epss: v.epss, exploited: v.exploited, url: v.url() })),
    };
}

function worst(given: Fixes | null): number {
    return given === null ? 9 : (SEVERITY_ORDER[given.severity] ?? 9);
}

/** UpdatesController::packages(): the waiting updates by package, most urgent first. */
export async function packages(machines: Machine[], rows: MachinePackageUpdate[], findings: MachineVulnerability[] | null = null): Promise<UpdatePackage[]> {
    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    const held = new Map<string, number[]>();
    for (const machine of machines) {
        for (const name of (machine.held_packages ?? []) as string[]) {
            if (!held.has(name)) held.set(name, []);
            held.get(name)!.push(machine.id);
        }
    }
    const known = await fixesByPackage(findings ?? []);

    const groups = new Map<string, MachinePackageUpdate[]>();
    for (const row of rows) {
        if (!groups.has(row.name)) groups.set(row.name, []);
        groups.get(row.name)!.push(row);
    }

    const out = new Map<string, UpdatePackage>();
    for (const [name, group] of groups) {
        const byVersion = new Map<string, MachinePackageUpdate[]>();
        for (const row of group) {
            const key = String(row.candidate ?? '') + '|' + PackageUpdates.releaseKey(byId.get(row.machine_id)!);
            if (!byVersion.has(key)) byVersion.set(key, []);
            byVersion.get(key)!.push(row);
        }
        const versions = [...byVersion.values()].map((same) => {
            const first = byId.get(same[0].machine_id)!;
            return {
                version: same[0].candidate ?? null,
                release: PackageUpdates.releaseKey(first),
                os: PackageUpdates.osName(first),
                machineIds: [...new Set(same.map((row) => row.machine_id))],
            };
        });
        // sortByDesc(count): stable, most machines first.
        versions.sort((a, b) => b.machineIds.length - a.machineIds.length);

        const seen = new Set<number>();
        const on: UpdatePackage['on'] = [];
        for (const row of group) {
            if (seen.has(row.machine_id)) continue;
            seen.add(row.machine_id);
            on.push({ id: row.machine_id, installed: row.installed ?? null, candidate: row.candidate ?? null });
        }

        out.set(name, {
            name,
            security: group.some((row) => row.security === true),
            machineIds: [...new Set(group.map((row) => row.machine_id))],
            versions,
            installed: [...new Set(group.map((row) => row.installed).filter((v): v is string => typeof v === 'string' && v !== '' && v !== '0'))],
            heldOn: held.get(name) ?? [],
            on,
            restartAfterInstall: RESTART_PATTERN.test(name),
            fixes: fixes([...(known.get(name)?.values() ?? [])]),
        });
    }

    for (const [name, ids] of held) {
        if (!out.has(name)) {
            out.set(name, { name, security: false, machineIds: [], versions: [], installed: [], heldOn: ids, on: [], restartAfterInstall: false, fixes: null });
        }
    }

    return [...out.values()].sort(
        (a, b) =>
            Number(b.security) - Number(a.security) ||
            worst(a.fixes) - worst(b.fixes) ||
            b.machineIds.length - a.machineIds.length ||
            (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
}



type Bag = Record<string, unknown>;

const ts = (d: { toIso8601String(): string } | null | undefined): string | null => (d == null ? null : d.toIso8601String());

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machines = await workspace.machines().with('tags').orderBy('name').get();
    const ids = machines.map((m) => m.id);
    const rows = await MachinePackageUpdate.query().whereIn('machine_id', ids).orderBy('name').select('machine_id', 'name', 'installed', 'candidate', 'security').get();
    const findings = await MachineVulnerability.query().whereIn('machine_id', ids).whereNull('resolved_at').with('vulnerability').get();
    const checking = [
        ...new Set(
            (
                await DaemonJob.query()
                    .whereIn('machine_id', ids)
                    .whereIn('kind', PackageUpdates.KINDS)
                    .whereIn('state', ['queued', 'running'])
                    .where('updated_at', '>=', now().subMinutes(DaemonJob.STALE_AFTER_MINUTES))
                    .pluck<number>('machine_id')
            ).map(Number),
        ),
    ];
    const list = await packages(machines, rows, findings);

    const rollouts = await PackageRollout.query().where('workspace_id', workspace.id).with('creator').latest().latest('id').limit(30).get();
    const tags = [];
    for (const tag of await workspace.tags().get()) {
        const machineIds: number[] = [];
        for (const machine of machines) if (await machine.hasTag(tag.id)) machineIds.push(machine.id);
        if (machineIds.length > 0) tags.push({ ...tag.toPageProps(), machineIds });
    }
    const view = req.query.view;

    return inertia('workspace/Updates', {
        workspace: await workspace.toPageProps(),
        summary: summary(machines, rows),
        security: await security(rows, findings, machines),
        machines: await Promise.all(machines.map((machine) => machineProps(machine))),
        packages: list,
        checking,
        rollouts: await Promise.all(rollouts.map((r) => PackageRollouts.summary(r))),
        rollout: await current(workspace),
        tags,
        containers: await ImageUpdates.present(machines),
        commandsEnabled: Boolean(config('daemon.commands_enabled')),
        view: typeof view === 'string' && ['packages', 'machines', 'containers', 'rollouts'].includes(view) ? view : null,
    });
};

/** The rollout the summary card follows: one still going, else the newest. */
async function current(workspace: Workspace): Promise<Bag | null> {
    const rollout = await PackageRollout.query()
        .where('workspace_id', workspace.id)
        .orderByRaw(sql`case when state in ('running', 'pending', 'paused') then 0 else 1 end`)
        .latest('id')
        .first();

    return rollout === null ? null : PackageRollouts.detail(rollout);
}

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageMachines', workspace);

    let queued = 0;
    const machines = await workspace.machines().whereNotNull('uid').get();
    for (const machine of machines) {
        if (machine.isOnline() && (await PackageUpdates.check(machine, user)) !== null) queued++;
    }
    if (queued === 0) {
        const reason =
            machines.length === 0
                ? 'No machines are connected yet.'
                : config('daemon.commands_enabled')
                  ? 'No machine could be checked: they’re offline, or busy with updates already.'
                  : await DaemonJobQueue.make().unavailable(machines[0]);

        return json({ error: reason }, 409);
    }
    await Activity.record(workspace, 'updates.check_all', null, null, user, { machines: queued });

    return json({ queued }, 202);
};

export const storeRollout: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageMachines', workspace);

    const rollout = await PackageRollouts.make().create(workspace, user, req.all() as Bag);

    return json({ rollout: await PackageRollouts.summary(rollout) }, 201);
};

export const showRollout: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const rollout = req.routeParameter<PackageRollout>('rollout');
    abortUnless(rollout.workspace_id === workspace.id, 404);

    return json({ rollout: await PackageRollouts.detail(rollout) });
};

export const cancelRollout: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const rollout = req.routeParameter<PackageRollout>('rollout');
    abortUnless(rollout.workspace_id === workspace.id, 404);
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageMachines', workspace);

    if (!(PackageRollout.OPEN as readonly string[]).includes(rollout.state)) {
        return json({ error: 'That rollout has already finished.' }, 409);
    }
    await PackageRollouts.make().cancel(rollout, user);

    return json({ rollout: await PackageRollouts.detail((await rollout.fresh()) ?? rollout) });
};

export const hold: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        packages: ['required', 'array', 'min:1', 'max:200'],
        'packages.*': ['string', 'max:200', `regex:${PackageUpdates.NAME_PATTERN_PCRE}`],
        machines: ['required', 'array', 'min:1', 'max:2000'],
        'machines.*': ['integer'],
        hold: ['required', 'boolean'],
    });

    const machines = await workspace
        .machines()
        .whereNotNull('uid')
        .whereIn('id', Object.values(data.machines as object).map(Number))
        .orderBy('name')
        .get();
    abortIf(machines.length === 0, 404);

    const result = await new PackageHolds().apply(workspace, user, machines, [...new Set(Object.values(data.packages as object).map(String))], phpBool(data.hold));

    return json(result, result.queued.length === 0 ? 409 : 202);
};

function phpBool(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

function minMax(dates: (import('@/server/laravel/carbon').Carbon | null | undefined)[], pick: 'min' | 'max'): string | null {
    const present = dates.filter((d): d is import('@/server/laravel/carbon').Carbon => d != null);
    if (present.length === 0) return null;
    const sorted = [...present].sort((a, b) => a.getTime() - b.getTime());
    return (pick === 'min' ? sorted[0] : sorted[sorted.length - 1]).toIso8601String();
}

function summary(machines: Machine[], rows: MachinePackageUpdate[]): Bag {
    const checked = machines.filter((m) => m.updates_checked_at != null);
    // A package listed once per architecture is still one update on that machine.
    const perMachine = (row: MachinePackageUpdate) => `${row.machine_id}|${row.name}`;

    return {
        updates: new Set(rows.map(perMachine)).size,
        packages: new Set(rows.map((r) => r.name)).size,
        security: new Set(rows.filter((r) => r.security == true).map(perMachine)).size,
        machines: new Set(rows.map((r) => r.machine_id)).size,
        total: machines.length,
        unchecked: machines.length - checked.length,
        rebootRequired: machines.filter((m) => m.needsReboot()).length,
        restartNeeded: machines.filter((m) => m.needsReboot() || StaleServices.count(m) > 0).length,
        held: new Set(machines.flatMap((m) => (m.held_packages ?? []) as string[])).size,
        checkedAt: minMax(checked.map((m) => m.updates_checked_at), 'min'),
        newestCheck: minMax(checked.map((m) => m.updates_checked_at), 'max'),
    };
}

async function machineProps(machine: Machine): Promise<Bag> {
    return {
        id: machine.id,
        name: machine.name,
        provider: machine.provider,
        ip: machine.ip_address,
        os: PackageUpdates.osName(machine),
        release: PackageUpdates.releaseKey(machine),
        online: machine.isOnline(),
        connection: MachineResource.connection(machine),
        tagIds: await machine.tagIds(),
        updates: machine.updates_count,
        security: machine.security_updates_count,
        rebootRequired: machine.needsReboot(),
        staleServices: StaleServices.count(machine),
        checkedAt: ts(machine.updates_checked_at),
        complete: machine.updates_complete,
        held: machine.held_packages ?? [],
        canVersions: DaemonJobQueue.canInstallVersions(machine),
        canPick: canPick(machine),
    };
}

/** Known vulnerabilities the waiting updates fix, by severity. */
async function security(rows: MachinePackageUpdate[], findings: MachineVulnerability[], machines: Machine[]): Promise<Bag> {
    const secure = rows.filter((r) => r.security == true);
    const byId = new Map<number, Vulnerability>();
    for (const f of findings) {
        const v = (await f.related<Vulnerability>('vulnerability'))!;
        if (!byId.has(v.id)) byId.set(v.id, v);
    }
    const vulnerabilities = [...byId.values()];
    const fixes = await fixesByPackage(findings);
    const names = [...new Set(rows.map((r) => r.name))];
    const levels: Record<string, Bag> = {};
    for (const severity of ['critical', 'high', 'medium', 'low']) {
        const named = names.filter((name) => [...(fixes.get(name)?.values() ?? [])].some((v) => v.severity === severity));
        const at = vulnerabilities.filter((v) => v.severity === severity);
        levels[severity] = { cves: at.length, exploited: at.filter((v) => v.exploited == true).length, packages: named };
    }

    return {
        updates: secure.length,
        packages: new Set(secure.map((r) => r.name)).size,
        cves: vulnerabilities.length,
        exploited: vulnerabilities.filter((v) => v.exploited == true).length,
        levels,
        scannedAt: minMax(machines.map((m) => m.vulns_scanned_at), 'max'),
    };
}

export const UpdatesController = { packages, index, check, storeRollout, showRollout, cancelRollout, hold };
