/** App\Http\Controllers\BackupController: the Backups page, a machine's backup settings, Back up now and restores. */
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { phpRound } from '@/server/support/Integrations/cloud';
import { BackupStorage } from '@/server/support/Integrations/Storage/BackupStorage';
import { inertia } from '../inertia';
import { back } from '../redirect';
import { MachineResource } from '../resources/MachineResource';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

type Row = Record<string, unknown>;

export const audit: ControllerAudit = {
    restore: Audited,
    update: Audited,
    run: Audited,
};

export const SCHEDULES = ['off', 'daily', 'weekly'];

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const runner = BackupRunner.make();
    const machines = await workspace.machines().with('backupDestination').orderBy('name').get();
    const ids = machines.map((m) => m.id);
    const recent = await Backup.query().whereIn('machine_id', ids).where('created_at', '>=', now().subDays(30)).with('machine', 'destination').latest('id').get();
    const latest = new Map<string, Backup>();
    for (const backup of recent) {
        const key = backup.machine_id + '|' + backup.service;
        if (!latest.has(key)) latest.set(key, backup);
    }
    const cannot = await runner.cannotRestoreAll(latest.values());
    const labels = labelsOf(machines);
    const stored = new Map<number, number>();
    for (const backup of await Backup.query().whereIn('machine_id', ids).where('state', 'succeeded').whereNotNull('backup_destination_id').get()) {
        const id = Number(backup.backup_destination_id);
        stored.set(id, (stored.get(id) ?? 0) + Number(backup.bytes ?? 0));
    }

    const destinations = await workspace.backupDestinations().with('machine').orderBy('name').get();
    const madeBy = await BackupStorage.madeBy(destinations.map((d) => d.id));

    const machineRows: Row[] = [];
    for (const machine of machines) {
        const serviceList: Row[] = [];
        for (const service of machine.backupableServices()) {
            const backup = latest.get(machine.id + '|' + String(service.key)) ?? null;
            const details = isRow(service.details) ? service.details : {};
            serviceList.push({
                key: service.key,
                name: label(machine, service),
                kind: service.kind ?? null,
                image: details.image ?? service.image ?? null,
                iconUrl: ServiceLabels.iconUrl(machine, service as never),
                last: backup === null ? null : { ...brief(backup), cannotRestore: cannot[backup.id] ?? null },
            });
        }
        machineRows.push({
            id: machine.id,
            name: machine.name,
            ip: machine.ip_address,
            provider: machine.provider,
            connection: MachineResource.connection(machine),
            destinationId: machine.backup_destination_id,
            schedule: machine.backup_schedule,
            keep: BackupRunner.keeps(machine),
            canChooseKeep: DaemonJobQueue.canChooseBackupKeep(machine),
            cannotKeepFewer: DaemonJobQueue.canChooseBackupKeep(machine) ? await BackupRunner.cannotKeepFewer(machine) : null,
            lastBackup: machine.last_backup_at?.toIso8601String() ?? null,
            services: machine.backupableServices().length,
            serviceList,
            lastRun: lastRun(recent.filter((b) => b.machine_id === machine.id)),
            unavailable: await runner.unavailable(machine),
        });
    }

    const destinationRows: Row[] = [];
    for (const d of destinations) {
        const machine = await d.related<Machine | null>('machine');
        destinationRows.push({
            ...(await d.toPageProps()),
            machines: machines.filter((m) => m.backup_destination_id === d.id).length,
            provider: d.type === 'machine' ? (machine?.provider ?? null) : null,
            stored: Math.trunc(stored.get(d.id) ?? 0),
            madeBy: madeBy[d.id] ?? null,
        });
    }

    return inertia('workspace/Backups', {
        workspace: await workspace.toPageProps(),
        machines: machineRows,
        destinations: destinationRows,
        storage: (await Gate.allows('manageMachines', workspace)) ? await BackupStorage.shortcuts(workspace) : [],
        keepReleased: DaemonJobQueue.backupKeepReleased(),
        summary: await summary(machines, recent, Math.trunc([...stored.values()].reduce((a, b) => a + b, 0)), labels),
        history: async () => {
            const backups = await Backup.query().whereIn('machine_id', ids).with('machine', 'destination').latest('id').limit(100).get();
            const reasons = await runner.cannotRestoreAll(backups);
            const rows: Row[] = [];
            for (const backup of backups) {
                rows.push({
                    ...(await backup.toPageProps()),
                    serviceLabel: labels[backup.machine_id + '|' + backup.service] ?? backup.service_name,
                    cannotRestore: reasons[backup.id] ?? null,
                });
            }

            return rows;
        },
    });
};

