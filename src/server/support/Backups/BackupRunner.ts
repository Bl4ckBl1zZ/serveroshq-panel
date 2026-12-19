/**
 * App\Support\Backups\BackupRunner (app/Support/Backups/BackupRunner.php): starts backups and
 * restores on a machine's daemon and records what the daemon reports back (backups, restores,
 * receivers, the snapshots a deploy took first and the ones a roll back took).
 *
 *   await BackupRunner.make().run(machine, user, 'manual');   // how many services started
 *   await BackupRunner.record(job);                             // from the gateway
 */
import { sql } from 'kysely';
import { db, driver, transaction } from '@/server/db';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { JobAlerts } from '@/server/support/Health/JobAlerts';
import { MachineName } from '@/server/support/Machines/MachineName';
import { mbSubstr } from '@/server/support/Integrations/php';

type Row = Record<string, unknown>;

/** One backup that counts toward those the machine keeps of a service, and whether the panel lists it. */
type Counted = { id: number; listed: boolean };

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);
const isNumeric = (value: unknown): boolean =>
    (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value));

export class BackupRunner {
    static readonly phpClass = 'App\\Support\\Backups\\BackupRunner';

    private static readonly TIMEOUT_SECS = 6 * 3600;

    /** What a machine keeps of each service when nobody chose, and what daemons that can't be told keep. */
    static readonly KEPT_ON_MACHINE = 7;

    static readonly FEWEST_KEPT = 2;

    static readonly MOST_KEPT = 90;

    static readonly PRE_DEPLOYS_KEPT = 3;

    /**
     * The phases a backup_to job fails in before its snapshot counts on the
     * machine: the panel's own refusal, working out how to copy the service,
     * the disk check, and the dump and its checksum, which fail before the
     * machine records the snapshot. A failure in any later phase may have
     * left one.
     */
    private static readonly BEFORE_SNAPSHOT: readonly unknown[] = ['queue', 'backup', 'prepare', 'disk', 'dump', 'checksum'];

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    /** app(BackupRunner::class). */
    static make(): BackupRunner {
        return app.make<BackupRunner>(BackupRunner.phpClass, () => new BackupRunner());
    }

    /** How many backups of each service the machine keeps to restore from. */
    static keeps(machine: Machine): number {
        return DaemonJobQueue.canChooseBackupKeep(machine)
            ? Math.max(BackupRunner.FEWEST_KEPT, Math.min(BackupRunner.MOST_KEPT, Math.trunc(Number(machine.backup_keep ?? BackupRunner.KEPT_ON_MACHINE)) || 0))
            : BackupRunner.KEPT_ON_MACHINE;
    }

    /**
     * How many of the newest backups of a service can be restored. A daemon
     * that always keeps 7 takes its pre-restore snapshot before it reads the
     * backup, and that snapshot prunes the oldest one kept: restoring it
     * would delete it first. A daemon that can be told how many to keep
     * leaves the backup being restored alone.
     */
    static restorable(machine: Machine): number {
        return DaemonJobQueue.canChooseBackupKeep(machine) ? BackupRunner.keeps(machine) : BackupRunner.KEPT_ON_MACHINE - 1;
    }

    /**
     * Whether the backup can't be restored because it's no longer on the
     * machine, or is the oldest one there: the reason, or null. `counted` is
     * what counts toward those the machine keeps of the service, from counted().
     */
    private static notRestorable(backup: Backup, machine: Machine, counted: Counted[]): string | null {
        const listed = (rows: Counted[]) => rows.filter((row) => row.listed).map((row) => row.id);
        const kept = listed(counted);
        const restorable = backup.trigger === 'pre-deploy' ? kept : listed(counted.slice(0, BackupRunner.restorable(machine)));

        if (restorable.includes(backup.id)) return null;
        if (kept.includes(backup.id)) {
            return `It’s the oldest backup ${machine.name} keeps of this service, and the snapshot taken just before a restore would remove it first. Restore a newer one.`;
        }

        return BackupRunner.notKept(backup, machine);
    }

