/**
 * App\Support\Machines\PackageRollouts (app/Support/Machines/PackageRollouts.php): installing
 * chosen updates across many machines, a batch at a time, each machine's install followed by
 * `updates:tick` every minute (and a restart when asked and needed).
 *
 *   const rollout = await PackageRollouts.make().create(workspace, user, { packages: [{ name: 'openssl' }], mode: 'latest' });
 *   await PackageRollouts.make().tick();   // how many rollouts it looked at
 */
import { transaction } from '@/server/db';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { canPick } from '@/server/http/controllers/MachineUpdatesController';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ValidationException, Validator } from '@/server/laravel/validation';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { PackageRollout } from '@/server/models/PackageRollout';
import { PackageRolloutMachine } from '@/server/models/PackageRolloutMachine';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { PackageUpdates, type Package } from './PackageUpdates';
import { UpdateRestarts, type HeldBack } from './UpdateRestarts';

type Bag = Record<string, unknown>;

export interface RolloutPackage {
    name: string;
    version: string | null;
}

/** PackageRollouts::scheduledOn(): an install planned for later that includes a machine. */
export interface ScheduledInstall {
    id: number;
    name: string;
    scheduledFor: string | null;
    machines: number;
    everything: boolean;
    packages: number;
    by: string | null;
}

export interface RolloutPlan {
    data: Bag;
    packages: RolloutPackage[];
    machines: Machine[];
    everything: boolean;
}

const INSTALL_TIMEOUT = 1800;
const REBOOT_QUIET_MINUTES = 10;
const REBOOT_PATIENCE_MINUTES = 15;

const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

/** "a, b and c", at most five named. */
function list(given: string[]): string {
    const items = [...given];
    const shown = items.slice(0, 5);
    const rest = items.length - shown.length;
    if (rest > 0) return shown.join(', ') + ' and ' + rest + ' more';
    const last = shown.pop();

    return shown.length === 0 ? String(last ?? '') : shown.join(', ') + ' and ' + last;
}

function title(packages: RolloutPackage[], everything: boolean): string {
    if (everything) return 'Every waiting update';
    const names = packages.map((p) => p.name + (packages.length === 1 && p.version !== null ? ' ' + p.version : ''));
    if (names.length > 3) return names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more';

    return list(names);
}

function jobError(job: DaemonJob | null): string {
    if (job === null || job.error === null || job.error === undefined || typeof job.error !== 'object') return '';
    return String((job.error as Bag).message ?? '')
        .trim()
        .replace(/\.+$/, '');
}

function countBy(targets: PackageRolloutMachine[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const target of targets) counts[target.state] = (counts[target.state] ?? 0) + 1;
    return counts;
}