/** What each service is called on the page, by machine and key. */
function labelsOf(machines: Machine[]): Record<string, string> {
    const labels: Record<string, string> = {};
    for (const machine of machines) {
        for (const service of list(machine.inventory?.services)) {
            if (isRow(service) && service.key !== undefined && service.key !== null) {
                labels[machine.id + '|' + String(service.key)] = label(machine, service);
            }
        }
    }

    return labels;
}

/** The service's name, with a stack's containers called app · service rather than by their full container name. */
function label(machine: Machine, service: Row): string {
    const display = ServiceLabels.display(machine, service as never);
    const details = isRow(service.details) ? service.details : {};
    const project = details.compose_project;
    if (typeof project !== 'string' || display !== (service.name ?? null) || !display.startsWith(project + '-')) return display;
    const app = project.replace(/^serveros-/, '');
    const inner = display.slice(project.length + 1).replace(/-\d+$/, '');

    return inner === '' || inner === app ? app : `${app} · ${inner}`;
}

function brief(backup: Backup): Row {
    return {
        id: backup.id,
        serviceName: backup.service_name,
        state: backup.state,
        trigger: backup.trigger,
        bytes: backup.bytes,
        error: backup.error,
        createdAt: backup.created_at?.toIso8601String() ?? null,
        finishedAt: backup.finished_at?.toIso8601String() ?? null,
    };
}

/** The machine's newest run: its services' backups started together. `backups` is newest first. */
function lastRun(backups: Backup[]): Row | null {
    const newest = backups[0] ?? null;
    if (newest === null) return null;
    const run = backups.filter((b) => b.trigger === newest.trigger && b.created_at !== null && newest.created_at !== null && b.created_at.diffInMinutes(newest.created_at, true) < 30);
    const states = run.map((b) => b.state);
    const failed = run.filter((b) => b.state === 'failed');
    const succeeded = run.filter((b) => b.state === 'succeeded');

    return {
        state: states.some((s) => s === 'queued' || s === 'running') ? 'running' : failed.length > 0 ? 'failed' : states.includes('succeeded') ? 'succeeded' : 'skipped',
        at: run[run.length - 1]?.created_at?.toIso8601String() ?? null,
        bytes: succeeded.length === 0 ? null : Math.trunc(succeeded.reduce((sum, b) => sum + Number(b.bytes ?? 0), 0)),
        failed: failed.map((b) => b.service_name),
        error: failed[0]?.error ?? null,
    };
}

async function summary(machines: Machine[], recent: Backup[], stored: number, labels: Record<string, string>): Promise<Row> {
    const dayAgo = now().subDay();
    const day = recent.filter((b) => b.created_at !== null && b.created_at.gte(dayAgo));
    const finished = recent.filter((b) => b.state === 'succeeded' || b.state === 'failed');
    const shownBackups = [...day.filter((b) => b.state === 'queued' || b.state === 'running'), ...day.filter((b) => b.state === 'failed'), ...day.filter((b) => b.state === 'succeeded')].slice(0, 5);
    const shown: Row[] = [];
    for (const b of shownBackups) {
        shown.push({
            id: b.id,
            service: labels[b.machine_id + '|' + b.service] ?? b.service_name,
            machine: (await b.related<Machine>('machine')).name,
            state: b.state,
            bytes: b.bytes,
            at: b.created_at?.toIso8601String() ?? null,
        });
    }

    return {
        machines: machines.length,
        covered: machines.filter((m) => m.backup_destination_id !== null && m.backup_schedule !== 'off').length,
        services: machines.reduce((sum, m) => sum + m.backupableServices().length, 0),
        stored,
        lastRunAt: recent.find((b) => b.trigger !== 'pre-restore' && b.trigger !== 'pre-deploy')?.created_at?.toIso8601String() ?? null,
        succeededRate: finished.length === 0 ? null : phpRound((100 * finished.filter((b) => b.state === 'succeeded').length) / finished.length, 1),
        restores: recent.filter((b) => b.restore_state !== null).length,
        day: {
            done: day.filter((b) => b.state === 'succeeded').length,
            failed: day.filter((b) => b.state === 'failed').length,
            running: day.filter((b) => b.state === 'queued' || b.state === 'running').length,
            total: day.length,
            shown,
        },
    };
}