    /**
     * Sets how many backups of each service the machine keeps. A higher
     * number doesn't bring back the ones already removed, so for each
     * service the oldest one still there is remembered, and nothing older
     * counts as kept.
     */
    static async keep(machine: Machine, keep: number): Promise<void> {
        if (keep > BackupRunner.keeps(machine)) {
            const services = [...new Set((await Backup.query().where('machine_id', machine.id).where('trigger', '!=', 'pre-deploy').distinct().pluck<string>('service')).map(String))];
            const from: Record<string, number> = {};
            for (const service of services) {
                const oldest = await BackupRunner.oldestCounted(machine, service);
                if (oldest) from[service] = oldest;
            }
            await BackupRunner.keptFrom(machine, from);
        }
        machine.backup_keep = keep;
    }

    /**
     * Why the machine can't keep fewer backups yet, or null. A daemon from
     * before it could be told how many to keep counted failed uploads too,
     * and nothing on the machine tells those apart from good ones, so a
     * lower number could keep them and remove the only backup that worked.
     * Once a backup of the service works on a daemon that was sent the
     * number, it's the newest one kept, and it stays.
     */
    static async cannotKeepFewer(machine: Machine): Promise<string | null> {
        const keys = machine.backupableServices().map((service) => String(service.key));
        if (keys.length === 0) return null;

        const rows = await db()
            .selectFrom('backups')
            .select([
                'service',
                sql<string>`max(${sql.ref('service_name')})`.as('name'),
                sql<number | string | null>`max(case when ${sql.ref('daemon_job_id')} is not null then ${sql.ref('id')} end)`.as('newest_run'),
                sql<number | string | null>`max(case when ${sql.ref('daemon_job_id')} is not null and ${sql.ref('keep')} is not null then ${sql.ref('id')} end)`.as('newest_sent'),
            ])
            .where('machine_id', '=', machine.id)
            .where('service', 'in', keys)
            .where('state', '=', 'succeeded')
            .where('snapshot', 'is not', null)
            .where('trigger', '!=', 'pre-deploy')
            .groupBy('service')
            .execute();
        const waiting = rows.find((row) => row.newest_run === null || Math.trunc(Number(row.newest_run)) !== Math.trunc(Number(row.newest_sent ?? 0))) ?? null;
        if (waiting === null) return null;

        return __(
            'Back up :service once more before :machine keeps fewer. Its daemon can’t tell failed uploads from before its update apart from good ones, so a lower number now could remove the only backup that worked.',
            { service: String(waiting.name), machine: machine.name },
        );
    }

    /** The oldest of what counts toward the service's backups the machine keeps now, or toward the newest `upTo` of them. */
    private static async oldestCounted(machine: Machine, service: string, upTo: number | null = null): Promise<number | null> {
        const ids = (await BackupRunner.counted(machine, service, false, upTo)).map((row) => row.id);

        return ids.length === 0 ? null : Math.min(...ids);
    }

    /**
     * Remembers, per service, the oldest backup still on the machine. It
     * only ever moves forward, and is merged under a row lock, so two jobs
     * finishing at once for different services both keep theirs.
     */
    private static async keptFrom(machine: Machine, from: Record<string, number>): Promise<void> {
        if (Object.keys(from).length === 0) return;

        await transaction(async () => {
            let query = db().selectFrom('machines').select('backup_kept_from').where('id', '=', machine.id);
            if (driver() !== 'sqlite') query = query.forUpdate();
            const raw = (await query.executeTakeFirst())?.backup_kept_from ?? null;
            let merged: Record<string, number> = {};
            if (typeof raw === 'string') {
                try {
                    const stored: unknown = JSON.parse(raw);
                    if (isRow(stored)) merged = stored as Record<string, number>;
                } catch {
                    // Not JSON: nothing remembered.
                }
            }
            for (const [service, id] of Object.entries(from)) {
                merged[service] = Math.max(Math.trunc(Number(merged[service] ?? 0)) || 0, id);
            }
            await db()
                .updateTable('machines')
                .set({ backup_kept_from: JSON.stringify(merged) })
                .where('id', '=', machine.id)
                .execute();
            machine.forceFill({ backup_kept_from: merged }).syncOriginalAttribute('backup_kept_from');
        });
    }

    /**
     * A job queued before the machine was told to keep more still prunes to
     * the number it carried, so only that many of the service's backups
     * stay: the ones before them are gone even at the higher number.
     */
    private static async prunedBy(job: DaemonJob, machine: Machine, service: string): Promise<void> {
        const command = isRow(job.command) ? job.command : {};
        const sent = isRow(command.job) ? command.job.keep : null;
        if (typeof sent !== 'number' || !Number.isInteger(sent) || sent >= BackupRunner.keeps(machine)) return;
        const oldest = await BackupRunner.oldestCounted(machine, service, sent);
        if (oldest !== null) await BackupRunner.keptFrom(machine, { [service]: oldest });
    }

