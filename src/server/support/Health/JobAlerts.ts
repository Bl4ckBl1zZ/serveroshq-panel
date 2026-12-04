/**
 * App\Support\Health\JobAlerts (app/Support/Health/JobAlerts.php): alerts when backups or
 * deploys start failing, once per run of failures, and when they work again.
 *
 *   await JobAlerts.make().deployFinished(job);   // app(JobAlerts::class)
 */
import { app } from '@/server/laravel/container';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { monitorAlerts, type AlertSender } from './alerts';

const DEPLOY_FAILED = ['failed', 'timed_out', 'refused'];

export class JobAlerts {
    static readonly phpClass = 'App\\Support\\Health\\JobAlerts';

    constructor(private readonly alerts: AlertSender = monitorAlerts()) {}

    static make(): JobAlerts {
        return app.make<JobAlerts>(JobAlerts.phpClass, () => new JobAlerts());
    }

    async backupFinished(backup: Backup): Promise<void> {
        const machine = await backup.related<Machine>('machine');
        if (!['succeeded', 'failed'].includes(backup.state) || machine.inMaintenance()) return;

        const previous = await Backup.query()
            .where('machine_id', backup.machine_id)
            .where('service', backup.service)
            .whereIn('state', ['succeeded', 'failed'])
            .where('id', '<', backup.id)
            .latest('id')
            .value('state');

        const workspace = await machine.related<Workspace>('workspace');
        const url = workspace.url('/backups');
        const extra = { machine: { id: machine.id, name: machine.name }, service: backup.service_name };

        if (backup.state === 'failed' && previous !== 'failed') {
            await this.alerts.notify(workspace, 'backup.failed', `${backup.service_name} on ${machine.name} couldn’t be backed up`, [
                backup.error || 'The backup failed.',
                'Often the storage’s credentials, space or reachability. Fix that, then run a backup again from Backups.',
            ], url, true, 'Open backups', extra);
        } else if (backup.state === 'succeeded' && previous === 'failed') {
            await this.alerts.notify(workspace, 'backup.recovered', `${backup.service_name} on ${machine.name} is backing up again`, [
                'The latest backup worked.',
            ], url, false, 'Open backups', extra);
        }
    }

    async deployFinished(job: DaemonJob): Promise<void> {
        const failed = DEPLOY_FAILED.includes(job.state);
        if (job.kind !== 'deploy' || typeof job.service !== 'string' || (!failed && job.state !== 'succeeded')) return;
        const machine = await job.related<Machine>('machine');
        if (machine.inMaintenance()) return;

        let query = DaemonJob.query()
            .where('machine_id', job.machine_id)
            .where('kind', 'deploy')
            .where('service', job.service)
            .whereIn('state', ['succeeded', ...DEPLOY_FAILED])
            .whereKeyNot(job.id);
        if (job.created_at != null) query = query.where('created_at', '<=', job.created_at);
        else query = query.whereNull('id');
        const previous = await query.latest('created_at').value('state');
        const previousFailed = typeof previous === 'string' && DEPLOY_FAILED.includes(previous);

        const workspace = await machine.related<Workspace>('workspace');
        const url = workspace.url(`/machines/${machine.id}`);
        const extra = { machine: { id: machine.id, name: machine.name }, service: job.service, job_id: job.id };

        const why = failed ? await this.whyFailed(job) : [];
        await this.alerts.deployNotice(
            workspace,
            failed ? `${job.service} on ${machine.name} failed to deploy` : `${job.service} on ${machine.name} deployed`,
            failed ? why : previousFailed ? ['The latest deploy worked, after the last one failed.'] : [],
            `${url}?job=${job.id}`,
            failed,
            extra,
        );

        if (failed && !previousFailed) {
            await this.alerts.notify(workspace, 'deploy.failed', `${job.service} on ${machine.name} failed to deploy`, why, `${url}?job=${job.id}`, true, 'Open the deploy', extra);
        } else if (!failed && previousFailed) {
            await this.alerts.notify(workspace, 'deploy.recovered', `${job.service} on ${machine.name} deployed`, [
                'The latest deploy worked, after the last one failed.',
            ], url, false, 'Open the machine', extra);
        }
    }

    private async whyFailed(job: DaemonJob): Promise<string[]> {
        const error = job.error !== null && typeof job.error === 'object' ? String(job.error.message ?? '').trim() : '';
        const why = await DeployFailure.explain(job);

        return (
            why !== null
                ? [why.cause, `${why.fix}${why.command !== undefined && why.command !== null ? ` ${why.command}` : ''}`.trim()]
                : [
                      job.state === 'timed_out' ? 'The deploy took too long and was stopped.' : error !== '' ? error : 'The deploy failed.',
                      'If an earlier version was running, it still is. The deploy’s log shows where it stopped.',
                  ]
        ).filter((line) => line !== '' && line !== '0');
    }
}