export class PackageRollouts {
    static readonly phpClass = 'App\\Support\\Machines\\PackageRollouts';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): PackageRollouts {
        return app.make<PackageRollouts>(PackageRollouts.phpClass, () => new PackageRollouts());
    }

    static rules(): Record<string, unknown[]> {
        return {
            all: ['sometimes', 'boolean'],
            packages: ['sometimes', 'array', 'max:500'],
            'packages.*': ['array'],
            'packages.*.name': ['required', 'string', 'max:200', 'regex:' + PackageUpdates.NAME_PATTERN_PCRE],
            'packages.*.version': ['nullable', 'string', 'max:128', 'regex:' + PackageUpdates.VERSION_PATTERN_PCRE],
            mode: ['required', 'in:' + PackageRollout.MODES.join(',')],
            allow_downgrade: ['sometimes', 'boolean'],
            machines: ['sometimes', 'nullable', 'array', 'max:2000'],
            'machines.*': ['integer'],
            batch_size: ['nullable', 'integer', 'min:1', 'max:1000'],
            stop_on_failure: ['sometimes', 'boolean'],
            reboot: ['sometimes', 'in:' + PackageRollout.REBOOTS.join(',')],
            scheduled_for: ['nullable', 'date', 'after:now', 'before:' + now().addDays(60).toIso8601String()],
            name: ['nullable', 'string', 'max:120'],
        };
    }

    static messages(): Record<string, string> {
        return {
            'packages.*.name.regex': 'Package names are letters, digits and + . _ : ~ -, and can’t start with a dash.',
            'packages.*.version.regex': 'Versions are letters, digits and . + ~ : _ -, and can’t start with a dash.',
            'scheduled_for.after': 'Pick a time in the future.',
            'scheduled_for.before': 'Pick a time within the next 60 days.',
        };
    }

    async create(workspace: Workspace, by: User, input: Bag): Promise<PackageRollout> {
        const { data, packages, machines, everything } = await this.plan(workspace, input);

        const rollout = await transaction(async () => {
            const made = await PackageRollout.query().create({
                workspace_id: workspace.id,
                created_by: by.id,
                name: filled(data.name) ? String(data.name).trim() : title(packages, everything),
                packages,
                mode: data.mode,
                allow_downgrade: data.mode === 'exact' && bool(data.allow_downgrade ?? false),
                batch_size: data.batch_size ?? null,
                stop_on_failure: data.stop_on_failure === undefined ? true : bool(data.stop_on_failure),
                reboot: data.reboot ?? 'never',
                scheduled_for: data.scheduled_for !== undefined && data.scheduled_for !== null ? Carbon.parse(String(data.scheduled_for)) : null,
                state: 'pending',
            });
            for (const [position, machine] of machines.entries()) {
                await PackageRolloutMachine.query().create({ package_rollout_id: made.id, machine_id: machine.id, position, state: 'pending' });
            }

            return made;
        });

        const meta: Bag = {
            machines: machines.length,
            packages: everything ? null : packages.length,
            mode: rollout.mode,
            batch: rollout.batch_size ?? null,
            reboot: rollout.reboot === 'if_required' ? true : null,
            scheduled_for: rollout.scheduled_for?.toIso8601String() ?? null,
        };
        await Activity.record(
            workspace,
            'updates.rollout',
            rollout.name,
            null,
            by,
            Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null && v !== undefined)),
        );

        if (rollout.scheduled_for === null || rollout.scheduled_for === undefined) {
            await this.advance(rollout);
        }

        return (await rollout.fresh()) ?? rollout;
    }

    async plan(workspace: Workspace, input: Bag): Promise<RolloutPlan> {
        const data = await Validator.make(input, PackageRollouts.rules(), PackageRollouts.messages()).validate();
        const everything = bool(data.all ?? false);
        const exact = data.mode === 'exact';

        const chosen = new Map<string, RolloutPackage>();
        for (const raw of Array.isArray(data.packages) ? (data.packages as Bag[]) : []) {
            const name = String(raw.name);
            if (!chosen.has(name)) {
                chosen.set(name, { name, version: exact && typeof raw.version === 'string' && raw.version !== '' ? raw.version : null });
            }
        }
        const packages = [...chosen.values()];
        if (everything && (exact || packages.length > 0)) {
            throw ValidationException.withMessages({ packages: 'Every waiting update goes to the latest versions: leave packages out.' });
        }
        if (!everything && packages.length === 0) {
            throw ValidationException.withMessages({ packages: 'Pick at least one package.' });
        }
        const unversioned = packages.filter((p) => p.version === null).map((p) => p.name);
        if (exact && unversioned.length > 0) {
            throw ValidationException.withMessages({ packages: 'Pick a version for ' + list(unversioned) + '.' });
        }

        const ids = Array.isArray(data.machines) ? (data.machines as unknown[]).map((id) => Math.trunc(Number(id))) : null;
        const machines = await this.machines(
            workspace,
            ids,
            everything,
            packages.map((p) => p.name),
        );
        if (exact) {
            await this.checkVersions(machines, packages);
        }

        return { data, packages, machines, everything };
    }

    private async machines(workspace: Workspace, ids: number[] | null, everything: boolean, names: string[]): Promise<Machine[]> {
        const query = () => workspace.machines().whereNotNull('uid').orderBy('name');
        if (ids !== null && ids.length > 0) {
            const unique = [...new Set(ids)];
            const machines = await query().whereIn('id', unique).get();
            if (machines.length !== unique.length) {
                throw ValidationException.withMessages({ machines: 'Some of those machines aren’t in this workspace, or have no daemon.' });
            }
            return machines;
        }

        const machines = everything
            ? await query().where('updates_count', '>', 0).get()
            : await query()
                  .whereIn('id', (await MachinePackageUpdate.query().whereIn('name', names).pluck<number>('machine_id')).map(Number))
                  .get();
        if (machines.length === 0) {
            throw ValidationException.withMessages({ machines: 'No machine has these updates waiting.' });
        }

        return machines;
    }

    private async checkVersions(machines: Machine[], packages: RolloutPackage[]): Promise<void> {
        const rows = await MachinePackageUpdate.query()
            .whereIn(
                'machine_id',
                machines.map((m) => m.id),
            )
            .whereIn(
                'name',
                packages.map((p) => p.name),
            )
            .get();
        const grouped = new Map<string, MachinePackageUpdate[]>();
        for (const row of rows) {
            const key = row.machine_id + '|' + row.name;
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key)!.push(row);
        }

        const problems: string[] = [];
        for (const p of packages) {
            const without = machines.filter((machine) => !(grouped.get(machine.id + '|' + p.name) ?? []).some((row) => row.candidate === p.version || row.installed === p.version));
            if (without.length > 0) {
                problems.push(`${p.name} ${p.version} isn’t offered on ` + list(without.map((m) => m.name)) + '.');
            }
        }
        if (problems.length > 0) {
            throw ValidationException.withMessages({
                packages: problems.join(' ') + ' Exact versions come from what each machine’s last check found, so pick machines on the same OS release.',
            });
        }
    }

    async cancel(rollout: PackageRollout, by: User): Promise<void> {
        if (!(PackageRollout.OPEN as readonly string[]).includes(rollout.state)) return;
        await transaction(async () => {
            await rollout.forceFill({ state: 'cancelled', finished_at: now() }).save();
            await rollout.targets().where('state', 'pending').update({ state: 'skipped', outcome: 'Cancelled before its turn.', finished_at: now() });
        });
        await Activity.record(rollout.workspace_id, 'updates.rollout_cancel', rollout.name, null, by);
    }

    async tick(): Promise<number> {
        let count = 0;
        const due = await PackageRollout.query()
            .where((q) =>
                q.where('state', 'running').orWhere((q2) =>
                    q2.where('state', 'pending').where((q3) => q3.whereNull('scheduled_for').orWhere('scheduled_for', '<=', now())),
                ),
            )
            .orderBy('id')
            .get();
        for (const rollout of due) {
            await this.advance(rollout);
            count++;
        }

        const orphans = await PackageRolloutMachine.query()
            .where('state', 'running')
            .whereHas('rollout', (q) => q.where('state', 'cancelled'))
            .with('rollout', 'machine')
            .get();
        for (const target of orphans) {
            await this.progress(target, (await target.related<PackageRollout>('rollout'))!);
        }

        return count;
    }

    /** One at a time per rollout: create() and updates:tick can both reach a pending one. */
    async advance(rollout: PackageRollout): Promise<void> {
        await Cache.lock(`package-rollouts:${rollout.id}`, 600).get(async () => {
            if ((await rollout.fresh()) === null) return;
            await this.advanceLocked(await rollout.refresh());
        });
    }

    private async advanceLocked(rollout: PackageRollout): Promise<void> {
        if (rollout.state === 'pending') {
            if (rollout.scheduled_for !== null && rollout.scheduled_for !== undefined && rollout.scheduled_for.isFuture()) return;
            await rollout.forceFill({ state: 'running', started_at: now() }).save();
        }
        if (rollout.state !== 'running') return;

        const targets = await rollout.targets().with('machine').get();
        for (const target of targets.filter((t) => t.state === 'running')) {
            await this.progress(target, rollout);
        }
        if (targets.some((t) => t.state === 'running')) return;

        const failed = rollout.stop_on_failure ? targets.find((t) => t.state === 'failed') : undefined;
        if (failed !== undefined) {
            const machine = (await failed.related<Machine>('machine'))!;
            await rollout
                .targets()
                .where('state', 'pending')
                .update({ state: 'skipped', outcome: 'Not started: the rollout stopped after ' + machine.name + ' failed.', finished_at: now() });
            await this.finish(rollout);
            return;
        }

        for (;;) {
            const pending = targets.filter((t) => t.state === 'pending');
            if (pending.length === 0) {
                await this.finish(rollout);
                return;
            }
            let busy = false;
            for (const target of pending.slice(0, rollout.batch_size ?? pending.length)) {
                busy = !['done', 'skipped'].includes(await this.start(target, rollout)) || busy;
            }
            if (busy) return;
        }
    }

    private async mayAct(rollout: PackageRollout, machine: Machine, user: User): Promise<boolean> {
        if (machine.workspace_id !== rollout.workspace_id) return false;
        const workspace = await Workspace.query().find(rollout.workspace_id);

        return workspace !== null && (await workspace.allows(user, WorkspacePermission.ManageMachines));
    }

    private async start(target: PackageRolloutMachine, rollout: PackageRollout): Promise<string> {
        const machine = (await target.related<Machine>('machine'))!;
        const user = await rollout.related<User | null>('creator');
        let skip = (why: string) => this.settle(target, 'skipped', why);

        if (machine.workspace_id !== rollout.workspace_id) {
            return skip('The machine moved to another workspace.');
        }
        if (user === null || !(await this.mayAct(rollout, machine, user))) {
            return skip('Whoever started the rollout has left the workspace or can’t manage machines any more, so nothing was run.');
        }
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) {
            return skip(reason);
        }
        if ((await PackageUpdates.installing(machine)) !== null) {
            return 'waiting';
        }

        const waiting = await MachinePackageUpdate.query().where('machine_id', machine.id).get();
        let install: RolloutPackage[];
        let kind: string;
        let job: Bag;
        const chosen = (rollout.packages ?? []) as RolloutPackage[];
        // Updates that may restart a service this machine protects stay
        // waiting (and still alert, if they're for security).
        const stored = await PackageUpdates.stored(machine);
        const wanted = rollout.everything() ? stored.map((p) => p.name) : chosen.map((p) => p.name);
        const held = UpdateRestarts.heldBack(stored, await UpdateRestarts.protected(machine)).filter((h) => wanted.includes(h.name));
        const heldNames = held.map((h) => h.name);
        target.held_back = held.length === 0 ? null : held;
        if (held.length > 0) {
            skip = (why: string) => this.settle(target, 'skipped', why + ' ' + UpdateRestarts.heldText(held));
        }

        if (rollout.mode === 'exact') {
            if (!DaemonJobQueue.canInstallVersions(machine)) {
                return skip('Daemon too old for exact versions. Update it first with “sudo serverosd update”.');
            }
            install = [];
            const gone: string[] = [];
            for (const p of chosen) {
                if (heldNames.includes(p.name)) {
                    continue;
                }
                const rows = waiting.filter((row) => row.name === p.name);
                if (rows.some((row) => row.candidate === p.version)) {
                    install.push({ name: p.name, version: String(p.version) });
                } else if (!rows.some((row) => row.installed === p.version)) {
                    gone.push(p.name + ' ' + p.version);
                }
            }
            if (install.length === 0) {
                if (gone.length > 0) return skip(list(gone) + ' isn’t offered here any more.');
                if (held.length > 0) return this.settle(target, 'skipped', UpdateRestarts.heldText(held));

                return this.settle(target, 'done', 'Already on these versions.');
            }
            [kind, job] = ['package_install_versions', { type: 'package_install_versions', packages: install, allow_downgrade: rollout.allow_downgrade }];
        } else if (rollout.everything() && held.length === 0) {
            install = [];
            [kind, job] = ['package_updates', { type: 'package_updates', apply: true, security_only: false }];
        } else {
            const there = new Set(waiting.map((row) => row.name));
            const names = [...new Set(wanted.filter((name) => there.has(name) && !heldNames.includes(name)))];
            if (names.length === 0) {
                return held.length > 0 ? this.settle(target, 'skipped', UpdateRestarts.heldText(held)) : skip('None of these updates were waiting here.');
            }
            if (!canPick(machine)) {
                return skip('Daemon too old to install chosen packages. Update it first with “sudo serverosd update”.');
            }
            install = names.map((name) => ({ name, version: null }));
            [kind, job] = ['package_install', { type: 'package_install', packages: names }];
        }
        const installing = rollout.everything() && held.length === 0 ? stored.map((p) => p.name) : install.map((p) => p.name);
        const restarts = UpdateRestarts.summarise(stored.filter((p) => installing.includes(p.name))).map((r) => r.unit);

        let record: DaemonJob;
        try {
            record = await this.queue.queue(machine, user, kind, job, null, INSTALL_TIMEOUT);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
            return this.settle(target, 'failed', 'Couldn’t start the install: ' + e.message);
        }
        await target
            .forceFill({ state: 'running', job_id: record.id, started_at: now(), installed: install, restarts: restarts.length === 0 ? null : restarts.slice(0, 50), outcome: null })
            .save();

        return 'running';
    }

    private async progress(target: PackageRolloutMachine, rollout: PackageRollout): Promise<void> {
        const machine = (await target.related<Machine>('machine'))!;
        if (machine.workspace_id !== rollout.workspace_id) {
            await this.settle(target, 'skipped', 'The machine moved to another workspace.');
            return;
        }

        if (target.reboot_job_id !== null && target.reboot_job_id !== undefined) {
            const reboot = await DaemonJob.query().find(target.reboot_job_id);
            if (reboot === null || ['failed', 'refused', 'cancelled'].includes(reboot.state)) {
                await this.settle(target, 'failed', 'Installed, but the restart didn’t start: ' + (jobError(reboot) || 'the daemon refused it') + '.');
            } else if (machine.isOnline() && machine.connected_at !== null && machine.connected_at !== undefined && machine.connected_at.gt(reboot.created_at!)) {
                await this.settle(target, 'done', 'Installed, and back after a restart.');
            } else if (reboot.created_at!.lt(now().subMinutes(REBOOT_PATIENCE_MINUTES))) {
                await this.settle(target, 'failed', `Installed, but not back ${REBOOT_PATIENCE_MINUTES} minutes after the restart. Check it in your provider’s console.`);
            }
            return;
        }

        const job = target.job_id === null || target.job_id === undefined ? null : await DaemonJob.query().find(target.job_id);
        if (job === null) {
            await this.settle(target, 'failed', 'The install went missing.');
            return;
        }
        if (job.isStale()) {
            await this.settle(target, 'failed', 'The machine stopped answering during the install.');
            return;
        }
        if (['failed', 'timed_out', 'refused', 'cancelled'].includes(job.state)) {
            await this.settle(target, 'failed', 'The install didn’t finish: ' + (jobError(job) || job.state.replaceAll('_', ' ')) + '.');
            return;
        }
        if (job.state !== 'succeeded') return;

        const result = job.result !== null && typeof job.result === 'object' && !Array.isArray(job.result) ? (job.result as Bag) : {};
        if (Array.isArray(result.installed) || (result.installed !== null && typeof result.installed === 'object')) {
            target.installed = Object.values(result.installed as Bag)
                .map((p) =>
                    p !== null && typeof p === 'object' && typeof (p as Bag).name === 'string'
                        ? { name: (p as Bag).name as string, version: typeof (p as Bag).version === 'string' ? ((p as Bag).version as string) : null }
                        : null,
                )
                .filter((p): p is RolloutPackage => p !== null);
        }
        const needsRestart = Boolean(result.reboot_required ?? false) && result.reboot_required !== '0';
        if (!needsRestart) {
            await this.settle(target, 'done', 'Installed.');
            return;
        }
        if (rollout.reboot !== 'if_required') {
            await this.settle(target, 'done', 'Installed. A restart is needed to finish.');
            return;
        }
        if (rollout.state !== 'running') {
            await this.settle(target, 'done', 'Installed. Not restarted, as the rollout was cancelled.');
            return;
        }

        const creator = await rollout.related<User | null>('creator');
        let reason: string | null =
            creator === null || !(await this.mayAct(rollout, machine, creator))
                ? 'whoever started the rollout has left the workspace or can’t manage machines any more'
                : await this.queue.unavailable(machine);
        if (reason === null) {
            try {
                const reboot = await this.queue.queue(machine, creator!, 'reboot', { type: 'reboot' }, null, 60);
                if (!machine.inMaintenance()) {
                    await machine
                        .forceFill({ maintenance_until: now().addMinutes(REBOOT_QUIET_MINUTES), maintenance_reason: 'Restarting after updates', maintenance_public: false })
                        .save();
                }
                await Activity.record(rollout.workspace_id, 'machine.reboot', machine.name, machine, creator);
                await target.forceFill({ reboot_job_id: reboot.id, outcome: 'Installed. Restarting.' }).save();
                return;
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
                reason = e.message;
            }
        }
        await this.settle(target, 'done', 'Installed. A restart is needed, but it couldn’t be sent: ' + reason.replace(/\.+$/, '') + '.');
    }

    private async settle(target: PackageRolloutMachine, state: string, outcome: string): Promise<string> {
        const held = (target.held_back ?? []) as HeldBack[];
        const said = state === 'done' && held.length > 0 ? outcome + ' ' + UpdateRestarts.heldText(held) : outcome;
        await target.forceFill({ state, outcome: said, finished_at: now() }).save();
        return state;
    }

    private async finish(rollout: PackageRollout): Promise<void> {
        const targets = await PackageRolloutMachine.query().where('package_rollout_id', rollout.id).get();
        const counts = countBy(targets);
        const failed = counts.failed ?? 0;
        await rollout.forceFill({ state: failed > 0 ? 'failed' : 'done', finished_at: now() }).save();

        const restarted = [...new Set(targets.filter((t) => t.state === 'done').flatMap((t) => (t.restarts ?? []) as string[]))];
        const held = [...new Set(targets.flatMap((t) => ((t.held_back ?? []) as HeldBack[]).map((h) => h.name)))];
        const meta: Bag = {
            state: rollout.state,
            done: counts.done ?? 0,
            failed,
            skipped: counts.skipped ?? 0,
            restarted: restarted.length === 0 ? null : restarted.slice(0, 10),
            held: held.length === 0 ? null : held.slice(0, 10),
        };
        await Activity.system(
            rollout.workspace_id,
            'updates.rollout_done',
            rollout.name,
            null,
            Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null)),
        );
    }

    static async summary(rollout: PackageRollout, targets: PackageRolloutMachine[] | null = null): Promise<Bag> {
        const counts = countBy(targets ?? (await PackageRolloutMachine.query().where('package_rollout_id', rollout.id).get()));
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        const creator = await rollout.related<User | null>('creator');

        return {
            id: rollout.id,
            name: rollout.name,
            state: rollout.state,
            mode: rollout.mode,
            everything: rollout.everything(),
            packages: rollout.packages,
            allowDowngrade: rollout.allow_downgrade,
            batchSize: rollout.batch_size ?? null,
            stopOnFailure: rollout.stop_on_failure,
            reboot: rollout.reboot,
            scheduledFor: rollout.scheduled_for?.toIso8601String() ?? null,
            startedAt: rollout.started_at?.toIso8601String() ?? null,
            finishedAt: rollout.finished_at?.toIso8601String() ?? null,
            createdAt: rollout.created_at?.toIso8601String() ?? null,
            by: creator?.name ?? null,
            total,
            finished: (counts.done ?? 0) + (counts.failed ?? 0) + (counts.skipped ?? 0),
            done: counts.done ?? 0,
            failed: counts.failed ?? 0,
            skipped: counts.skipped ?? 0,
            running: counts.running ?? 0,
        };
    }

    static async detail(rollout: PackageRollout): Promise<Bag> {
        const targets = await rollout.targets().with('machine').get();
        const machines: Bag[] = [];
        for (const t of targets) {
            const machine = (await t.related<Machine>('machine'))!;
            machines.push({
                machineId: t.machine_id,
                name: machine.name,
                provider: machine.provider,
                state: t.state,
                outcome: t.outcome ?? null,
                installed: t.installed ?? [],
                mayRestart: t.state === 'pending' ? await PackageRollouts.upcoming(rollout, machine) : (t.restarts ?? []),
                heldBack: t.state === 'pending' ? await PackageRollouts.held(rollout, machine) : (t.held_back ?? []),
                jobId: t.job_id ?? null,
                rebootJobId: t.reboot_job_id ?? null,
                startedAt: t.started_at?.toIso8601String() ?? null,
                finishedAt: t.finished_at?.toIso8601String() ?? null,
            });
        }

        return { ...(await PackageRollouts.summary(rollout, targets)), machines };
    }

    /**
     * What this rollout would install on a machine that hasn't had its turn
     * yet: the services that may restart.
     */
    static async upcoming(rollout: PackageRollout, machine: Machine): Promise<string[]> {
        const stored = await PackageUpdates.stored(machine);
        const held = (await PackageRollouts.held(rollout, machine, stored)).map((h) => h.name);
        const names = rollout.everything() ? stored.map((p) => p.name) : ((rollout.packages ?? []) as RolloutPackage[]).map((p) => p.name);
        const installing = stored.filter((p) => names.includes(p.name) && !held.includes(p.name));

        return UpdateRestarts.summarise(installing).map((r) => r.unit);
    }

    /** What this rollout would leave out on a machine, for its protected services. */
    static async held(rollout: PackageRollout, machine: Machine, given: Package[] | null = null): Promise<HeldBack[]> {
        const stored = given ?? (await PackageUpdates.stored(machine));
        const names = rollout.everything() ? stored.map((p) => p.name) : ((rollout.packages ?? []) as RolloutPackage[]).map((p) => p.name);

        return UpdateRestarts.heldBack(stored, await UpdateRestarts.protected(machine)).filter((h) => names.includes(h.name));
    }

    /** Scheduled installs that include this machine and haven't started. */
    static async scheduledOn(machine: Machine): Promise<ScheduledInstall[]> {
        const rollouts = (await PackageRollout.query()
            .where('workspace_id', machine.workspace_id)
            .where('state', 'pending')
            .whereNotNull('scheduled_for')
            .whereHas('targets', (q) => q.where('machine_id', machine.id))
            .withCount('targets')
            .with('creator')
            .orderBy('scheduled_for')
            .limit(20)
            .get()) as (PackageRollout & { targets_count: number })[];

        const out: ScheduledInstall[] = [];
        for (const r of rollouts) {
            const creator = await r.related<User | null>('creator');
            out.push({
                id: r.id,
                name: r.name,
                scheduledFor: r.scheduled_for?.toIso8601String() ?? null,
                machines: Math.trunc(Number(r.targets_count ?? 0)),
                everything: r.everything(),
                packages: ((r.packages ?? []) as unknown[]).length,
                by: creator?.name ?? null,
            });
        }

        return out;
    }
}