    /**
     * The number to keep, for the daemon's backup, restore and rollback jobs: nothing for a
     * daemon that always keeps 7 (it would ignore it anyway).
     */
    static keepFor(machine: Machine): { keep?: number } {
        return DaemonJobQueue.canChooseBackupKeep(machine) ? { keep: BackupRunner.keeps(machine) } : {};
    }

    async unavailable(machine: Machine): Promise<string | null> {
        const destination = await machine.related<BackupDestination | null>('backupDestination');

        if (destination === null) return 'Choose where its backups go first.';
        if (destination.status !== 'ready') return `${destination.name} isn't ready yet.`;
        if (destination.machine_id === machine.id) return "A machine can't keep its own backups; pick somewhere else.";
        if (machine.backupableServices().length === 0) return BackupRunner.nothingToBackUp(machine);

        return this.queue.unavailable(machine);
    }

    private static nothingToBackUp(machine: Machine): string {
        const managed = list(machine.inventory?.services).filter((s) => isRow(s) && isRow(s.details) && s.details.managed === 'true');

        return managed.length === 0
            ? 'Nothing on it is managed by ServerOS yet. Deploy or adopt a service first.'
            : 'Nothing ServerOS manages on it has data to back up. Deploy or adopt an app or database first.';
    }

    /** @throws RuntimeException */
    /** @param only back up just this service */
    async run(machine: Machine, user: User, trigger: string, only: string | null = null): Promise<number> {
        const reason = await this.unavailable(machine);
        if (reason !== null) throw new RuntimeException(reason);

        const destination = (await machine.related<BackupDestination | null>('backupDestination')) as BackupDestination;
        const workspace = await machine.related<Workspace>('workspace');
        const settings = (destination.settings ?? {}) as Row;
        const prefix = (String(settings.prefix ?? '') + '/' + workspace.slug + '/' + MachineName.clean(machine.name)).replace(/^\/+|\/+$/g, '');
        let started = 0;

        for (const service of machine.backupableServices()) {
            if (only !== null && service.key !== only) {
                continue;
            }
            const key = String(service.key);
            const backup = (await machine.backups().create({
                backup_destination_id: destination.id,
                service: key,
                service_name: service.name ?? key,
                trigger,
                keep: BackupRunner.keepFor(machine).keep ?? null,
                state: 'queued',
            })) as Backup;

            try {
                const job = await this.queue.queue(
                    machine,
                    user,
                    'backup_to',
                    {
                        type: 'backup_to',
                        service: key,
                        reason: trigger,
                        prefix,
                        ...BackupRunner.keepFor(machine),
                        destination: await destination.forDaemon(),
                    },
                    key,
                    BackupRunner.TIMEOUT_SECS,
                );
                await backup.forceFill({ daemon_job_id: job.id }).save();
                started++;
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await backup.forceFill({ state: 'failed', error: e.message, finished_at: now() }).save();
                await JobAlerts.make().backupFinished(backup);
            }
        }

        return started;
    }

    static async record(job: DaemonJob): Promise<void> {
        const backup = await Backup.query().where('daemon_job_id', job.id).first();
        if (backup === null) return;

        const error = isRow(job.error) ? String(job.error.message ?? '') : '';
        const line = isRow(job.error) && Array.isArray(job.error.output_tail) ? DeployFailure.keyLine(job.error.output_tail) : null;
        const message = error || 'The backup failed.';
        let state: string;
        if (job.state === 'queued' || job.state === 'running') state = job.state;
        else if (job.state === 'succeeded') state = 'succeeded';
        else state = error.includes('keeps no data outside its container') || error.includes('does not know how to snapshot') ? 'skipped' : 'failed';

        const newlyFailed = state === 'failed' && backup.state !== 'failed';
        const newlyFinished = ['succeeded', 'failed'].includes(state) && backup.state !== state;
        const result = isRow(job.result) ? job.result : {};

        await backup
            .forceFill({
                state,
                snapshot: typeof result.snapshot === 'string' ? mbSubstr(result.snapshot, 0, 80) : backup.snapshot,
                bytes: isNumeric(result.bytes) ? Math.trunc(Number(result.bytes)) : backup.bytes,
                location: typeof result.location === 'string' ? result.location.slice(0, 1000) : backup.location,
                error: state === 'failed' ? (line && !message.includes(line) ? `${message}: ${line}` : message).slice(0, 1000) : null,
                failed_after_snapshot: state === 'failed' && BackupRunner.failedAfterSnapshot(job),
                finished_at: ['succeeded', 'failed', 'skipped'].includes(state) ? now() : null,
            })
            .save();

        const machine = await backup.related<Machine>('machine');
        if (state === 'succeeded') {
            await machine.forceFill({ last_backup_at: now() }).save();
        }
        if (newlyFinished) {
            await BackupRunner.prunedBy(job, machine, backup.service);
        }
        if (newlyFailed) {
            await Activity.system(machine.workspace_id, 'backup.failed', backup.service_name, machine, { error: backup.error });
        }
        if (newlyFinished) {
            await JobAlerts.make().backupFinished(backup);
        }
    }

