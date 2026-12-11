/**
 * App\Support\Machines\PackageUpdates (app/Support/Machines/PackageUpdates.php):
 * a machine's pending OS package updates: what a finished package job found (ingest),
 * the stored rows, and starting a check.
 *
 * MachineUpdatesController::package() (one line of apt's or dnf's list) lives here as
 * packageLine(), so the controller and this module don't import each other.
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { ScheduledInstall } from './PackageRollouts';
import { StaleServices, type MachineRestarts } from './StaleServices';
import { UpdateRestarts, type HeldBack, type MayRestart, type UpdateService } from './UpdateRestarts';

type Bag = Record<string, unknown>;

export interface PackageRow {
    name: string;
    arch: string | null;
    installed: string | null;
    candidate: string;
    security: boolean;
    services: UpdateService[] | null;
}

export interface Package {
    name: string;
    from: string | null;
    to: string;
    security: boolean;
    archs: string[];
    services: UpdateService[] | null;
}

/** PackageUpdates::plan(): what the waiting updates may restart, what's protected and held back, and installs planned for later. */
export interface UpdatesPlan {
    restartsKnown: boolean;
    mayRestart: MayRestart[];
    protected: string[];
    heldBack: HeldBack[];
    scheduled: ScheduledInstall[];
}

const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;