export const restore: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const backup = req.routeParameter<Backup>('backup');
    const machine = await backup.related<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const confirm = String((await req.validate({ confirm: ['required', 'string', 'max:255'] })).confirm);
    if (confirm !== backup.service_name) {
        return json({ errors: { confirm: ['Type the service’s name to confirm.'] } }, 422);
    }

    let job;
    try {
        job = await BackupRunner.make().restore(backup, req.user<User>()!);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;

        return json({ error: e.message }, 409);
    }
    await Activity.record(workspace, 'backup.restore', backup.service_name, machine, null, {
        from: backup.created_at?.format('j M Y, H:i') ?? null,
        undo: backup.trigger === 'pre-restore',
    });

    return json({ jobId: job.id, state: 'queued' }, 202);
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        destination_id: ['nullable', 'integer', Rule.exists('backup_destinations', 'id').where('workspace_id', workspace.id)],
        schedule: ['required', Rule.in(SCHEDULES)],
        keep: ['sometimes', 'integer', `between:${BackupRunner.FEWEST_KEPT},${BackupRunner.MOST_KEPT}`],
    });

    const destination = data.destination_id !== null && data.destination_id !== undefined ? await BackupDestination.query().whereKey(data.destination_id).first() : null;
    if (destination !== null && destination.machine_id === machine.id) {
        throw ValidationException.withMessages({ destination_id: "A machine can't keep its own backups; pick somewhere else." });
    }
    if (destination === null && data.schedule !== 'off') {
        throw ValidationException.withMessages({ schedule: 'Choose where its backups go first.' });
    }
    const keep = keepAsked(machine, data.keep ?? null);
    if (keep === false) {
        throw ValidationException.withMessages({ keep: cannotChooseKeep(machine) });
    }
    if (keep !== null && keep < BackupRunner.keeps(machine)) {
        const why = await BackupRunner.cannotKeepFewer(machine);
        if (why !== null) throw ValidationException.withMessages({ keep: why });
    }
    const keptBefore = BackupRunner.keeps(machine);

    machine.forceFill({
        backup_destination_id: destination?.id ?? null,
        backup_schedule: data.schedule,
    });
    if (keep !== null) {
        await BackupRunner.keep(machine, keep);
    }
    if (machine.isDirty(['backup_destination_id', 'backup_schedule', 'backup_keep'])) {
        await Activity.record(workspace, 'backups.schedule', machine.name, machine, null, {
            schedule: data.schedule,
            destination: destination?.name ?? null,
            ...keepChange(keptBefore, keep),
        });
    } else {
        AuditContext.nothingChanged();
    }
    await machine.save();

    return back();
};

/**
 * The number of backups to keep that was asked for: null when it's the
 * number in force already (or none was asked), false when the machine's
 * daemon can't keep another.
 */
export function keepAsked(machine: Machine, asked: unknown): number | false | null {
    if (asked === null || asked === undefined || Math.trunc(Number(asked)) === BackupRunner.keeps(machine)) {
        return null;
    }

    return DaemonJobQueue.canChooseBackupKeep(machine) ? Math.trunc(Number(asked)) : false;
}

/** For the activity: how many are kept now and before, when that changed. */
export function keepChange(before: number, keep: number | null): { keep?: number; keptBefore?: number } {
    return keep === null ? {} : { keep, keptBefore: before };
}

export function cannotChooseKeep(machine: Machine): string {
    return DaemonJobQueue.backupKeepReleased()
        ? `${machine.name} keeps the last ${BackupRunner.KEPT_ON_MACHINE} backups of each service. Update its daemon to choose a different number.`
        : `${machine.name} keeps the last ${BackupRunner.KEPT_ON_MACHINE} backups of each service. The number can’t be chosen yet.`;
}

export const run: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    let started: number;
    try {
        started = await BackupRunner.make().run(machine, req.user<User>()!, 'manual');
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;

        return json({ error: e.message }, 409);
    }
    await Activity.record(workspace, 'backup.run', machine.name, machine, null, { services: started });

    return json({ started }, 202);
};