    /**
     * Whether a failed job may have left a snapshot on the machine. A daemon
     * that wasn't sent a number counts that one toward those kept, as it
     * can't tell a failed upload from a good one. A refused job, or one that
     * failed before its snapshot, left nothing.
     */
    private static failedAfterSnapshot(job: DaemonJob): boolean {
        const phase = isRow(job.error) ? (job.error.phase ?? null) : null;

        return job.state !== 'refused' && !BackupRunner.BEFORE_SNAPSHOT.includes(phase);
    }

    async cannotRestore(backup: Backup): Promise<string | null> {
        const machine = await backup.related<Machine>('machine');

        if (backup.state !== 'succeeded' || backup.snapshot === null) return 'Only a backup that finished can be restored.';
        const busy = await DaemonJob.query()
            .where('machine_id', backup.machine_id)
            .where('kind', 'restore')
            .where('service', backup.service)
            .whereIn('state', ['queued', 'running'])
            .exists();
        if (busy) return `${backup.service_name} is being restored now. Wait for it to finish.`;

        return BackupRunner.notRestorable(backup, machine, await BackupRunner.counted(machine, backup.service, backup.trigger === 'pre-deploy')) ?? this.queue.unavailable(machine);
    }

    /** Why each of these backups can't be restored, or null, by id. */
    async cannotRestoreAll(backups: Iterable<Backup>): Promise<Record<number, string | null>> {
        const kept: Record<string, Counted[]> = {};
        let busy: string[] | null = null;
        const offline: Record<number, string | false> = {};
        const reasons: Record<number, string | null> = {};

        for (const backup of backups) {
            if (backup.state !== 'succeeded' || backup.snapshot === null) {
                reasons[backup.id] = 'Only a backup that finished can be restored.';
                continue;
            }
            const key = backup.machine_id + '|' + backup.service;
            const group = key + '|' + (backup.trigger === 'pre-deploy' ? 'deploy' : 'backup');
            const machine = await backup.related<Machine>('machine');
            kept[group] ??= await BackupRunner.counted(machine, backup.service, backup.trigger === 'pre-deploy');
            busy ??= (await DaemonJob.query().where('kind', 'restore').whereIn('state', ['queued', 'running']).get()).map((j) => j.machine_id + '|' + j.service);
            offline[backup.machine_id] ??= (await this.queue.unavailable(machine)) ?? false;

            const off = offline[backup.machine_id];
            if (busy.includes(key)) {
                reasons[backup.id] = `${backup.service_name} is being restored now. Wait for it to finish.`;
                continue;
            }
            reasons[backup.id] = BackupRunner.notRestorable(backup, machine, kept[group]) ?? (off !== false ? off : null);
        }

        return reasons;
    }

    /**
     * The backups of a service the machine still has, newest first: the
     * last it keeps, or the last few deploys' snapshots. None from before
     * the oldest it had when told to keep more, which it removed already.
     */
    static async keptOnMachine(machine: Machine, service: string, preDeploy = false): Promise<number[]> {
        return (await BackupRunner.counted(machine, service, preDeploy)).filter((row) => row.listed).map((row) => row.id);
    }

