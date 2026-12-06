/**
 * App\Support\Backups\BackupRunner (app/Support/Backups/BackupRunner.php): starts backups and
 * restores on a machine's daemon and records what the daemon reports back (backups, restores,
 * receivers, the snapshots a deploy took first and the ones a roll back took).
 *
 *   await BackupRunner.make().run(machine, user, 'manual');   // how many services started
 *   await BackupRunner.record(job);                             // from the gateway
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { JobAlerts } from '@/server/support/Health/JobAlerts';
import { MachineName } from '@/server/support/Machines/MachineName';
import { mbSubstr } from '@/server/support/Integrations/php';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);
const isNumeric = (value: unknown): boolean =>
    (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value));

export class BackupRunner {
    static readonly phpClass = 'App\\Support\\Backups\\BackupRunner';

    private static readonly TIMEOUT_SECS = 6 * 3600;

    static readonly KEPT_ON_MACHINE = 7;

    static readonly PRE_DEPLOYS_KEPT = 3;

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    /** app(BackupRunner::class). */
    static make(): BackupRunner {
        return app.make<BackupRunner>(BackupRunner.phpClass, () => new BackupRunner());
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
    async run(machine: Machine, user: User, trigger: string): Promise<number> {
        const reason = await this.unavailable(machine);
        if (reason !== null) throw new RuntimeException(reason);

        const destination = (await machine.related<BackupDestination | null>('backupDestination')) as BackupDestination;
        const workspace = await machine.related<Workspace>('workspace');
        const settings = (destination.settings ?? {}) as Row;
        const prefix = (String(settings.prefix ?? '') + '/' + workspace.slug + '/' + MachineName.clean(machine.name)).replace(/^\/+|\/+$/g, '');
        let started = 0;

        for (const service of machine.backupableServices()) {
            const key = String(service.key);
            const backup = (await machine.backups().create({
                backup_destination_id: destination.id,
                service: key,
                service_name: service.name ?? key,
                trigger,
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
                error: state === 'failed' ? (error || 'The backup failed.').slice(0, 1000) : null,
                finished_at: ['succeeded', 'failed', 'skipped'].includes(state) ? now() : null,
            })
            .save();

        const machine = await backup.related<Machine>('machine');
        if (state === 'succeeded') {
            await machine.forceFill({ last_backup_at: now() }).save();
        }
        if (newlyFailed) {
            await Activity.system(machine.workspace_id, 'backup.failed', backup.service_name, machine, { error: backup.error });
        }
        if (newlyFinished) {
            await JobAlerts.make().backupFinished(backup);
        }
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
        if (!(await BackupRunner.keptOnMachine(backup.machine_id, backup.service, backup.trigger === 'pre-deploy')).includes(backup.id)) {
            return BackupRunner.notKept(backup, machine);
        }

        return this.queue.unavailable(machine);
    }

    /** Why each of these backups can't be restored, or null, by id. */
    async cannotRestoreAll(backups: Iterable<Backup>): Promise<Record<number, string | null>> {
        const kept: Record<string, number[]> = {};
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
            kept[group] ??= await BackupRunner.keptOnMachine(backup.machine_id, backup.service, backup.trigger === 'pre-deploy');
            busy ??= (await DaemonJob.query().where('kind', 'restore').whereIn('state', ['queued', 'running']).get()).map((j) => j.machine_id + '|' + j.service);
            const machine = await backup.related<Machine>('machine');
            offline[backup.machine_id] ??= (await this.queue.unavailable(machine)) ?? false;

            const off = offline[backup.machine_id];
            reasons[backup.id] = busy.includes(key)
                ? `${backup.service_name} is being restored now. Wait for it to finish.`
                : !kept[group].includes(backup.id)
                  ? BackupRunner.notKept(backup, machine)
                  : off !== false
                    ? off
                    : null;
        }

        return reasons;
    }

    /** The ids of the backups the machine still keeps for a service, newest first. */
    static async keptOnMachine(machineId: number, service: string, preDeploy = false): Promise<number[]> {
        const query = Backup.query().where('machine_id', machineId).where('service', service).where('state', 'succeeded').whereNotNull('snapshot');
        if (preDeploy) query.where('trigger', 'pre-deploy');
        else query.where('trigger', '!=', 'pre-deploy');

        return (
            await query
                .latest('id')
                .limit(preDeploy ? BackupRunner.PRE_DEPLOYS_KEPT : BackupRunner.KEPT_ON_MACHINE)
                .get()
        ).map((backup) => backup.id);
    }

    private static notKept(backup: Backup, machine: Machine): string {
        return backup.trigger === 'pre-deploy'
            ? `It’s no longer kept on ${machine.name}, which keeps the snapshots from the last ${BackupRunner.PRE_DEPLOYS_KEPT} deploys.`
            : `It’s no longer kept on ${machine.name}, which keeps the last ${BackupRunner.KEPT_ON_MACHINE} per service. Restoring from the destination isn’t supported yet.`;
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
        const job = await this.queue.queue(
            await backup.related<Machine>('machine'),
            user,
            'restore',
            {
                type: 'restore',
                service,
                snapshot: backup.snapshot,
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