/** PHP 8 `<=>` on two strings: numerically when both are numeric strings, else byte order. */
export function compareStrings(a: string, b: string): number {
    if (NUMERIC.test(a) && NUMERIC.test(b)) return Math.sign(Number(a) - Number(b));
    return Math.sign(Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** mb_substr($s, 0, $max). */
function cut(s: string, max: number): string {
    return Array.from(s).slice(0, max).join('');
}

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object';
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);

/** PHP's (bool) cast of a decoded JSON value. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (isBag(value)) return Object.keys(value).length > 0;
    return Boolean(value) && value !== '0';
}

export class PackageUpdates {
    static readonly phpClass = 'App\\Support\\Machines\\PackageUpdates';

    static readonly INSTALL_KINDS = ['package_install', 'package_install_versions', 'package_add'];

    static readonly KINDS = ['package_updates', 'package_install', 'package_install_versions', 'package_hold', 'package_add'];

    static readonly FOLLOW_UP_SECONDS = 20;

    static readonly CHECK_TIMEOUT = 300;

    // No leading dash (an option) or trailing one (apt reads "nginx-" as remove nginx).
    static readonly NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9+._:~-]*[A-Za-z0-9+._:~])?$/;

    /** NAME_PATTERN as PHP writes it, for `regex:` validation rules. */
    static readonly NAME_PATTERN_PCRE = '/^[A-Za-z0-9](?:[A-Za-z0-9+._:~-]*[A-Za-z0-9+._:~])?$/';

    static readonly VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+~:_-]*$/;

    static readonly VERSION_PATTERN_PCRE = '/^[A-Za-z0-9][A-Za-z0-9.+~:_-]*$/';

    static async ingest(job: DaemonJob, followUp = true): Promise<void> {
        if (job.state !== 'succeeded' || !PackageUpdates.KINDS.includes(job.kind)) {
            return;
        }
        const machine = (await job.related<Machine>('machine'))!;
        const result: Bag = isBag(job.result) && !Array.isArray(job.result) ? (job.result as Bag) : {};

        if (job.kind === 'package_hold') {
            await PackageUpdates.summarise(machine, result);
        } else if (job.kind === 'package_updates' && !phpBool(result.applied ?? false)) {
            await PackageUpdates.replace(machine, result, job);
        } else {
            await PackageUpdates.installed(machine, job, result, followUp);
        }
    }

    private static async replace(machine: Machine, result: Bag, job: DaemonJob): Promise<void> {
        const [rows, complete] = PackageUpdates.rows(result);
        const stamp = now();

        await transaction(async () => {
            // Two checks finishing together would each delete, then each insert: every row twice.
            await Machine.query().whereKey(machine.id).lockForUpdate().first();
            await MachinePackageUpdate.query().where('machine_id', machine.id).delete();
            for (let i = 0; i < rows.length; i += 500) {
                await MachinePackageUpdate.query().insert(
                    rows.slice(i, i + 500).map((row) => ({
                        ...row,
                        services: row.services === null ? null : JSON.stringify(row.services),
                        machine_id: machine.id,
                        created_at: stamp,
                        updated_at: stamp,
                    })),
                );
            }
            await machine.forceFill({ updates_checked_at: job.finished_at ?? stamp, updates_complete: complete }).save();
            await PackageUpdates.summarise(machine, result);
        });
    }

    private static async installed(machine: Machine, job: DaemonJob, result: Bag, followUp: boolean): Promise<void> {
        const command = (isBag(job.command) ? job.command : {}) as Bag;
        const spec: Bag = isBag(command.job) && !Array.isArray(command.job) ? (command.job as Bag) : {};
        const rows = () => MachinePackageUpdate.query().where('machine_id', machine.id);

        if (job.kind === 'package_add') {
            // Nothing waiting changes: it only adds packages.
        } else if (job.kind === 'package_install_versions') {
            const installed = PackageUpdates.versions(isBag(result.installed) ? values(result.installed) : isBag(spec.packages) ? values(spec.packages) : []);
            for (const [name, version] of Object.entries(installed)) {
                await rows().where('name', name).where('candidate', version).delete();
                await rows().where('name', name).update({ installed: version, updated_at: now() });
            }
        } else if (job.kind === 'package_install') {
            const names = values(spec.packages).filter((n): n is string => typeof n === 'string');
            const all = [...names, ...names.map((n) => n.split(':')[0])];
            await rows().whereIn('name', [...new Set(all)]).delete();
        } else if (phpBool(spec.security_only ?? false)) {
            await rows().where('security', true).delete();
        } else {
            await rows().delete();
        }

        await PackageUpdates.summarise(machine, result);

        if (followUp) {
            const { CheckMachineUpdates } = await import('@/server/jobs/CheckMachineUpdates');
            await CheckMachineUpdates.dispatch(machine.id).delay(now().addSeconds(PackageUpdates.FOLLOW_UP_SECONDS));
        }
    }

    private static async summarise(machine: Machine, result: Bag): Promise<void> {
        const stored = await MachinePackageUpdate.query().where('machine_id', machine.id).get();
        const packages = PackageUpdates.merge(
            stored.map((p) => ({ name: p.name, arch: p.arch ?? null, installed: p.installed ?? null, candidate: p.candidate, security: Boolean(p.security), services: null })),
        );

        const changes: Bag = {
            updates_count: packages.length,
            security_updates_count: packages.filter((p) => p.security).length,
        };
        if ('reboot_required' in result) {
            changes.reboot_required = phpBool(result.reboot_required);
        }
        // A report without `restarts` is from a daemon before it (or one rolled
        // back): drop the kept list, so its own reboot answer counts again.
        const restarts = StaleServices.fromResult(result);
        if (restarts !== null || 'reboot_required' in result) {
            changes.restarts = restarts;
        }
        if (isBag(result.held)) {
            const held = [...new Set(values(result.held).filter((n): n is string => typeof n === 'string').map((n) => cut(n, 200)))];
            held.sort(compareStrings);
            changes.held_packages = held.slice(0, 1000);
        }
        if (isBag(result.os) && !Array.isArray(result.os)) {
            const os = result.os as Bag;
            const text = (key: string, max: number): string | null => (typeof os[key] === 'string' && os[key] !== '' ? cut(os[key] as string, max) : null);
            changes.os_release = { id: text('id', 40), version_id: text('version_id', 40), pretty_name: text('pretty_name', 120) };
        }

        await machine.forceFill(changes).save();
    }

    static rows(result: Bag): [PackageRow[], boolean] {
        const rows: PackageRow[] = [];
        if (isBag(result.packages)) {
            for (const pkg of values(result.packages)) {
                if (!isBag(pkg) || typeof pkg.name !== 'string' || typeof pkg.candidate !== 'string' || pkg.name === '' || pkg.candidate === '') {
                    continue;
                }
                rows.push({
                    name: cut(pkg.name, 200),
                    arch: typeof pkg.arch === 'string' && pkg.arch !== '' ? cut(pkg.arch, 40) : null,
                    installed: typeof pkg.installed === 'string' && pkg.installed !== '' ? cut(pkg.installed, 128) : null,
                    candidate: cut(pkg.candidate, 128),
                    security: phpBool(pkg.security ?? false),
                    services: UpdateRestarts.fromPackage(pkg.services ?? null),
                });
            }

            return [PackageUpdates.unique(rows), true];
        }

        const security = values(result.security).filter((s): s is string => typeof s === 'string');
        for (const line of values(result.upgradable).filter((l): l is string => typeof l === 'string')) {
            const pkg = PackageUpdates.packageLine(line, security);
            if (pkg.to === null || pkg.name === '') {
                continue;
            }
            const apt = /^[^/\s]+\/\S+\s+\S+\s+(\S+)/.exec(line);
            const dnf = apt ? null : /^\S+\.(x86_64|aarch64|noarch|i686)\s/.exec(line);
            const arch = apt ? apt[1] : dnf ? dnf[1] : null;
            rows.push({
                name: cut(pkg.name, 200),
                arch,
                installed: pkg.from === null ? null : cut(pkg.from, 128),
                candidate: cut(pkg.to, 128),
                security: pkg.security,
                services: null,
            });
        }

        return [PackageUpdates.unique(rows), false];
    }

    /** MachineUpdatesController::package(): one line of apt's or dnf's list. */
    static packageLine(line: string, security: string[]): { name: string; from: string | null; to: string | null; security: boolean } {
        let isSecurity = security.includes(line);

        const m = /^([^/\s]+)\/\S+\s+(\S+)\s+\S+(?:\s+\[upgradable from:\s*([^\]]+)\])?/.exec(line);
        if (m) {
            return { name: m[1], from: m[3] !== undefined ? m[3].trim() : null, to: m[2], security: isSecurity };
        }

        const trimmed = line.trim();
        const parts = trimmed === '' ? [''] : trimmed.split(/\s+/);
        const name = (parts[0] ?? line).replace(/\.(x86_64|aarch64|noarch|i686)$/, '');
        isSecurity = isSecurity || security.some((s) => String(s).includes(name));

        return { name, from: null, to: parts[1] ?? null, security: isSecurity };
    }

    /** One row per package and architecture, as apt and dnf list them. */
    private static unique(rows: PackageRow[]): PackageRow[] {
        const out = new Map<string, PackageRow>();
        for (const row of rows) {
            const key = `${row.name}\0${row.arch ?? ''}`;
            const seen = out.get(key);
            if (seen !== undefined) {
                seen.security = seen.security || row.security;
                seen.services = PackageUpdates.services(seen.services, row.services);
                continue;
            }
            out.set(key, { ...row });
        }

        return [...out.values()];
    }

    /**
     * One entry per package name. A multiarch machine lists a package once per
     * architecture (libc6 for amd64 and i386); installing by name moves them
     * together, so they're one update to pick, not several with the same name.
     */
    static merge(rows: Iterable<PackageRow>): Package[] {
        const out = new Map<string, Package>();
        for (const row of rows) {
            let entry = out.get(row.name);
            if (entry === undefined) {
                entry = { name: row.name, from: row.installed, to: row.candidate, security: false, archs: [], services: null };
                out.set(row.name, entry);
            }
            entry.security = entry.security || row.security;
            entry.services = PackageUpdates.services(entry.services, row.services ?? null);
            if (row.arch !== null && !entry.archs.includes(row.arch)) entry.archs.push(row.arch);
        }

        return [...out.values()];
    }

    /** Two lists of services as one, each unit once; null only when both are. */
    private static services(a: UpdateService[] | null, b: UpdateService[] | null): UpdateService[] | null {
        if (a === null || b === null) {
            return a ?? b;
        }
        const units = a.map((s) => s.unit);
        const out = [...a];
        for (const service of b) {
            if (!units.includes(service.unit)) {
                out.push(service);
            }
        }

        return out;
    }

    private static versions(list: unknown[]): Record<string, string> {
        const out: Record<string, string> = {};
        for (const entry of list) {
            if (isBag(entry) && typeof entry.name === 'string' && typeof entry.version === 'string') {
                out[entry.name] = entry.version;
            }
        }

        return out;
    }

    static async snapshot(machine: Machine): Promise<{
        checkedAt: string | null;
        complete: boolean;
        rebootRequired: boolean;
        restarts: MachineRestarts | null;
        held: string[];
        os: string | null;
        packages: Package[];
    }> {
        return {
            checkedAt: machine.updates_checked_at?.toIso8601String() ?? null,
            complete: Boolean(machine.updates_complete),
            rebootRequired: machine.needsReboot(),
            restarts: machine.restarts ?? null,
            held: (machine.held_packages ?? []) as string[],
            os: PackageUpdates.osName(machine),
            packages: PackageUpdates.sorted(await PackageUpdates.stored(machine)),
        };
    }

    /**
     * What installing the waiting updates may restart, what this machine
     * protects and so leaves out of automatic installs, and the installs
     * planned for later. A daemon that doesn't say what restarts gives
     * known false and nothing else, as before.
     */
    static async plan(machine: Machine, packages: Package[] | null = null): Promise<UpdatesPlan> {
        const list = packages ?? (await PackageUpdates.stored(machine));
        const protectedUnits = await UpdateRestarts.protected(machine);
        // PackageRollouts imports this module.
        const { PackageRollouts } = await import('./PackageRollouts');

        return {
            restartsKnown: UpdateRestarts.known(list),
            mayRestart: UpdateRestarts.summarise(list),
            protected: protectedUnits,
            heldBack: UpdateRestarts.heldBack(list, protectedUnits),
            scheduled: await PackageRollouts.scheduledOn(machine),
        };
    }

    static async stored(machine: Machine): Promise<Package[]> {
        const rows = await MachinePackageUpdate.query().where('machine_id', machine.id).orderBy('name').orderBy('id').get();

        return PackageUpdates.merge(
            rows.map((p) => ({
                name: p.name,
                arch: p.arch ?? null,
                installed: p.installed ?? null,
                candidate: p.candidate,
                security: Boolean(p.security),
                services: (p.services ?? null) as UpdateService[] | null,
            })),
        );
    }

    /** Security updates first, then by name. */
    static sorted(packages: Package[]): Package[] {
        return [...packages].sort((a, b) => {
            if (a.security !== b.security) return a.security ? -1 : 1;
            return compareStrings(a.name, b.name);
        });
    }

    static osName(machine: Machine): string | null {
        const release = (machine.os_release ?? {}) as Record<string, unknown>;
        if (typeof release.pretty_name === 'string') return release.pretty_name;
        const facts = (machine.facts ?? {}) as Record<string, unknown>;
        const name = `${String(facts.os_name ?? facts.os ?? '')} ${String(facts.os_version ?? '')}`.trim();

        return name === '' ? null : name;
    }

    static releaseKey(machine: Machine): string {
        const release = (machine.os_release ?? {}) as Record<string, unknown>;
        if (typeof release.id === 'string') return `${release.id} ${String(release.version_id ?? '')}`.trim();

        return PackageUpdates.osName(machine) ?? 'unknown';
    }

    static async installing(machine: Machine): Promise<DaemonJob | null> {
        return (
            (await PackageUpdates.active(machine)).find(
                (job) => PackageUpdates.INSTALL_KINDS.includes(job.kind) || (job.kind === 'package_updates' && PackageUpdates.applies(job)),
            ) ?? null
        );
    }

    static async checking(machine: Machine): Promise<DaemonJob | null> {
        return (await PackageUpdates.active(machine)).find((job) => job.kind === 'package_updates' && !PackageUpdates.applies(job)) ?? null;
    }

    private static applies(job: DaemonJob): boolean {
        const command = (isBag(job.command) ? job.command : {}) as Bag;
        const spec = (isBag(command.job) ? command.job : {}) as Bag;
        return phpBool(spec.apply ?? false);
    }

    private static async active(machine: Machine): Promise<DaemonJob[]> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .whereIn('kind', PackageUpdates.KINDS)
            .whereIn('state', ['queued', 'running'])
            .latest()
            .get();

        return jobs.filter((job) => !job.isStale());
    }

    static async check(machine: Machine, as: User | null = null): Promise<DaemonJob | null> {
        const queue = DaemonJobQueue.make();
        let user = as;
        if (user === null) {
            const workspace = await machine.related<Workspace>('workspace');
            user = (await workspace?.related<User | null>('owner')) ?? null;
        }
        if (user === null || (await queue.unavailable(machine)) !== null) {
            return null;
        }
        if ((await PackageUpdates.active(machine)).some((job) => job.kind !== 'package_hold')) {
            return null;
        }

        try {
            return await queue.queue(machine, user, 'package_updates', { type: 'package_updates', apply: false, security_only: false }, null, PackageUpdates.CHECK_TIMEOUT);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);

            return null;
        }
    }
}