    /**
     * What counts toward the service's backups the machine keeps, newest
     * first, up to the number it keeps (or `limit`), and whether the panel
     * lists each one. The panel lists a backup only once its upload worked,
     * as a daemon sent the number counts them. A daemon that wasn't sent it
     * counted failed uploads as well, since nothing on disk told them apart,
     * so those take a place too, though they can't be restored. A refused
     * job, or one that failed before its snapshot, left nothing and doesn't.
     */
    private static async counted(machine: Machine, service: string, preDeploy: boolean, limit: number | null = null): Promise<Counted[]> {
        const stored = preDeploy ? null : (machine.backup_kept_from?.[service] ?? null);
        const from = typeof stored === 'number' && Number.isInteger(stored) ? stored : null;

        return (
            await Backup.query()
                .where('machine_id', machine.id)
                .where('service', service)
                .when(
                    preDeploy,
                    (q) => q.where('trigger', 'pre-deploy'),
                    (q) => q.where('trigger', '!=', 'pre-deploy'),
                )
                .where((q) =>
                    q
                        .where((q) => q.where('state', 'succeeded').whereNotNull('snapshot'))
                        .orWhere((q) => q.where('state', 'failed').whereNull('keep').where('failed_after_snapshot', true)),
                )
                .when(from !== null, (q) => q.where('id', '>=', from))
                .latest('id')
                .limit(limit ?? (preDeploy ? BackupRunner.PRE_DEPLOYS_KEPT : BackupRunner.keeps(machine)))
                .get()
        ).map((backup) => ({ id: backup.id, listed: backup.state === 'succeeded' }));
    }

    private static notKept(backup: Backup, machine: Machine): string {
        return backup.trigger === 'pre-deploy'
            ? `It’s no longer kept on ${machine.name}, which keeps the snapshots from the last ${BackupRunner.PRE_DEPLOYS_KEPT} deploys.`
            : `It’s no longer kept on ${machine.name}, which keeps the last ${BackupRunner.keeps(machine)} per service. Restoring from the destination isn’t supported yet.`;
    }

    static async recordPreDeploy(job: DaemonJob): Promise<void> {
        if (job.state !== 'succeeded') return;

        for (const snapshot of list(isRow(job.result) ? job.result.pre_deploy_snapshots : null)) {
            if (!isRow(snapshot) || typeof snapshot.service !== 'string' || typeof snapshot.snapshot !== 'string') continue;
            if (await Backup.query().where('daemon_job_id', job.id).where('service', snapshot.service).exists()) continue;

            const machine = await job.related<Machine>('machine');
            const backup = (await machine.backups().create({
                daemon_job_id: job.id,
                service: snapshot.service,
                service_name: mbSubstr(String(snapshot.name ?? snapshot.service), 0, 255),
                trigger: 'pre-deploy',
                state: 'succeeded',
            })) as Backup;
            await backup
                .forceFill({
                    snapshot: mbSubstr(snapshot.snapshot, 0, 80),
                    bytes: isNumeric(snapshot.bytes) ? Math.trunc(Number(snapshot.bytes)) : null,
                    finished_at: now(),
                })
                .save();
        }
    }

    static async recordRollback(job: DaemonJob): Promise<void> {
        // Each restore in it prunes to the number the job carried. A failed rollback may have made
        // some of them, so it's counted as if it made them all: the panel never offers a backup
        // the machine removed.
        if (job.state !== 'queued' && job.state !== 'running') {
            const command = isRow(job.command) ? job.command : {};
            for (const restore of list(isRow(command.job) ? command.job.restore : null)) {
                if (isRow(restore) && typeof restore.service === 'string') {
                    await BackupRunner.prunedBy(job, await job.related<Machine>('machine'), restore.service);
                }
            }
        }
        if (job.state !== 'succeeded') return;

        for (const restored of list(isRow(job.result) ? job.result.restored : null)) {
            const safety = isRow(restored) ? restored.pre_restore_snapshot : null;
            if (typeof safety !== 'string' || !isRow(restored) || typeof restored.service !== 'string') continue;
            if (await Backup.query().where('machine_id', job.machine_id).where('snapshot', safety).exists()) continue;

            const named = await Backup.query().where('machine_id', job.machine_id).where('service', restored.service).latest('id').value('service_name');
            const machine = await job.related<Machine>('machine');
            const backup = (await machine.backups().create({
                service: restored.service,
                service_name: named ?? restored.service,
                trigger: 'pre-restore',
                state: 'succeeded',
            })) as Backup;
            await backup.forceFill({ snapshot: mbSubstr(safety, 0, 80), finished_at: now() }).save();
        }
    }

