/**
 * App\Http\Controllers\DaemonJobController (app/Http/Controllers/DaemonJobController.php).
 *
 *   show     GET  {workspace}/machines/{machine}/jobs/{job}          workspace.machines.jobs.show     #[NotAudited]
 *   retry    POST {workspace}/machines/{machine}/jobs/{job}/retry    workspace.machines.jobs.retry    #[Audited]
 *   abandon  POST {workspace}/machines/{machine}/jobs/{job}/abandon  workspace.machines.jobs.abandon  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { show: NotAudited('Reads one job log for the dialog'), retry: Audited, abandon: Audited };

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id, 404);
    const seesConsole = await Gate.allows('manageMachines', workspace);
    abortIf(job.kind === 'service_exec' && !seesConsole, 404);

    job.setRelation('machine', machine);

    return json(await job.toPageProps(seesConsole, true));
};

async function authorizeJob(workspace: Workspace, machine: Machine, job: DaemonJob): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

export const retry: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    const queue = DaemonJobQueue.make();
    await authorizeJob(workspace, machine, job);

    if (!job.isRetryable()) {
        return json({ error: 'This deploy was sent before ServerOS kept deploy settings, so it can’t be retried. Deploy it again from the library.' }, 422);
    }
    if (job.isActive() && !job.isStale()) {
        return json({ error: 'This deploy is still running.' }, 409);
    }
    // Another deploy of the app that's still going (even quietly) keeps it busy.
    if (typeof job.service === 'string') {
        const busy = await AppDeploys.busy(machine, job.service, job.id);
        if (busy !== null) {
            return json({ error: `${job.service} is deploying now. Wait for it to finish first.`, jobId: busy.id }, 409);
        }
    }
    const reason = await queue.unavailable(machine, job.kind);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    job.setRelation('machine', machine);
    if (job.isActive()) {
        await queue.stopWaiting(job);
    }

    let retried: DaemonJob;
    try {
        retried = await queue.retry(job, req.user<User>() as User);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    return json({ jobId: retried.id, state: 'queued' }, 202);
};

export const abandon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    const queue = DaemonJobQueue.make();
    await authorizeJob(workspace, machine, job);

    if (!job.isActive()) {
        return json({ error: 'This job has already finished.' }, 409);
    }

    job.setRelation('machine', machine);
    await queue.stopWaiting(job);
    await Activity.record(workspace, 'job.abandon', job.service ?? machine.name, machine, null, { kind: job.kind });

    return json({ jobId: job.id, state: job.state });
};