    /** The service key a backup restores into now: a container recreated since keeps its name, not its key. */
    static async currentKey(backup: Backup): Promise<string> {
        const machine = await backup.related<Machine>('machine');
        const services = list(machine.inventory?.services).filter(isRow);
        if (!backup.service.startsWith('docker:') || services.some((s) => s.key === backup.service)) {
            return backup.service;
        }

        const strip = (value: string) => value.replace(/^\/+/, '');
        const byName = services.find((s) => String(s.key ?? '').startsWith('docker:') && strip(String(s.name ?? '')) === strip(backup.service_name));

        return typeof byName?.key === 'string' ? byName.key : backup.service;
    }

    /** @throws RuntimeException */
    async restore(backup: Backup, user: User): Promise<DaemonJob> {
        const reason = await this.cannotRestore(backup);
        if (reason !== null) throw new RuntimeException(reason);

        const service = await BackupRunner.currentKey(backup);
        const machine = await backup.related<Machine>('machine');
        const job = await this.queue.queue(
            machine,
            user,
            'restore',
            {
                type: 'restore',
                service,
                snapshot: backup.snapshot,
                ...BackupRunner.keepFor(machine),
            },
            service,
            BackupRunner.TIMEOUT_SECS,
        );

        await backup.forceFill({ restore_job_id: job.id, restore_state: 'queued', restore_error: null, restored_at: null }).save();

        return job;
    }

    static async recordRestore(job: DaemonJob): Promise<void> {
        const backup = await Backup.query().where('restore_job_id', job.id).first();
        if (backup === null) return;

        const machine = await backup.related<Machine>('machine');
        const state = ['queued', 'running', 'succeeded'].includes(job.state) ? job.state : 'failed';
        let error = isRow(job.error) ? String(job.error.message ?? '') : '';
        if (state === 'failed' && error.includes('not found')) {
            error = `This backup is no longer kept on ${machine.name}. Restoring from the destination isn’t supported yet.`;
        }
        const wasRunning = ['queued', 'running'].includes(String(backup.restore_state));

        await backup
            .forceFill({
                restore_state: state,
                restore_error: state === 'failed' ? mbSubstr(error || 'The restore failed.', 0, 1000) : null,
                restored_at: state === 'succeeded' ? now() : backup.restored_at,
            })
            .save();

        if (!wasRunning) return;
        if (state === 'succeeded' || state === 'failed') {
            await BackupRunner.prunedBy(job, machine, backup.service);
        }

        // Only a restore that worked lists its pre-restore snapshot, which is
        // when the daemon starts counting it toward those kept. A failed
        // one's stays on the machine uncounted, so retrying never pushes out
        // the backup being restored.
        const safety = isRow(job.result) ? job.result.pre_restore_snapshot : null;
        if (state === 'succeeded' && typeof safety === 'string' && safety !== '') {
            const undo = (await machine.backups().create({
                service: typeof job.service === 'string' ? job.service : backup.service,
                service_name: backup.service_name,
                trigger: 'pre-restore',
                state: 'succeeded',
            })) as Backup;
            await undo.forceFill({ snapshot: mbSubstr(safety, 0, 80), finished_at: now() }).save();
        }
        if (state === 'failed') {
            await Activity.system(machine.workspace_id, 'backup.restore_failed', backup.service_name, machine, { error: backup.restore_error });
        }
    }

    static async recordReceiver(job: DaemonJob): Promise<void> {
        const command = isRow(job.command) ? job.command : {};
        const sent = isRow(command.job) ? command.job.public_key : null;
        const destination =
            (
                await BackupDestination.query().where('type', 'machine').where('machine_id', job.machine_id).where('status', 'setting_up').get()
            ).find((d) => d.public_key !== null && (sent ?? null) === d.public_key) ?? null;
        if (destination === null || job.state === 'queued' || job.state === 'running') return;

        const result = isRow(job.result) ? job.result : {};
        const error = isRow(job.error) ? job.error : {};
        await destination
            .forceFill(
                job.state === 'succeeded'
                    ? { status: 'ready', status_message: null, host_key: typeof result.host_key === 'string' ? result.host_key : null }
                    : { status: 'failed', status_message: String(error.message ?? 'Setting up the machine failed.').slice(0, 500) },
            )
            .save();
    }
}
